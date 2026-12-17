import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CiInfo, Stats, TestCase } from './types.js';

// Read from package.json so the CLI and reports cannot drift from the published version.
// Compiled to dist/src/util.js, so the package root is two folders up.
export const VERSION: string = (JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export function sha1(input: string | Buffer): string {
  return createHash('sha1').update(input).digest('hex');
}

/** Stable test id from project, file and title path. */
export function testId(project: string | undefined, file: string, titlePath: string[]): string {
  return sha1([project ?? '', file.replace(/\\/g, '/'), ...titlePath].join('␟')).slice(0, 16);
}

// eslint-disable-next-line no-control-regex
const ANSI = /[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

export function computeStats(tests: TestCase[]): Stats {
  const stats: Stats = { total: tests.length, passed: 0, failed: 0, flaky: 0, skipped: 0 };
  for (const t of tests) stats[t.status]++;
  return stats;
}

export function passRate(stats: Stats): number {
  const ran = stats.total - stats.skipped;
  return ran === 0 ? 1 : (stats.passed + stats.flaky) / ran;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** CI metadata from the environment (GitHub Actions today). */
export function detectCi(env: NodeJS.ProcessEnv = process.env): CiInfo | undefined {
  if (env.GITHUB_ACTIONS === 'true') {
    const repo = env.GITHUB_REPOSITORY;
    const server = env.GITHUB_SERVER_URL ?? 'https://github.com';
    const prMatch = /^refs\/pull\/(\d+)\//.exec(env.GITHUB_REF ?? '');
    return {
      provider: 'github',
      repo,
      branch: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME,
      baseBranch: env.GITHUB_BASE_REF || undefined,
      commit: env.GITHUB_SHA,
      pr: prMatch ? Number(prMatch[1]) : undefined,
      runUrl: repo && env.GITHUB_RUN_ID ? `${server}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : undefined,
      runNumber: env.GITHUB_RUN_NUMBER,
      actor: env.GITHUB_ACTOR,
    };
  }
  if (env.CI) return { provider: 'ci', branch: env.BRANCH_NAME || env.CI_COMMIT_REF_NAME, commit: env.GIT_COMMIT || env.CI_COMMIT_SHA };
  return undefined;
}

export function runIdFromEnv(env: NodeJS.ProcessEnv = process.env, startedAt = new Date()): string {
  if (env.GITHUB_RUN_ID) return `gh-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? '1'}`;
  return `local-${startedAt.toISOString().replace(/[:.]/g, '-')}`;
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + '…';
}

/** File Spectra writes into every folder it creates, so it knows the folder is its own to clear. */
export const OUTPUT_MARKER = '.spectra-output';

/**
 * Empties `dir` (creating it if needed) and marks it as Spectra's own. Refuses, with an error,
 * a folder that is clearly not ours to delete: a filesystem root, the home folder, the current
 * folder or a parent of it, a git repository, or a folder that is not empty and was not written
 * by Spectra (no marker file, and not a report or results folder from an older version).
 * `legacy` lists files whose presence marks a folder written by a version without the marker.
 */
export function prepareOutputDir(dir: string, legacy: string[] = [], cwd = process.cwd()): string {
  const abs = path.resolve(dir);
  const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const refuse = (why: string): never => {
    throw new Error(`spectra: refusing to delete the output folder ${abs}: ${why}. Choose a dedicated folder, e.g. ./spectra-report.`);
  };
  if (same(abs, path.parse(abs).root)) refuse('it is a filesystem root');
  if (same(abs, path.resolve(os.homedir()))) refuse('it is your home folder');
  const here = path.resolve(cwd);
  const rel = path.relative(abs, here);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) refuse('it is the current folder or contains it');
  if (fs.existsSync(abs)) {
    if (!fs.statSync(abs).isDirectory()) refuse('it is a file');
    if (fs.existsSync(path.join(abs, '.git'))) refuse('it is a git repository');
    const entries = fs.readdirSync(abs);
    const ours = entries.includes(OUTPUT_MARKER) || (legacy.length > 0 && legacy.every((f) => fs.existsSync(path.join(abs, f))));
    if (entries.length && !ours) refuse(`it is not empty and has no ${OUTPUT_MARKER} file, so Spectra did not create it`);
    fs.rmSync(abs, { recursive: true, force: true });
  }
  fs.mkdirSync(abs, { recursive: true });
  fs.writeFileSync(path.join(abs, OUTPUT_MARKER), 'Written by spectra-report. This folder is deleted and rebuilt on every run.\n');
  return abs;
}

/** True when `child` is `parent` or inside it. */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Attachment file extensions that a static host (GitHub Pages) serves as passive content.
 * Anything else, notably .html, .svg and .xml, would run its scripts on the Pages origin when
 * opened, and that origin is shared by all of the owner's Pages sites.
 */
const PASSIVE_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp',
  '.webm', '.mp4', '.ogg', '.zip', '.gz', '.pdf',
  '.txt', '.log', '.json', '.csv', '.md', '.bin',
]);

/** File name for an attachment in a published report: active types get a `.txt` suffix. */
export function inertFileName(name: string): string {
  return PASSIVE_EXT.has(path.extname(name).toLowerCase()) ? name : `${name}.txt`;
}
