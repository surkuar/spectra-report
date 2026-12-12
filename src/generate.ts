import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiInsight, HistoryFile, RawRun, Report, RunInfo, TestCase } from './types.js';
import { clusterFailures } from './cluster.js';
import { annotateWithHistory, loadHistory, nextHistory } from './history.js';
import { aiOptionsFromEnv, explainClusters, type AiOptions, type FetchLike } from './ai.js';
import { changeSetFromEnv } from './changes.js';
import { importJUnit } from './importers/junit.js';
import { redactTest } from './redact.js';
import { renderSummary } from './summary.js';
import { computeStats, inertFileName, isInside, prepareOutputDir, VERSION } from './util.js';

export interface GenerateOptions {
  /** Folders written by the Playwright reporter (several = shards, merged). */
  resultsDirs?: string[];
  /** JUnit XML files to import. */
  junitFiles?: string[];
  /** Output folder for the static report. */
  outDir: string;
  /** history.json from the previous run (missing file = first run). */
  historyFile?: string;
  /** Where to write the updated history. Default: <outDir>/history.json */
  historyOut?: string;
  /** Public URL of this report, used for links in the summary. */
  reportUrl?: string;
  runName?: string;
  /** AI options; `false` disables AI; undefined = read from environment. */
  ai?: AiOptions | false;
  /**
   * Mask secrets in error messages, logs, step titles and inline text attachments before
   * they are written to the report. Default: on, unless SPECTRA_REDACT=off.
   */
  redact?: boolean;
  fetchImpl?: FetchLike;
  log?: (msg: string) => void;
}

export interface GenerateResult {
  report: Report;
  history: HistoryFile;
  summary: string;
  outDir: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));

export function viewerTemplatePath(): string {
  // dist/src/generate.js -> ../../viewer/index.html ; src/generate.ts (ts-node) -> ../viewer
  for (const p of [path.resolve(here, '../../viewer/index.html'), path.resolve(here, '../viewer/index.html')]) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('spectra: viewer/index.html not found next to the package');
}

function mergeRuns(runs: RawRun[]): { run: RunInfo; tests: TestCase[] } {
  if (runs.length === 0) throw new Error('spectra: no results found. Pass --results <dir> or --junit <file>.');
  const first = runs[0];
  const started = Math.min(...runs.map((r) => Date.parse(r.run.startedAt)));
  const ended = Math.max(...runs.map((r) => Date.parse(r.run.startedAt) + r.run.durationMs));
  const seen = new Map<string, TestCase>();
  for (const r of runs) for (const t of r.tests) seen.set(t.id, t); // later shard wins on duplicates
  return {
    run: { ...first.run, startedAt: new Date(started).toISOString(), durationMs: Math.max(0, ended - started) },
    tests: [...seen.values()],
  };
}

/** Copies attachments; active file types (.html, .svg) get an inert name, see inertFileName. */
function copyDir(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.isDirectory() ? entry.name : inertFileName(entry.name));
    if (entry.isDirectory()) copyDir(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

/** JSON that is safe to embed in a <script> or .js file. */
export function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function redactFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.SPECTRA_REDACT?.trim().toLowerCase();
  return !(v === 'off' || v === 'false' || v === '0');
}

export async function generate(opts: GenerateOptions): Promise<GenerateResult> {
  const log = opts.log ?? ((m: string) => console.error(m));
  const raws: RawRun[] = [];
  const outDir = path.resolve(opts.outDir);
  // The output folder is cleared below: inputs inside it would be deleted before they are read.
  for (const input of [...(opts.resultsDirs ?? []), ...(opts.junitFiles ?? [])]) {
    if (isInside(input, outDir)) throw new Error(`spectra: ${input} is inside the output folder ${outDir}, which is cleared on every run. Use a different --out.`);
  }

  // Read every input before the output folder is cleared (history.json often lives in it).
  const resultsDirs: string[] = [];
  for (const dir of opts.resultsDirs ?? []) {
    const file = path.join(dir, 'run.json');
    if (!fs.existsSync(file)) {
      log(`spectra: ${file} not found, skipping`);
      continue;
    }
    raws.push(JSON.parse(fs.readFileSync(file, 'utf8')) as RawRun);
    resultsDirs.push(dir);
  }
  for (const f of opts.junitFiles ?? []) raws.push(importJUnit(fs.readFileSync(f, 'utf8'), path.basename(f)));
  const history = loadHistory(opts.historyFile);

  prepareOutputDir(outDir, ['index.html', 'data/report.json']);
  fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
  for (const dir of resultsDirs) copyDir(path.join(dir, 'attachments'), path.join(outDir, 'data', 'attachments'));

  const { run, tests } = mergeRuns(raws);
  if (opts.runName) run.name = opts.runName;
  // Attachment paths are relative to results dir; in the report they live under data/.
  // Active file types were renamed by copyDir; results from older reporters may still name them.
  for (const t of tests) {
    for (const a of t.attempts) {
      for (const att of a.attachments) {
        if (!att.path) continue;
        const p = att.path.startsWith('data/') ? att.path : `data/${att.path}`;
        att.path = path.posix.join(path.posix.dirname(p), inertFileName(path.posix.basename(p)));
      }
    }
  }

  // Before clustering, so the summary, the AI prompt and the report all see masked text.
  if (opts.redact ?? redactFromEnv()) {
    let masked = 0;
    for (const t of tests) masked += redactTest(t);
    if (masked) log(`spectra: masked secrets in ${masked} field(s) of the report`);
  } else log('spectra: redaction is off; the report contains test output as it is');

  annotateWithHistory(tests, history);
  const clusters = clusterFailures(tests);

  const ai = opts.ai === false ? undefined : (opts.ai ?? aiOptionsFromEnv(process.env, log));
  const aiCache: Record<string, AiInsight> = { ...history.aiCache };
  if (ai && clusters.length) {
    const byId = new Map(tests.map((t) => [t.id, t]));
    const changes = ai.changes ?? (ai.changeContext === false ? undefined : changeSetFromEnv());
    const r = await explainClusters(clusters, byId, { ...ai, changes }, aiCache, opts.fetchImpl, log);
    log(`spectra: AI analysed ${r.calls} group(s), ${r.cacheHits} from cache, ${r.errors} error(s) [${ai.provider}/${ai.model}]`);
  }

  const stats = computeStats(tests);
  const report: Report = {
    schemaVersion: 1,
    generator: `spectra-report ${VERSION}`,
    generatedAt: new Date().toISOString(),
    reportUrl: opts.reportUrl,
    run,
    stats,
    tests,
    clusters,
    trend: [],
  };
  const newHistory = nextHistory({ ...history, aiCache }, report);
  report.trend = newHistory.runs.slice(-30);

  fs.copyFileSync(viewerTemplatePath(), path.join(outDir, 'index.html'));
  fs.writeFileSync(path.join(outDir, 'data', 'report.js'), `window.__SPECTRA_REPORT__ = ${safeJson(report)};\n`);
  fs.writeFileSync(path.join(outDir, 'data', 'report.json'), JSON.stringify(report));
  const summary = renderSummary(report);
  fs.writeFileSync(path.join(outDir, 'summary.md'), summary);
  const historyOut = opts.historyOut ?? path.join(outDir, 'history.json');
  fs.mkdirSync(path.dirname(path.resolve(historyOut)), { recursive: true });
  fs.writeFileSync(historyOut, JSON.stringify(newHistory));

  return { report, history: newHistory, summary, outDir };
}
