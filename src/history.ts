import fs from 'node:fs';
import type { AiInsight, HistoryEntry, HistoryFile, Report, Status, TestCase } from './types.js';

export function emptyHistory(): HistoryFile {
  return { version: 1, runs: [], tests: {}, aiCache: {} };
}

export function loadHistory(file?: string): HistoryFile {
  if (!file || !fs.existsSync(file)) return emptyHistory();
  try {
    const h = JSON.parse(fs.readFileSync(file, 'utf8')) as HistoryFile;
    if (h.version !== 1) return emptyHistory();
    return { version: 1, runs: h.runs ?? [], tests: h.tests ?? {}, aiCache: h.aiCache ?? {} };
  } catch {
    return emptyHistory();
  }
}

/**
 * Share of recent runs (this one included) that look flaky: the test passed only
 * on retry, or failed on a single attempt between two passing runs (a "blip").
 * A test that breaks and stays broken is a real failure, not flakiness.
 * 0 = stable, 1 = unstable every run.
 */
export function flakeRate(previous: HistoryEntry[], current: Status, window = 20): number {
  return rateFromEvidence(flakeEvidence(previous, current, window));
}

function rateFromEvidence(evidence: { unstable: number; total: number }): number {
  return evidence.total ? Math.round((evidence.unstable / evidence.total) * 100) / 100 : 0;
}

function flakeEvidence(previous: HistoryEntry[], current: Status, window = 20): { unstable: number; total: number } {
  const seq: Pick<HistoryEntry, 'status' | 'attemptCount'>[] = [...previous, { status: current }]
    .filter((h) => h.status !== 'skipped')
    .slice(-window);
  let unstable = 0;
  for (let i = 0; i < seq.length; i++) {
    const { status, attemptCount } = seq[i];
    if (status === 'flaky') unstable++;
    // Old history lacks attempt counts. Only rule out a blip when we know retries failed.
    else if (
      status === 'failed' && (attemptCount ?? 1) <= 1 &&
      i > 0 && i < seq.length - 1 &&
      seq[i - 1].status !== 'failed' && seq[i + 1].status !== 'failed'
    ) unstable++;
  }
  return { unstable, total: seq.length };
}

/** Attach history, flake rate and new-failure flags to this run's tests. */
export function annotateWithHistory(tests: TestCase[], history: HistoryFile): void {
  for (const t of tests) {
    const prev = history.tests[t.id] ?? [];
    t.history = prev.slice(-20);
    t.flakeEvidence = flakeEvidence(prev, t.status);
    t.flakeRate = rateFromEvidence(t.flakeEvidence);
    const last = [...prev].reverse().find((h) => h.status !== 'skipped');
    t.isNewFailure = t.status === 'failed' && (!last || last.status !== 'failed');
  }
}

/**
 * Keeps the AI cache at `max` signatures, dropping the least recently used: a failure that
 * keeps coming back keeps its hint, a one-off loses it first. Entries without `lastUsed`
 * (older files) count as the oldest.
 */
export function boundAiCache(cache: Record<string, AiInsight>, max = 300): Record<string, AiInsight> {
  const entries = Object.entries(cache);
  if (entries.length <= max) return cache;
  const order = (e: [string, AiInsight]) => (typeof e[1]?.lastUsed === 'string' ? e[1].lastUsed : '');
  entries.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  const out: Record<string, AiInsight> = {};
  // defineProperty: a signature such as "__proto__" stays an ordinary key.
  for (const [k, v] of entries.slice(-max)) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  return out;
}

/** History to persist after this run. */
export function nextHistory(history: HistoryFile, report: Report, maxPerTest = 50, maxRuns = 100): HistoryFile {
  const tests: Record<string, HistoryEntry[]> = { ...history.tests };
  for (const t of report.tests) {
    const entry: HistoryEntry = { runId: report.run.id, at: report.run.startedAt, status: t.status, durationMs: t.durationMs, attemptCount: t.attempts.length };
    tests[t.id] = [...(tests[t.id] ?? []).filter((e) => e.runId !== report.run.id), entry].slice(-maxPerTest);
  }
  const runs = [
    ...history.runs.filter((r) => r.runId !== report.run.id),
    { runId: report.run.id, at: report.run.startedAt, stats: report.stats, durationMs: report.run.durationMs },
  ].slice(-maxRuns);
  // Forget tests that have not run in any of the kept runs: deleted, renamed or moved tests
  // (the id includes project, file and title) would otherwise stay in the file forever.
  const kept = new Set(runs.map((r) => r.runId));
  for (const id of Object.keys(tests)) {
    const last = tests[id][tests[id].length - 1];
    if (!last || !kept.has(last.runId)) delete tests[id];
  }
  return { version: 1, runs, tests, aiCache: boundAiCache(history.aiCache) };
}
