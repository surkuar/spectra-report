/** Deterministic failure grouping: no AI needed, always on. */
import type { Cluster, ErrorInfo, TestCase } from './types.js';
import { sha1, stripAnsi, truncate } from './util.js';

function normalizeText(line: string, maskLongStrings: boolean): string {
  let out = stripAnsi(line)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<ID>')
    .replace(/\b[0-9a-f]{10,}\b/gi, '<ID>')
    .replace(/(https?:\/\/[^\s?#'"]+)[?#][^\s'"]*/g, '$1');
  if (maskLongStrings) {
    out = out
      .replace(/"([^"\n]{41,})"/g, '"<STR>"')
      .replace(/'([^'\n]{41,})'/g, "'<STR>'");
  }
  return out
    .replace(/\d+(\.\d+)?/g, '<N>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Replace volatile parts of an error line so equal causes compare equal. */
export function normalizeLine(line: string): string {
  return normalizeText(line, true);
}

/** Pull the locator a Playwright error talks about, if any. */
export function extractLocator(message: string): string | undefined {
  const m =
    /^\s*Locator:\s*(.+)$/m.exec(message) ??
    /waiting for (locator\(.+?\)|getBy\w+\(.+?\)(?:\.\w+\(.*?\))*)/.exec(message) ??
    /(locator\('[^']+'\)|getBy\w+\([^)]*\))/.exec(message);
  return m ? m[1].trim() : undefined;
}

/**
 * Playwright reports a timeout as a generic "Test timeout of 30000ms exceeded." first, and the
 * error that says what was stuck (locator, call log, snippet) second. The generic one alone
 * would put every timeout in a run into one group and hide the cause from the AI prompt.
 */
const GENERIC_ERROR = /^(Error:\s*)?Test timeout of \d+ms exceeded\.?$/i;

function isGeneric(err: ErrorInfo): boolean {
  return GENERIC_ERROR.test(stripAnsi(err.message).trim());
}

/** The most specific error of one attempt: the first that is not a generic timeout. */
export function attemptError(errors: ErrorInfo[]): ErrorInfo | undefined {
  return errors.find((e) => !isGeneric(e)) ?? errors[0];
}

/**
 * The attempt to diagnose: the last one that has an error. For a flaky test that is the failed
 * run before the passing retry.
 */
export function primaryAttempt(test: TestCase): { attempt: TestCase['attempts'][number]; error: ErrorInfo } | undefined {
  for (let i = test.attempts.length - 1; i >= 0; i--) {
    const error = attemptError(test.attempts[i].errors);
    if (error) return { attempt: test.attempts[i], error };
  }
  return undefined;
}

export function primaryError(test: TestCase): ErrorInfo | undefined {
  return primaryAttempt(test)?.error;
}

export function errorSignature(err: ErrorInfo): string {
  const lines = stripAnsi(err.message)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const head = normalizeLine(lines[0] ?? 'Unknown error');
  const locator = extractLocator(err.message);
  if (!locator) return head;
  const normalizedLocator = normalizeText(locator, false);
  return !head.includes(locator) && !head.includes(normalizedLocator)
    ? `${head} — ${normalizedLocator}`
    : head;
}

export function humanTitle(err: ErrorInfo): string {
  const lines = stripAnsi(err.message).split('\n').map((l) => l.trim()).filter(Boolean);
  const head = (lines[0] ?? 'Unknown error').replace(/^Error:\s*/, '');
  const locator = extractLocator(err.message);
  return truncate(locator && !head.includes(locator) ? `${head} — ${locator}` : head, 140);
}

/**
 * Group failed and flaky tests by signature. A flaky test is grouped by the error of its failed
 * attempt, so it joins a failure group with the same cause or forms a flaky-only group.
 * Groups with failures come first (so they get the AI budget first), ranked by failed tests,
 * then new failures, then tests affected.
 */
export function clusterFailures(tests: TestCase[]): Cluster[] {
  const map = new Map<string, Cluster & { failed: number; flaky: number }>();
  for (const t of tests) {
    if (t.status !== 'failed' && t.status !== 'flaky') continue;
    const err = primaryError(t) ?? { message: 'Failed without an error message' };
    const signature = errorSignature(err);
    const id = 'c-' + sha1(signature).slice(0, 10);
    let c = map.get(id);
    if (!c) {
      c = { id, signature, title: humanTitle(err), testIds: [], failed: 0, flaky: 0, newFailures: 0, sampleError: truncate(err.message, 2000) };
      map.set(id, c);
    }
    c.testIds.push(t.id);
    if (t.status === 'failed') c.failed++;
    else c.flaky++;
    if (t.isNewFailure) c.newFailures++;
    t.clusterId = id;
  }
  return [...map.values()].sort(
    (a, b) =>
      Number(b.failed > 0) - Number(a.failed > 0) ||
      b.failed - a.failed ||
      b.newFailures - a.newFailures ||
      b.testIds.length - a.testIds.length,
  );
}

/** Groups with at least one failed test (the "failure groups" of a report). */
export function failureGroups(clusters: Cluster[]): Cluster[] {
  return clusters.filter((c) => (c.failed ?? c.testIds.length) > 0);
}

/** Groups made only of flaky tests. */
export function flakyGroups(clusters: Cluster[]): Cluster[] {
  return clusters.filter((c) => c.failed === 0);
}
