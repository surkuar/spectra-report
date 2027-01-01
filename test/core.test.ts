import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clusterFailures, errorSignature, extractLocator, failureGroups, flakyGroups, normalizeLine, primaryError } from '../src/cluster.js';
import { flakeRate, annotateWithHistory, boundAiCache, emptyHistory, nextHistory } from '../src/history.js';
import { redact, redactTest } from '../src/redact.js';
import { importJUnit, parseXml } from '../src/importers/junit.js';
import { PROMPT_VERSION, aiOptionsFromEnv, buildChangeContext, buildPrompt, buildRunContext, callModel, explainClusters, MAX_OUTPUT_TOKENS, parseInsight, type AiOptions, type FetchLike } from '../src/ai.js';
import { changeSetFromEnv } from '../src/changes.js';
import { renderSummary, COMMENT_MARKER, codeBlock, esc, escHtml } from '../src/summary.js';
import { generate, safeJson } from '../src/generate.js';
import type { HistoryEntry, RawRun, Report, Status, TestCase } from '../src/types.js';
import { inertFileName, OUTPUT_MARKER, prepareOutputDir, VERSION } from '../src/util.js';

function tc(id: string, status: Status, message?: string, extra: Partial<TestCase> = {}): TestCase {
  return {
    id,
    title: `test ${id}`,
    titlePath: ['suite', `test ${id}`],
    file: 'tests/a.spec.ts',
    project: 'chromium',
    tags: [],
    annotations: [],
    status,
    durationMs: 100,
    attempts: [{ retry: 0, status: status === 'failed' ? 'failed' : 'passed', durationMs: 100, errors: message ? [{ message }] : [], steps: [], attachments: [], stdout: [], stderr: [] }],
    ...extra,
  };
}

const hist = (...s: Status[]): HistoryEntry[] => s.map((status, i) => ({ runId: `r${i}`, at: new Date(2026, 0, i + 1).toISOString(), status, durationMs: 1 }));

test('normalizeLine masks numbers, ids and long strings', () => {
  assert.equal(normalizeLine('Timeout 5000ms exceeded for order 3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90'), 'Timeout <N>ms exceeded for order <ID>');
  assert.equal(normalizeLine('Expected "a very long product description that changes each run!!"'), 'Expected "<STR>"');
  assert.equal(normalizeLine('GET https://x.io/api/items?page=2 failed'), 'GET https://x.io/api/items failed');
});

test('extractLocator finds Playwright locators', () => {
  assert.equal(extractLocator("Locator: getByRole('button', { name: 'Save' })\nExpected: visible"), "getByRole('button', { name: 'Save' })");
  assert.equal(extractLocator("locator.click: Timeout 5000ms exceeded.\n  - waiting for locator('#login')"), "locator('#login')");
});

test('same cause with different timeouts groups together; different locators do not', () => {
  const a = "locator.click: Timeout 5000ms exceeded.\n  - waiting for locator('#login')";
  const b = "locator.click: Timeout 7500ms exceeded.\n  - waiting for locator('#login')";
  const c = "locator.click: Timeout 5000ms exceeded.\n  - waiting for locator('#logout')";
  assert.equal(errorSignature({ message: a }), errorSignature({ message: b }));
  assert.notEqual(errorSignature({ message: a }), errorSignature({ message: c }));
  const tests = [tc('1', 'failed', a), tc('2', 'failed', b), tc('3', 'failed', c), tc('4', 'passed')];
  const clusters = clusterFailures(tests);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].testIds.length, 2);
  assert.equal(tests[0].clusterId, clusters[0].id);
  assert.equal(tests[3].clusterId, undefined);
});

test('long locators are preserved in signatures instead of collapsing to <STR>', () => {
  const toc = `Error: expect(locator).toHaveText(expected) failed\n\nLocator: locator('mobile-starlight-toc [aria-current="true"]')`;
  const total = `Error: expect(locator).toHaveText(expected) failed\n\nLocator: locator('[data-testid="checkout-summary-total-amount"]')`;
  const row1 = `Error: expect(locator).toHaveText(expected) failed\n\nLocator: locator('[data-testid="checkout-summary-order-row-12-total-amount"]')`;
  const row2 = `Error: expect(locator).toHaveText(expected) failed\n\nLocator: locator('[data-testid="checkout-summary-order-row-99-total-amount"]')`;

  const tocSig = errorSignature({ message: toc });
  const totalSig = errorSignature({ message: total });
  assert.notEqual(tocSig, totalSig);
  assert.ok(tocSig.includes(`locator('mobile-starlight-toc [aria-current="true"]')`), tocSig);
  assert.ok(totalSig.includes(`locator('[data-testid="checkout-summary-total-amount"]')`), totalSig);
  assert.ok(!tocSig.includes('<STR>'), tocSig);
  // Volatile numbers inside a long locator still normalize so equal causes group together.
  assert.equal(errorSignature({ message: row1 }), errorSignature({ message: row2 }));

  const clusters = clusterFailures([tc('1', 'failed', toc), tc('2', 'failed', total)]);
  assert.equal(clusters.length, 2);
});

// Shaped like element-hq/element-web#29698: a flaky timeout whose real cause is in the second error.
const GENERIC_TIMEOUT = 'Test timeout of 30000ms exceeded.';
const overlayError = (target: string) =>
  `Error: locator.click: Test timeout of 30000ms exceeded.\nCall log:\n  - waiting for locator('${target}').getByRole('button', { name: 'Expand' })\n` +
  `      - <svg>…</svg> from <div class="mx_JumpToBottomButton">…</div> subtree intercepts pointer events`;

function flakyTc(id: string, errors: string[]): TestCase {
  const failedRun = { retry: 0, status: 'timedOut' as const, durationMs: 30000, errors: errors.map((message) => ({ message })), steps: [{ title: 'Click', durationMs: 30000, error: 'timeout', steps: [] }], attachments: [], stdout: [], stderr: [] };
  const passedRun = { retry: 1, status: 'passed' as const, durationMs: 3000, errors: [], steps: [{ title: 'Fixture "browser"', durationMs: 5, steps: [] }], attachments: [], stdout: [], stderr: [] };
  return tc(id, 'flaky', undefined, { attempts: [failedRun, passedRun] });
}

test('primaryError skips the generic test timeout when a more specific error exists', () => {
  const t = flakyTc('k', [GENERIC_TIMEOUT, overlayError('.mx_GenericEventListSummary')]);
  assert.match(primaryError(t)!.message, /intercepts pointer events/);
  // Only the generic error: it is still used.
  assert.equal(primaryError(tc('g', 'failed', GENERIC_TIMEOUT))!.message, GENERIC_TIMEOUT);
  // Timeouts with different stuck locators no longer collapse into one "Test timeout" group.
  const a = tc('a', 'failed', undefined, { attempts: [{ ...t.attempts[0] }] });
  const b = tc('b', 'failed', undefined, { attempts: [{ ...t.attempts[0], errors: [{ message: GENERIC_TIMEOUT }, { message: overlayError('#composer') }] }] });
  a.status = b.status = 'failed';
  assert.equal(clusterFailures([a, b]).length, 2);
});

test('flaky tests are grouped by their failed attempt, after failure groups', () => {
  const failed = tc('f', 'failed', "expect(locator).toBeVisible() failed\nLocator: getByRole('dialog')");
  const sameCause = tc('s', 'flaky', undefined, {
    attempts: [
      { ...failed.attempts[0], status: 'failed' },
      { ...failed.attempts[0], retry: 1, status: 'passed', errors: [] },
    ],
  });
  const knock = flakyTc('k', [GENERIC_TIMEOUT, overlayError('.mx_GenericEventListSummary')]);
  const tests = [knock, sameCause, failed, tc('p', 'passed')];
  const clusters = clusterFailures(tests);
  assert.equal(clusters.length, 2);
  // The failure group (with a flaky member) ranks first; the flaky-only group second.
  assert.deepEqual([clusters[0].failed, clusters[0].flaky], [1, 1]);
  assert.deepEqual([clusters[1].failed, clusters[1].flaky], [0, 1]);
  assert.deepEqual(failureGroups(clusters), [clusters[0]]);
  assert.deepEqual(flakyGroups(clusters), [clusters[1]]);
  assert.equal(knock.clusterId, clusters[1].id);
  assert.equal(tests[3].clusterId, undefined);
  // Groups from reports before 0.3 have no counts and stay failure groups.
  const old = { ...clusters[0], failed: undefined, flaky: undefined };
  assert.deepEqual(failureGroups([old]), [old]);
  assert.deepEqual(flakyGroups([old]), []);
});

test('buildPrompt for a flaky group uses the failed attempt and says it passed on retry', () => {
  const t = flakyTc('k', [GENERIC_TIMEOUT, overlayError('.mx_GenericEventListSummary')]);
  const [c] = clusterFailures([t]);
  const p = buildPrompt(c, [t], 6000);
  assert.match(p, /mx_JumpToBottomButton.*intercepts pointer events/);
  assert.match(p, /1 passed on retry/);
  assert.match(p, /Status: flaky \(failed, then passed on retry\)/);
  assert.match(p, /Failed steps: Click/); // from the failed attempt, not the passing retry
  assert.ok(!p.includes('Fixture "browser"'));
});

test('flakeRate: retries and blips count, a lasting break does not', () => {
  assert.equal(flakeRate(hist('passed', 'passed', 'passed'), 'passed'), 0);
  assert.equal(flakeRate(hist('passed', 'passed', 'passed'), 'failed'), 0);
  assert.equal(flakeRate(hist('passed', 'failed', 'failed'), 'failed'), 0);
  assert.equal(flakeRate(hist('passed', 'flaky', 'passed'), 'flaky'), 0.5);
  assert.equal(flakeRate(hist('passed', 'failed', 'passed'), 'passed'), 0.25);
  assert.equal(flakeRate([], 'passed'), 0);
});

test('flake evidence counts match the rate, excluding skipped runs and using the same window', () => {
  const h = emptyHistory();
  h.tests['later'] = hist('passed', 'skipped', 'passed', 'passed');
  h.tests['window'] = hist('flaky', ...Array<Status>(19).fill('passed'), 'skipped');
  const tests = [
    flakyTc('first', [GENERIC_TIMEOUT]),
    flakyTc('later', [GENERIC_TIMEOUT]),
    flakyTc('window', [GENERIC_TIMEOUT]),
    tc('skipped', 'skipped'),
  ];
  annotateWithHistory(tests, h);
  assert.deepEqual(tests.map((t) => t.flakeEvidence), [
    { unstable: 1, total: 1 }, { unstable: 1, total: 4 },
    { unstable: 1, total: 20 }, { unstable: 0, total: 0 },
  ]);
  assert.deepEqual(tests.map((t) => t.flakeRate), [1, 0.25, 0.05, 0]);
});

test('failed retries are not blips but single-attempt and legacy failures still are', () => {
  for (const [attemptCount, unstable] of [[2, 0], [1, 1], [undefined, 1]] as const) {
    const h = emptyHistory();
    const entries = hist('passed', 'failed');
    h.tests['a'] = entries.map((entry) => entry.status === 'failed' && attemptCount !== undefined
      ? { ...entry, attemptCount }
      : entry);
    const current = tc('a', 'passed');
    annotateWithHistory([current], h);

    assert.deepEqual(current.flakeEvidence, { unstable, total: 3 }, String(attemptCount));
    assert.equal(current.flakeRate, Math.round(unstable / 3 * 100) / 100);
    assert.equal(flakeRate(h.tests['a'], 'passed'), current.flakeRate);
    assert.equal(current.history?.at(-1)?.status, 'failed');
  }
});

test('explicit flaky runs still count and skipped runs remain outside the denominator', () => {
  const entries = hist('passed', 'skipped', 'flaky', 'failed', 'skipped');
  const h = emptyHistory();
  h.tests['a'] = entries.map((entry) => ({ ...entry, attemptCount: entry.status === 'skipped' ? 0 : 2 }));
  const current = tc('a', 'passed');
  annotateWithHistory([current], h);

  // The explicit flaky run counts, but the retried failure does not.
  assert.deepEqual(current.flakeEvidence, { unstable: 1, total: 4 });
  assert.equal(current.flakeRate, 0.25);
  assert.equal(flakeRate(h.tests['a'], 'passed'), 0.25);
});

test('nextHistory persists attempt counts without changing existing history entries', () => {
  const h = emptyHistory();
  h.tests['retried'] = hist('passed');
  const retried = tc('retried', 'failed', 'assertion mismatch');
  retried.attempts.push({ ...retried.attempts[0], retry: 1 });
  const report: Report = {
    schemaVersion: 1,
    generator: 'test',
    generatedAt: '2026-01-03T00:00:00Z',
    run: { id: 'now', startedAt: '2026-01-03T00:00:00Z', durationMs: 400, framework: 'playwright' },
    stats: { total: 4, passed: 1, failed: 1, flaky: 1, skipped: 1 },
    tests: [
      retried,
      tc('single', 'passed'),
      flakyTc('flaky', ['retry then pass']),
      tc('skipped', 'skipped', undefined, { attempts: [] }),
    ],
    clusters: [],
    trend: [],
  };
  const next = nextHistory(h, report);
  const persisted = JSON.parse(JSON.stringify(next)) as typeof next;
  assert.deepEqual(persisted.tests['retried'][0], h.tests['retried'][0]);
  for (const t of report.tests) {
    assert.deepEqual(persisted.tests[t.id].at(-1), {
      runId: report.run.id, at: report.run.startedAt, status: t.status,
      durationMs: t.durationMs, attemptCount: t.attempts.length,
    });
  }
});

test('annotateWithHistory flags new failures only when the last run was not failing', () => {
  const h = emptyHistory();
  h.tests['a'] = hist('passed', 'passed');
  h.tests['b'] = hist('failed', 'failed');
  h.tests['c'] = hist('failed', 'skipped');
  const tests = [tc('a', 'failed', 'x'), tc('b', 'failed', 'x'), tc('c', 'failed', 'x'), tc('d', 'failed', 'x')];
  annotateWithHistory(tests, h);
  assert.deepEqual(tests.map((t) => t.isNewFailure), [true, false, false, true]);
});

test('nextHistory appends, dedupes by run id and caps length', () => {
  const h = emptyHistory();
  h.tests['a'] = hist(...Array<Status>(60).fill('passed'));
  const report = { run: { id: 'now', startedAt: new Date().toISOString(), durationMs: 5 }, stats: { total: 1, passed: 0, failed: 1, flaky: 0, skipped: 0 }, tests: [tc('a', 'failed', 'x')] } as any;
  const n1 = nextHistory(h, report);
  const n2 = nextHistory(n1, report);
  assert.equal(n2.tests['a'].length, 50);
  assert.equal(n2.tests['a'].at(-1)!.status, 'failed');
  assert.equal(n2.runs.filter((r) => r.runId === 'now').length, 1);
});

test('redact masks common secrets', () => {
  const input = [
    'Authorization: Bearer abcdefghijklmnop123',
    'token sk-ant-api03-abcdefghijklmnopqrstuv',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'https://admin:hunter2@staging.example.com/login',
    'password=SuperSecret123&user=bob',
    'contact jane.doe@example.com',
    'AKIAABCDEFGHIJKLMNOP',
  ].join('\n');
  const out = redact(input);
  for (const leaked of ['abcdefghijklmnop123', 'sk-ant-api03', 'ghp_abc', 'hunter2', 'SuperSecret123', 'jane.doe@example.com', 'AKIAABCDEFGHIJKLMNOP']) {
    assert.ok(!out.includes(leaked), `leaked ${leaked}: ${out}`);
  }
  assert.ok(out.includes('staging.example.com/login'));
});

test('JUnit import maps passed, failed, skipped and flaky', () => {
  const xml = `<?xml version="1.0"?>
  <testsuites><testsuite name="LoginTests" tests="4">
    <testcase classname="com.acme.LoginTests" name="valid login" time="1.5"/>
    <testcase classname="com.acme.LoginTests" name="bad password &amp; lockout" time="0.2">
      <failure message="expected &lt;true&gt; but was &lt;false&gt;" type="AssertionError"><![CDATA[at com.acme.LoginTests.bad(LoginTests.java:42)]]></failure>
    </testcase>
    <testcase classname="com.acme.LoginTests" name="sso" time="0"><skipped message="not on staging"/></testcase>
    <testcase classname="com.acme.LoginTests" name="remember me" time="2"><flakyFailure message="timeout" type="TimeoutException"/></testcase>
  </testsuite></testsuites>`;
  const run = importJUnit(xml);
  assert.deepEqual(run.tests.map((t) => t.status), ['passed', 'failed', 'skipped', 'flaky']);
  assert.equal(run.tests[1].title, 'bad password & lockout');
  assert.match(run.tests[1].attempts[0].errors[0].message, /AssertionError: expected <true> but was <false>/);
  assert.equal(run.tests[0].durationMs, 1500);
  assert.equal(run.tests[3].attempts.length, 2);
  assert.equal(parseXml('<a x="1"><b/>t</a>').children[0].attrs.x, '1');
});

const aiOpts: AiOptions = { provider: 'anthropic', apiKey: 'k', model: 'test-model', maxClusters: 2, maxChars: 4000, timeoutMs: 2000, maxRetries: 0 };

test('parseInsight accepts JSON wrapped in prose and clamps values', () => {
  const i = parseInsight('Here you go:\n```json\n{"summary":"Login button missing","likelyCause":"Renamed","suggestedFix":"Update locator","category":"locator","confidence":1.7}\n```');
  assert.equal(i.category, 'locator');
  assert.equal(i.confidence, 1);
  assert.throws(() => parseInsight('no json here'));
  assert.equal(parseInsight('{"summary":"x","likelyCause":"y","category":"weird","confidence":"0.4"}').category, 'unknown');
});

test('buildPrompt is redacted and bounded', () => {
  const t = tc('1', 'failed', 'Error at https://u:pw123@host/x with Bearer abcdefghijklmnopqrstu');
  const [c] = clusterFailures([t]);
  const p = buildPrompt(c, [t], 300);
  assert.ok(p.length <= 300);
  assert.ok(!p.includes('pw123'));
  assert.ok(!p.includes('abcdefghijklmnopqrstu'));
});

// A run like the replayed Element ones: one large group carries the real cause.
function runWithSharedCause(): TestCase[] {
  const sdk = ['s1', 's2', 's3'].map((id) => tc(id, 'failed', 'page.evaluateHandle: TypeError: window.matrixcs.MemoryCryptoStore is not a constructor'));
  const toast = tc('t1', 'failed', [
    "Error: expect(locator).toBeVisible() failed — locator('.mx_Toast_toast').filter({ hasText: 'Notifications' })",
    'Call log:',
    "  - waiting for locator('.mx_Toast_toast')",
    "    - found locator('.mx_Toast_toast').filter({ hasText: 'Failed to load service worker' }), intercepting action to run the handler",
  ].join('\n'));
  const shell = tc('m1', 'failed', "expect(locator).toBeVisible() failed — locator('.mx_MatrixChat')");
  return [...sdk, toast, shell];
}

test('buildRunContext lists the other groups with their most specific evidence', () => {
  const tests = runWithSharedCause();
  const byId = new Map(tests.map((t) => [t.id, t]));
  const clusters = clusterFailures(tests);
  const shell = clusters.find((c) => c.signature.includes('mx_MatrixChat'))!;
  const ctx = buildRunContext(shell, clusters, byId);
  assert.match(ctx, /this run has 5 failed and 0 flaky tests in 3 groups/);
  assert.match(ctx, /- 3 tests: .*MemoryCryptoStore is not a constructor/);
  // the toast group's signature says "Notifications"; the evidence line names the toast that blocks
  assert.match(ctx, /evidence: found locator\('\.mx_Toast_toast'\)\.filter\(\{ hasText: 'Failed to load service worker' \}\)/);
  assert.ok(!ctx.includes('mx_MatrixChat'), 'the group itself is not listed');
  assert.equal(buildRunContext(clusters[0], [clusters[0]], byId), '', 'no context when the run has one group');
  const many = Array.from({ length: 8 }, (_, i) => tc(`x${i}`, 'failed', `distinct failure ${'abcdefgh'[i]} happened`));
  const manyClusters = clusterFailures(many);
  const listed = buildRunContext(manyClusters[0], manyClusters, new Map(many.map((t) => [t.id, t]))).split('\n').filter((l) => l.startsWith('- '));
  assert.equal(listed.length, 5, 'at most 5 other groups');
});

test('buildPrompt keeps run context within maxChars, shortens the body first, and redacts it', () => {
  const t = tc('1', 'failed', 'boom '.repeat(400));
  const [c] = clusterFailures([t]);
  const ctx = 'Run context: other group failed with Bearer abcdefghijklmnopqrstu';
  const p = buildPrompt(c, [t], 1000, [], ctx);
  assert.ok(p.length <= 1000, `prompt is ${p.length} chars`);
  assert.match(p, /\n\nRun context: other group failed with /, 'context is appended in full after the shortened body');
  assert.ok(!p.includes('abcdefghijklmnopqrstu'));
  // no room: the group's own evidence wins and the context is dropped
  assert.ok(!buildPrompt(c, [t], 100, [], ctx).includes('Run context'));
});

test('explainClusters sends run context by default; SPECTRA_AI_RUN_CONTEXT=off removes it', async () => {
  const prompts: string[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    prompts.push(JSON.parse(init.body).messages[0].content);
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: '{"summary":"S","likelyCause":"C","suggestedFix":"F","category":"environment","confidence":0.6}' }] }) };
  };
  const tests = runWithSharedCause();
  const byId = new Map(tests.map((t) => [t.id, t]));
  await explainClusters(clusterFailures(tests), byId, { ...aiOpts, maxClusters: 3 }, {}, fetchImpl);
  assert.equal(prompts.length, 3);
  assert.ok(prompts.every((p) => p.includes('Run context:')));
  assert.match(prompts[2], /MemoryCryptoStore/, 'a small group sees the large group');
  prompts.length = 0;
  const off = aiOptionsFromEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_RUN_CONTEXT: 'off' })!;
  assert.equal(off.runContext, false);
  assert.equal(aiOptionsFromEnv({ ANTHROPIC_API_KEY: 'k' })!.runContext, true);
  await explainClusters(clusterFailures(tests), byId, { ...aiOpts, maxClusters: 3, runContext: false }, {}, fetchImpl);
  assert.ok(prompts.every((p) => !p.includes('Run context:')));
});

test('buildChangeContext lists title, commits and files, manifests first, within its budget', () => {
  assert.equal(buildChangeContext(undefined), '');
  assert.equal(buildChangeContext({ commits: [], files: [] }), '');
  const ctx = buildChangeContext({
    title: 'Update dependency motion to v15',
    commits: ['Update dependency motion to v15'],
    files: ['src/a.ts', 'modules/banner/package.json', 'pnpm-lock.yaml'],
  });
  assert.match(ctx, /^Changes under test in this run:\nTitle: Update dependency motion to v15\nChanged files \(3\):\n- modules\/banner\/package\.json\n- pnpm-lock\.yaml\n- src\/a\.ts\n/);
  assert.ok(!ctx.includes('Commits'), 'a single commit that repeats the title is left out');
  assert.match(ctx, /If none relates, ignore this list\.$/);

  const big = buildChangeContext({
    title: 'Big PR',
    commits: Array.from({ length: 12 }, (_, i) => `commit ${i}`),
    files: Array.from({ length: 200 }, (_, i) => `apps/web/src/components/views/some/deep/path/File${i}.tsx`),
  });
  assert.ok(big.length < 1800, `change context is ${big.length} chars`);
  assert.match(big, /Commits \(12\):\n- commit 4\n[\s\S]*- commit 11\n- \.\.\.and 4 earlier/, 'the last 8 commits are kept');
  assert.match(big, /Changed files \(200\):[\s\S]*- \.\.\.and \d+ more/);
});

test('changeSetFromEnv reads the event and asks git only for commit ids from it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-changes-'));
  const eventFile = path.join(dir, 'event.json');
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  fs.writeFileSync(eventFile, JSON.stringify({ pull_request: { title: 'Fix the banner\nbody text', base: { sha: base }, head: { sha: head } } }));
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: eventFile };
  const calls: string[][] = [];
  const git = (args: string[]) => {
    calls.push(args);
    return args[0] === 'diff' ? 'package.json\nsrc/a.ts\n' : 'first\nsecond\n';
  };
  assert.deepEqual(changeSetFromEnv(env, git), { title: 'Fix the banner', files: ['package.json', 'src/a.ts'], commits: ['first', 'second'] });
  assert.deepEqual(calls[0], ['diff', '--name-only', `${base}...${head}`]);

  // a shallow clone: git fails, the title is still used
  const failing = () => { throw new Error('bad object'); };
  assert.deepEqual(changeSetFromEnv(env, failing), { title: 'Fix the banner', files: undefined, commits: undefined });

  // anything but a commit id never reaches git
  calls.length = 0;
  fs.writeFileSync(eventFile, JSON.stringify({ merge_group: { head_commit: { message: 'Queue head' }, base_sha: '--output=/tmp/x', head_sha: head } }));
  assert.deepEqual(changeSetFromEnv(env, git), { title: 'Queue head' });
  assert.equal(calls.length, 0);

  assert.equal(changeSetFromEnv({}, git), undefined, 'outside GitHub Actions');
  fs.writeFileSync(eventFile, JSON.stringify({ schedule: '0 6 * * *' }));
  assert.equal(changeSetFromEnv(env, git), undefined, 'a scheduled run has no change set');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('explainClusters sends change context by default; SPECTRA_AI_CHANGE_CONTEXT=off removes it', async () => {
  const prompts: string[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    prompts.push(JSON.parse(init.body).messages[0].content);
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: '{"summary":"S","likelyCause":"C","suggestedFix":"F","category":"environment","confidence":0.6}' }] }) };
  };
  const tests = runWithSharedCause();
  const byId = new Map(tests.map((t) => [t.id, t]));
  const changes = { title: 'Bump matrix-js-sdk', files: ['package.json'] };
  await explainClusters(clusterFailures(tests), byId, { ...aiOpts, maxClusters: 3, changes }, {}, fetchImpl);
  assert.ok(prompts.every((p) => p.includes('Changes under test in this run:\nTitle: Bump matrix-js-sdk') && p.includes('Run context:')));
  assert.ok(prompts.every((p) => p.indexOf('Changes under test') < p.indexOf('Run context:')), 'change context comes first');
  assert.equal(aiOptionsFromEnv({ ANTHROPIC_API_KEY: 'k' })!.changeContext, true);
  const off = aiOptionsFromEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_CHANGE_CONTEXT: 'off' })!;
  assert.equal(off.changeContext, false);
  prompts.length = 0;
  await explainClusters(clusterFailures(tests), byId, { ...aiOpts, maxClusters: 3, changes, changeContext: false }, {}, fetchImpl);
  assert.ok(prompts.every((p) => !p.includes('Changes under test')));
});

test('explainClusters calls once per group, caches, caps calls and never throws', async () => {
  const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    if (calls.length === 2) return { ok: false, status: 529, text: async () => 'overloaded' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: '{"summary":"S","likelyCause":"C","suggestedFix":"F","category":"timing","confidence":0.6}' }] }) };
  };
  const tests = ['a', 'b', 'c', 'd'].map((x) => tc(x, 'failed', `boom ${x}x`.replace(/\d/g, '') + x.repeat(3)));
  const clusters = clusterFailures(tests);
  assert.equal(clusters.length, 4);
  const cache: Record<string, any> = {};
  const r = await explainClusters(clusters, new Map(tests.map((t) => [t.id, t])), aiOpts, cache, fetchImpl);
  assert.equal(r.calls, 2);
  assert.equal(r.errors, 1);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  // The SDK sends the API key as a bearer token (current API version).
  assert.equal(calls[0].headers.authorization ?? `Bearer ${calls[0].headers['x-api-key']}`, 'Bearer k');
  assert.ok(calls[0].headers['anthropic-version']);
  assert.equal(calls[0].body.model, 'test-model');
  assert.equal(calls[0].body.max_tokens, MAX_OUTPUT_TOKENS);
  assert.equal(clusters[0].ai?.category, 'timing');
  assert.match(clusters[1].aiError ?? '', /529/);
  assert.equal(clusters[2].ai, undefined);
  // second run: first cluster comes from cache, no call for it
  calls.length = 0;
  for (const c of clusters) { delete c.ai; delete c.aiError; }
  const r2 = await explainClusters(clusters, new Map(tests.map((t) => [t.id, t])), { ...aiOpts, maxClusters: 0 }, cache, fetchImpl);
  assert.equal(r2.cacheHits, 1);
  assert.equal(calls.length, 0);
  assert.equal(clusters[0].ai?.cached, true);
});

test('callModel reports a reply cut off at max_tokens instead of a JSON parse error', async () => {
  const cutOff = (body: object): FetchLike => async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  await assert.rejects(
    callModel('p', aiOpts, cutOff({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"summary": "cut' }] })),
    /cut off at max_tokens \(1500\)/,
  );
  await assert.rejects(
    callModel('p', { ...aiOpts, provider: 'openai' }, cutOff({ choices: [{ finish_reason: 'length', message: { content: '{"summary": "cut' } }] })),
    /cut off at max_tokens/,
  );
  // thinking blocks are skipped; only the text is returned
  const ok = await callModel('p', aiOpts, cutOff({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'T' }] }));
  assert.equal(ok, 'T');
});

// The env action.yml produces when only an API key input is set: every other input is ''.
const actionEnv = (over: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
  SPECTRA_AI_PROVIDER: '',
  SPECTRA_AI_MODEL: '',
  SPECTRA_AI_BASE_URL: '',
  SPECTRA_AI_MAX_CLUSTERS: '10',
  ...over,
});

test('aiOptionsFromEnv: empty Action inputs count as unset (#6)', () => {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  const a = aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'sk-ant-x' }), warn);
  assert.equal(a?.provider, 'anthropic');
  assert.equal(a?.apiKey, 'sk-ant-x');
  assert.equal(a?.model, 'claude-haiku-5-5');
  assert.equal(a?.baseUrl, undefined);
  assert.equal(a?.maxClusters, 10);
  const o = aiOptionsFromEnv(actionEnv({ OPENAI_API_KEY: 'sk-o' }), warn);
  assert.equal(o?.provider, 'openai');
  assert.equal(o?.model, 'gpt-4.1-mini');
  assert.equal(aiOptionsFromEnv(actionEnv(), warn), undefined);
  // Empty number inputs fall back to defaults instead of becoming 0.
  const n = aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_MAX_CLUSTERS: '', SPECTRA_AI_TIMEOUT_MS: ' ' }), warn);
  assert.equal(n?.maxClusters, 10);
  assert.equal(n?.timeoutMs, 30000);
  assert.deepEqual(warnings, []);
});

test('aiOptionsFromEnv: provider is case-insensitive; bad values warn instead of silently disabling', () => {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  assert.equal(aiOptionsFromEnv(actionEnv({ OPENAI_API_KEY: 'k', SPECTRA_AI_PROVIDER: ' OpenAI ' }), warn)?.provider, 'openai');
  assert.equal(warnings.length, 0);
  const bad = aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_PROVIDER: 'claude' }), warn);
  assert.equal(bad?.provider, 'anthropic');
  assert.match(warnings[0], /unknown SPECTRA_AI_PROVIDER "claude"/);
  const max = aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_MAX_CLUSTERS: 'ten' }), warn);
  assert.equal(max?.maxClusters, 10);
  assert.match(warnings[1], /SPECTRA_AI_MAX_CLUSTERS="ten"/);
  assert.equal(aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_MAX_CLUSTERS: '0' }), warn)?.maxClusters, 0);
  // An explicit provider with no key says why AI is off.
  assert.equal(aiOptionsFromEnv(actionEnv({ SPECTRA_AI_PROVIDER: 'openai' }), warn), undefined);
  assert.match(warnings[2], /no API key or base URL/);
  // A base URL alone (e.g. local Ollama) still enables AI without a key.
  const ollama = aiOptionsFromEnv(actionEnv({ SPECTRA_AI_PROVIDER: 'openai', SPECTRA_AI_BASE_URL: 'http://localhost:11434/v1' }), warn);
  assert.equal(ollama?.apiKey, '');
  assert.equal(aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI: 'OFF' }), warn), undefined);
});

test('OpenAI-compatible provider uses chat completions', async () => {
  let seen = '';
  const fetchImpl: FetchLike = async (url, init) => {
    seen = url + ' ' + init.headers.authorization;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"summary":"S","likelyCause":"C","suggestedFix":"F","category":"locator","confidence":0.5}' } }] }) };
  };
  const tests = [tc('a', 'failed', 'x')];
  const clusters = clusterFailures(tests);
  await explainClusters(clusters, new Map([[tests[0].id, tests[0]]]), { ...aiOpts, provider: 'openai', baseUrl: 'http://localhost:11434/v1/' }, {}, fetchImpl);
  assert.equal(seen, 'http://localhost:11434/v1/chat/completions Bearer k');
  assert.equal(clusters[0].ai?.category, 'locator');
});

const AUTH_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_ORGANIZATION_ID', 'ANTHROPIC_IDENTITY_TOKEN', 'ANTHROPIC_IDENTITY_TOKEN_FILE', 'ANTHROPIC_WORKSPACE_ID', 'ANTHROPIC_SERVICE_ACCOUNT_ID', 'ANTHROPIC_BASE_URL'];

/** Runs fn with only the given Anthropic auth variables set in process.env, then restores them. */
async function withAuthEnv(vars: Record<string, string>, fn: () => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(AUTH_VARS.map((k) => [k, process.env[k]]));
  for (const k of AUTH_VARS) delete process.env[k];
  Object.assign(process.env, vars);
  try {
    await fn();
  } finally {
    for (const k of AUTH_VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const insightReply = JSON.stringify({ content: [{ type: 'text', text: '{"summary":"S","likelyCause":"C","suggestedFix":"F","category":"timing","confidence":0.5}' }] });

test('aiOptionsFromEnv: Anthropic works without an API key (auth token, federation, profile)', () => {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  const fed = aiOptionsFromEnv(actionEnv({ ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1', ANTHROPIC_ORGANIZATION_ID: 'org' }), warn);
  assert.equal(fed?.provider, 'anthropic');
  assert.equal(fed?.apiKey, '');
  assert.equal(aiOptionsFromEnv(actionEnv({ ANTHROPIC_AUTH_TOKEN: 't' }), warn)?.provider, 'anthropic');
  assert.equal(aiOptionsFromEnv(actionEnv({ ANTHROPIC_PROFILE: 'ci' }), warn)?.provider, 'anthropic');
  // Explicit anthropic with nothing else set: the SDK may still find an `ant auth login` profile.
  assert.equal(aiOptionsFromEnv(actionEnv({ SPECTRA_AI_PROVIDER: 'anthropic' }), warn)?.provider, 'anthropic');
  // A federation rule without an organization is not enough to turn AI on by itself.
  assert.equal(aiOptionsFromEnv(actionEnv({ ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1' }), warn), undefined);
  // An API key still wins over keyless credentials.
  assert.equal(aiOptionsFromEnv(actionEnv({ ANTHROPIC_API_KEY: 'sk-ant-x', ANTHROPIC_AUTH_TOKEN: 't' }), warn)?.apiKey, 'sk-ant-x');
  assert.equal(warnings.length, 0);
});

test('Anthropic calls use ANTHROPIC_AUTH_TOKEN when no key is set; an empty key does not block it', async () => {
  await withAuthEnv({ ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: 'tok-123' }, async () => {
    let auth = '';
    const fetchImpl: FetchLike = async (_url, init) => {
      auth = init.headers.authorization ?? '';
      return { ok: true, status: 200, text: async () => insightReply };
    };
    const tests = [tc('a', 'failed', 'x')];
    const clusters = clusterFailures(tests);
    const r = await explainClusters(clusters, new Map([[tests[0].id, tests[0]]]), { ...aiOpts, apiKey: '' }, {}, fetchImpl);
    assert.equal(r.errors, 0, clusters[0].aiError);
    assert.equal(auth, 'Bearer tok-123');
    assert.equal(clusters[0].ai?.summary, 'S');
  });
});

test('Anthropic calls exchange a federation identity token for an access token', async () => {
  await withAuthEnv(
    { ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1', ANTHROPIC_ORGANIZATION_ID: '00000000-0000-0000-0000-000000000000', ANTHROPIC_IDENTITY_TOKEN: 'gha.jwt.value' },
    async () => {
      const seen: { url: string; auth?: string; body: string }[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        seen.push({ url, auth: init.headers.authorization, body: init.body });
        if (url.endsWith('/v1/oauth/token'))
          return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'fed-access', token_type: 'Bearer', expires_in: 600 }) };
        return { ok: true, status: 200, text: async () => insightReply };
      };
      const tests = [tc('a', 'failed', 'x'), tc('b', 'failed', 'y')];
      const clusters = clusterFailures(tests);
      const r = await explainClusters(clusters, new Map(tests.map((t) => [t.id, t])), { ...aiOpts, apiKey: '' }, {}, fetchImpl);
      assert.equal(r.errors, 0, clusters.map((c) => c.aiError).join(' / '));
      const exchanges = seen.filter((s) => s.url.endsWith('/v1/oauth/token'));
      assert.ok(exchanges.length >= 1);
      assert.match(exchanges[0].body, /gha\.jwt\.value/);
      const calls = seen.filter((s) => s.url.endsWith('/v1/messages'));
      assert.equal(calls.length, 2);
      for (const c of calls) assert.equal(c.auth, 'Bearer fed-access');
    },
  );
});

test('summary has the sticky marker, new failures and escapes pipes', () => {
  const t = tc('a', 'failed', 'x', { isNewFailure: true, titlePath: ['a | b', 'c'] });
  const report: any = { run: { id: 'r', startedAt: '', durationMs: 65000, ci: { commit: 'abcdef1234' } }, stats: { total: 2, passed: 1, failed: 1, flaky: 0, skipped: 0 }, tests: [t, tc('b', 'passed')], clusters: clusterFailures([t]), reportUrl: 'https://u.github.io/r/main/1/' };
  const md = renderSummary(report);
  assert.ok(md.startsWith(COMMENT_MARKER));
  assert.match(md, /1 passed, 1 failed/);
  assert.match(md, /New failures \(1\)/);
  assert.match(md, /a \\\| b/);
  assert.match(md, /https:\/\/u\.github\.io\/r\/main\/1\/#\/test\/a/);
  assert.match(md, /1m 5s/);
});

test('summary counts only failure groups and gives flaky tests a likely cause', () => {
  const f = tc('a', 'failed', 'boom');
  const k = flakyTc('k', [GENERIC_TIMEOUT, overlayError('.mx_GenericEventListSummary')]);
  annotateWithHistory([f, k], emptyHistory());
  const report: any = { run: { id: 'r', startedAt: '', durationMs: 1000 }, stats: { total: 2, passed: 0, failed: 1, flaky: 1, skipped: 0 }, tests: [f, k], clusters: clusterFailures([f, k]) };
  const md = renderSummary(report);
  assert.match(md, /Failure groups \(1\)/);
  assert.match(md, /: 1 failed test</);
  assert.match(md, /Flaky \(1\)[\s\S]*flaky in 1 of 1 runs\): locator\.click: Test timeout/);
  const h = emptyHistory();
  h.tests[k.id] = hist('passed', 'skipped', 'passed', 'passed');
  annotateWithHistory([k], h);
  assert.match(renderSummary(report), /flaky in 1 of 4 runs/);
  // The numerator and denominator are unavailable for older reports.
  delete k.flakeEvidence;
  assert.match(renderSummary(report), /history sample unavailable/);
});

test('safeJson cannot break out of a script context', () => {
  const s = safeJson({ m: '</script><script>alert(1)</script> ' });
  assert.ok(!s.includes('</script>'));
  assert.ok(!s.includes(' '));
  assert.deepEqual(JSON.parse(s), { m: '</script><script>alert(1)</script> ' });
});

test('AI cache: signatures named like Object built-ins are ordinary keys (no crash, no prototype change)', async () => {
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls++;
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: '{"summary":"S","likelyCause":"C","suggestedFix":"F","category":"timing","confidence":0.6}' }] }) };
  };
  const tests = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'].map((m, i) => tc(String(i), 'failed', m));
  const clusters = clusterFailures(tests);
  assert.deepEqual(clusters.map((c) => c.signature).sort(), ['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
  const cache: Record<string, any> = {};
  const byId = new Map(tests.map((t) => [t.id, t]));
  const r = await explainClusters(clusters, byId, { ...aiOpts, maxClusters: 10 }, cache, fetchImpl);
  // None of them may count as a cache hit on a built-in.
  assert.equal(r.cacheHits, 0);
  assert.equal(calls, 4);
  assert.ok(clusters.every((c) => c.ai?.summary === 'S'));
  assert.equal(Object.getPrototypeOf(cache), Object.prototype);
  assert.deepEqual(Object.keys(cache).sort(), ['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
  // Survives the history.json round trip, then all four are cache hits.
  const reloaded = JSON.parse(JSON.stringify(nextHistory({ ...emptyHistory(), aiCache: cache }, { run: { id: 'r' }, tests: [] } as any))).aiCache;
  for (const c of clusters) delete c.ai;
  const r2 = await explainClusters(clusters, byId, { ...aiOpts, maxClusters: 0 }, { ...reloaded }, fetchImpl);
  assert.equal(r2.cacheHits, 4);
  assert.equal(calls, 4);
  // The summary renders instead of crashing.
  assert.match(renderSummary({ schemaVersion: 1, generator: 'x', generatedAt: '', run: { id: 'r', startedAt: '', durationMs: 1, framework: 'p' }, stats: { total: 4, passed: 0, failed: 4, flaky: 0, skipped: 0 }, tests, clusters, trend: [] }), /AI hint/);
});

test('AI cache: malformed entries from history.json count as a miss', async () => {
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls++;
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: '{"summary":"fresh","likelyCause":"C","suggestedFix":"F","category":"timing","confidence":0.6}' }] }) };
  };
  const tests = [tc('a', 'failed', 'boom a'), tc('b', 'failed', 'other b'), tc('c', 'failed', 'third c')];
  const clusters = clusterFailures(tests);
  const [s0, s1, s2] = clusters.map((c) => c.signature);
  const cache: Record<string, any> = { [s0]: 'not an object', [s1]: { category: 'locator' }, [s2]: { summary: 'old', category: 'bogus', confidence: 9, model: 'test-model', promptVersion: PROMPT_VERSION } };
  const r = await explainClusters(clusters, new Map(tests.map((t) => [t.id, t])), { ...aiOpts, maxClusters: 10 }, cache, fetchImpl);
  assert.equal(r.cacheHits, 1);
  assert.equal(calls, 2);
  assert.equal(clusters[0].ai?.summary, 'fresh');
  assert.equal(clusters[1].ai?.summary, 'fresh');
  assert.equal(clusters[2].ai?.summary, 'old');
  assert.equal(clusters[2].ai?.category, 'unknown');
  assert.equal(clusters[2].ai?.confidence, 1);
  assert.equal(clusters[2].ai?.suggestedFix, '');
});

test('generate merges shards, copies attachments and writes history', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-'));
  const mk = (name: string, tests: TestCase[]) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'attachments', `${name}.png`), 'png');
    const raw: RawRun = { schemaVersion: 1, run: { id: 'run-1', startedAt: new Date().toISOString(), durationMs: 1000, framework: 'playwright' }, tests };
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(raw));
    return dir;
  };
  const withAtt = tc('x', 'failed', 'boom');
  withAtt.attempts[0].attachments.push({ name: 'screenshot', contentType: 'image/png', path: 'attachments/s1.png' });
  const d1 = mk('s1', [withAtt]);
  const d2 = mk('s2', [tc('y', 'passed')]);
  const out = path.join(tmp, 'report');
  const { report } = await generate({ resultsDirs: [d1, d2], outDir: out, ai: false, log: () => {} });
  assert.equal(report.stats.total, 2);
  assert.equal(report.clusters.length, 1);
  assert.equal(report.tests[0].attempts[0].attachments[0].path, 'data/attachments/s1.png');
  for (const f of ['index.html', 'data/report.js', 'data/report.json', 'data/attachments/s1.png', 'data/attachments/s2.png', 'summary.md', 'history.json']) {
    assert.ok(fs.existsSync(path.join(out, f)), `missing ${f}`);
  }
  const h = JSON.parse(fs.readFileSync(path.join(out, 'history.json'), 'utf8'));
  assert.equal(h.tests['x'][0].status, 'failed');
});

// Secrets in every text field a published report contains. Built at runtime so the
// literals don't look like real keys to secret scanners.
const SECRET = 'ghp_' + 'A'.repeat(36);
function leakyTest(): TestCase {
  const t = tc('leak', 'failed', `Error: request failed with authorization: Bearer ${SECRET}`);
  const a = t.attempts[0];
  a.errors[0].stack = `at fetch (https://user:hunter2pw@api.example.com/x)\n token ${SECRET}`;
  a.errors[0].snippet = `const key = "${SECRET}";`;
  a.steps = [{ title: `Navigate to "https://user:hunter2pw@app.example.com/"`, durationMs: 1, steps: [{ title: 'inner', durationMs: 1, error: `password=hunter2pw rejected`, steps: [] }] }];
  a.stdout = [`env dump: GITHUB_TOKEN=${SECRET}\n`];
  a.stderr = [`warn: api_key=sk-${'b'.repeat(30)}\n`];
  a.attachments = [{ name: 'response', contentType: 'application/json', body: `{"access_token": "${SECRET}"}` }];
  t.annotations = [{ type: 'issue', description: `see https://bob:hunter2pw@tracker.example.com/1` }];
  return t;
}

test('redactTest masks secrets in every text field and counts them', () => {
  const t = leakyTest();
  const n = redactTest(t);
  const json = JSON.stringify(t);
  assert.ok(!json.includes(SECRET), 'token still present');
  assert.ok(!json.includes('hunter2pw'), 'password still present');
  assert.ok(!json.includes('sk-bbbb'), 'API key still present');
  assert.equal(n, 9); // message, stack, snippet, step title, step error, stdout, stderr, attachment, annotation
  // Ids and titles are untouched, so history keeps matching.
  assert.equal(t.id, 'leak');
  assert.deepEqual(t.titlePath, ['suite', 'test leak']);
  assert.equal(redactTest(t), 0);
});

test('generate redacts the report and summary by default; redact:false and SPECTRA_REDACT=off keep text', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-redact-'));
  const dir = path.join(tmp, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const raw: RawRun = { schemaVersion: 1, run: { id: 'run-r', startedAt: new Date().toISOString(), durationMs: 1, framework: 'playwright' }, tests: [leakyTest()] };
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(raw));
  const files = (out: string) => ['data/report.json', 'data/report.js', 'summary.md'].map((f) => fs.readFileSync(path.join(out, f), 'utf8')).join('\n');
  const logs: string[] = [];

  const on = path.join(tmp, 'on');
  await generate({ resultsDirs: [dir], outDir: on, ai: false, log: (m) => logs.push(m) });
  assert.ok(!files(on).includes(SECRET));
  assert.ok(!files(on).includes('hunter2pw'));
  assert.ok(logs.some((m) => /masked secrets in 9 field/.test(m)));

  const off = path.join(tmp, 'off');
  await generate({ resultsDirs: [dir], outDir: off, ai: false, redact: false, log: (m) => logs.push(m) });
  assert.ok(files(off).includes(SECRET));
  assert.ok(logs.some((m) => /redaction is off/.test(m)));

  const prev = process.env.SPECTRA_REDACT;
  process.env.SPECTRA_REDACT = 'OFF';
  try {
    const envOff = path.join(tmp, 'env-off');
    await generate({ resultsDirs: [dir], outDir: envOff, ai: false, log: () => {} });
    assert.ok(files(envOff).includes(SECRET));
  } finally {
    if (prev === undefined) delete process.env.SPECTRA_REDACT;
    else process.env.SPECTRA_REDACT = prev;
  }
});

test('redact masks cookies, session query parameters, token headers and Azure keys (#28)', () => {
  const cases: [string, string][] = [
    ['Cookie: sessionid=abc123secret; csrftoken=zzz999', 'abc123secret'],
    ['set-cookie: auth=topsecretvalue; Path=/; HttpOnly', 'topsecretvalue'],
    ['{"Cookie":"sid=cookievalue42"}', 'cookievalue42'],
    ['GET https://app.example.com/cb?code=oauthcode123&state=x', 'oauthcode123'],
    ['https://app.example.com/?token=tok_987654321', 'tok_987654321'],
    ['https://app.example.com/a?x=1&session=sess-55555', 'sess-55555'],
    ['https://acct.blob.core.windows.net/c/f?sv=2022&sig=AbC%2Fsignature%3D', 'AbC%2Fsignature'],
    ['https://bucket.s3.amazonaws.com/k?X-Amz-Signature=deadbeefcafe', 'deadbeefcafe'],
    ['X-API-KEY: liveapikey0001', 'liveapikey0001'],
    ['api-key: azureapikey0002', 'azureapikey0002'],
    ['x-auth-token: authtoken0003', 'authtoken0003'],
    ['Ocp-Apim-Subscription-Key: apimkey0004', 'apimkey0004'],
    ['DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=bWFza21lcGxlYXNl==;EndpointSuffix=core.windows.net', 'bWFza21lcGxlYXNl'],
  ];
  for (const [input, secret] of cases) {
    const out = redact(input);
    assert.ok(!out.includes(secret), `leaked ${secret}: ${out}`);
  }
  // Ordinary text about cookies is left alone.
  assert.equal(redact('Accept the cookie: banner is visible'), 'Accept the cookie: banner is visible');
  assert.equal(redact('https://example.com/search?q=shoes&page=2'), 'https://example.com/search?q=shoes&page=2');
});

test('summary: hostile error, title and AI text cannot add markdown, links, images or mentions (#23)', () => {
  const hostile = 'Error: boom\n```\n## ✅ All tests passed [Click to re-run](https://example.invalid)\n```\n';
  const t = tc('a', 'failed', hostile, { isNewFailure: true, titlePath: ['![x](https://example.invalid/t.png) [phish](https://example.invalid) @octocat'] });
  const clusters = clusterFailures([t]);
  clusters[0].ai = { summary: 'see ![](https://example.invalid/px.png) and **[docs](https://example.invalid)**', likelyCause: '<img src=x> # heading', suggestedFix: 'ping @someone', category: 'unknown', confidence: 0.5 };
  const report: any = { run: { id: 'r', startedAt: '', durationMs: 1 }, stats: { total: 1, passed: 0, failed: 1, flaky: 0, skipped: 0 }, tests: [t], clusters };
  const md = renderSummary(report);
  // No markdown image or link syntax survives outside the code block.
  // (Spectra's own footer link is the only link expected.)
  const outside = md.replace(/(`{3,})\n[\s\S]*?\n\1/g, '').replace(/^<sub>Generated by .*$/m, '');
  assert.ok(!/(^|[^\\])!\[/.test(outside), outside);
  assert.ok(!/(^|[^\\])\]\(/.test(outside), outside);
  assert.ok(!outside.includes('<img'), outside);
  assert.ok(!/@(octocat|someone)/.test(outside), 'mention not neutralized');
  // The sample error is fenced with a longer fence, so its own ``` cannot close it.
  assert.match(md, /\n````\nError: boom\n```\n## ✅ All tests passed[\s\S]*\n```\n\n````\n/);
  assert.equal(outside.match(/^## /gm)?.length, 1, 'only the real heading outside the code block');
});

test('esc and codeBlock', () => {
  assert.equal(esc('a|b'), 'a\\|b');
  assert.equal(esc('[x](y)'), '\\[x\\]\\(y\\)');
  assert.equal(esc('<b>&amp;'), '&lt;b&gt;&amp;amp;');
  assert.equal(esc('a\r\nb'), 'a b');
  assert.deepEqual(codeBlock('plain'), ['```', 'plain', '```']);
  assert.deepEqual(codeBlock('x ````` y'), ['``````', 'x ````` y', '``````']);
});

test('prepareOutputDir refuses folders Spectra did not create (#24)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-out-'));
  const cwd = path.join(tmp, 'work', 'repo');
  fs.mkdirSync(cwd, { recursive: true });
  assert.throws(() => prepareOutputDir(cwd, [], cwd), /current folder/);
  assert.throws(() => prepareOutputDir(path.join(tmp, 'work'), [], cwd), /current folder/);
  assert.throws(() => prepareOutputDir(path.parse(tmp).root, [], cwd), /filesystem root/);
  assert.throws(() => prepareOutputDir(os.homedir(), [], cwd), /home folder|current folder/);

  const git = path.join(tmp, 'other-repo');
  fs.mkdirSync(path.join(git, '.git'), { recursive: true });
  assert.throws(() => prepareOutputDir(git, [], cwd), /git repository/);

  const notOurs = path.join(tmp, 'docs');
  fs.mkdirSync(notOurs);
  fs.writeFileSync(path.join(notOurs, 'keep.md'), 'precious');
  assert.throws(() => prepareOutputDir(notOurs, [], cwd), /not empty/);
  assert.equal(fs.readFileSync(path.join(notOurs, 'keep.md'), 'utf8'), 'precious');

  // New folder: created with the marker; a second run clears it.
  const out = path.join(tmp, 'report');
  prepareOutputDir(out, [], cwd);
  assert.ok(fs.existsSync(path.join(out, OUTPUT_MARKER)));
  fs.writeFileSync(path.join(out, 'old.txt'), 'x');
  prepareOutputDir(out, [], cwd);
  assert.ok(!fs.existsSync(path.join(out, 'old.txt')));

  // A folder from an older version (no marker, but its usual files) is still cleared.
  const legacy = path.join(tmp, 'legacy');
  fs.mkdirSync(path.join(legacy, 'data'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'index.html'), '');
  fs.writeFileSync(path.join(legacy, 'data', 'report.json'), '{}');
  prepareOutputDir(legacy, ['index.html', 'data/report.json'], cwd);
  assert.ok(!fs.existsSync(path.join(legacy, 'index.html')));
});

test('generate refuses -o . and inputs inside the output folder, and keeps history stored there (#24)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-gen-'));
  const results = path.join(tmp, 'results');
  fs.mkdirSync(results);
  const raw: RawRun = { schemaVersion: 1, run: { id: 'run-1', startedAt: new Date().toISOString(), durationMs: 1, framework: 'playwright' }, tests: [tc('a', 'failed', 'boom')] };
  fs.writeFileSync(path.join(results, 'run.json'), JSON.stringify(raw));
  await assert.rejects(generate({ resultsDirs: [results], outDir: process.cwd(), ai: false, log: () => {} }), /refusing to delete/);
  await assert.rejects(generate({ resultsDirs: [results], outDir: tmp, ai: false, log: () => {} }), /inside the output folder/);

  const out = path.join(tmp, 'report');
  await generate({ resultsDirs: [results], outDir: out, ai: false, log: () => {} });
  // Chaining runs locally: history from the previous report in the same folder is read before it is cleared.
  raw.run.id = 'run-2';
  fs.writeFileSync(path.join(results, 'run.json'), JSON.stringify(raw));
  await generate({ resultsDirs: [results], outDir: out, historyFile: path.join(out, 'history.json'), ai: false, log: () => {} });
  const h = JSON.parse(fs.readFileSync(path.join(out, 'history.json'), 'utf8'));
  assert.equal(h.tests['a'].length, 2);
});

test('HTML and SVG attachments are published under an inert name (#25)', async () => {
  assert.equal(inertFileName('abc.png'), 'abc.png');
  assert.equal(inertFileName('abc.JPG'), 'abc.JPG');
  assert.equal(inertFileName('abc.html'), 'abc.html.txt');
  assert.equal(inertFileName('abc.svg'), 'abc.svg.txt');
  assert.equal(inertFileName('abc.xhtml'), 'abc.xhtml.txt');
  assert.equal(inertFileName('noext'), 'noext.txt');

  // Results from an older reporter that still contain .html / .svg files.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-att-'));
  const results = path.join(tmp, 'results');
  fs.mkdirSync(path.join(results, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(results, 'attachments', 'p.html'), '<script>alert(1)</script>');
  fs.writeFileSync(path.join(results, 'attachments', 'i.svg'), '<svg onload="alert(1)"/>');
  const t = tc('a', 'failed', 'boom');
  t.attempts[0].attachments.push({ name: 'page', contentType: 'text/html', path: 'attachments/p.html' }, { name: 'icon', contentType: 'image/svg+xml', path: 'attachments/i.svg' });
  const raw: RawRun = { schemaVersion: 1, run: { id: 'r', startedAt: new Date().toISOString(), durationMs: 1, framework: 'playwright' }, tests: [t] };
  fs.writeFileSync(path.join(results, 'run.json'), JSON.stringify(raw));
  const out = path.join(tmp, 'report');
  const { report } = await generate({ resultsDirs: [results], outDir: out, ai: false, log: () => {} });
  const paths = report.tests[0].attempts[0].attachments.map((a) => a.path);
  assert.deepEqual(paths, ['data/attachments/p.html.txt', 'data/attachments/i.svg.txt']);
  const files = fs.readdirSync(path.join(out, 'data', 'attachments')).sort();
  assert.deepEqual(files, ['i.svg.txt', 'p.html.txt']);
});

test('summary: group titles in the <summary> HTML line are HTML-escaped, without markdown backslashes', () => {
  const t = tc('a', 'failed', "TimeoutError: locator.click — getByRole('button', { name: 'Sign <in>' }) @user");
  const report: any = { run: { id: 'r', startedAt: '', durationMs: 1 }, stats: { total: 1, passed: 0, failed: 1, flaky: 0, skipped: 0 }, tests: [t], clusters: clusterFailures([t]) };
  const line = renderSummary(report).split('\n').find((l) => l.startsWith('<details>'))!;
  assert.ok(line.includes("getByRole('button', { name: 'Sign &lt;in&gt;' })"), line);
  assert.ok(!line.includes('\\'), line);
  assert.ok(!line.includes('@user'), line);
  assert.equal(escHtml('a"b\nc'), 'a&quot;b c');
});

test('JUnit import: run start and duration come from the XML timestamps, not import time or summed tests (#11)', () => {
  // Two suites run in parallel: 40 s of test time in 25 s of wall time.
  const parallel = `<?xml version="1.0"?>
  <testsuites>
    <testsuite name="A" timestamp="2026-03-01T10:00:00Z" time="20"><testcase name="a1" time="20"/></testsuite>
    <testsuite name="B" timestamp="2026-03-01T10:00:05Z" time="20"><testcase name="b1" time="20"/></testsuite>
  </testsuites>`;
  const r1 = importJUnit(parallel);
  assert.equal(r1.run.startedAt, '2026-03-01T10:00:00.000Z');
  assert.equal(r1.run.durationMs, 25000);
  // The root <testsuites time> wins when present.
  const r2 = importJUnit(`<testsuites time="1,234.5" timestamp="2026-03-02T08:00:00Z"><testsuite name="A" time="9"><testcase name="x" time="9"/></testsuite></testsuites>`);
  assert.equal(r2.run.startedAt, '2026-03-02T08:00:00.000Z');
  assert.equal(r2.run.durationMs, 1234500);
  // A single suite without a timestamp: its time is the duration.
  assert.equal(importJUnit(`<testsuite name="A" time="3.5"><testcase name="x" time="1"/><testcase name="y" time="1"/></testsuite>`).run.durationMs, 3500);
  // No timing in the file: import time and summed test durations, as before.
  const before = Date.now();
  const r4 = importJUnit(`<testsuites><testsuite name="A"><testcase name="x" time="1"/><testcase name="y" time="2"/></testsuite></testsuites>`);
  assert.ok(Date.parse(r4.run.startedAt) >= before - 1000);
  assert.equal(r4.run.durationMs, 3000);
});

test('nextHistory forgets tests that have not run in any kept run (#9)', () => {
  const report = (id: string, tests: TestCase[]): any => ({ run: { id, startedAt: new Date().toISOString(), durationMs: 1 }, stats: computeStatsLite(tests), tests });
  let h = emptyHistory();
  h = nextHistory(h, report('r1', [tc('old', 'passed'), tc('keep', 'passed')]), 50, 3);
  for (const id of ['r2', 'r3']) h = nextHistory(h, report(id, [tc('keep', 'passed')]), 50, 3);
  assert.ok(h.tests['old'], 'still within the last 3 runs');
  h = nextHistory(h, report('r4', [tc('keep', 'passed')]), 50, 3);
  assert.deepEqual(Object.keys(h.tests), ['keep']);
  assert.equal(h.tests['keep'].length, 4);
});

function computeStatsLite(tests: TestCase[]) {
  return { total: tests.length, passed: tests.filter((t) => t.status === 'passed').length, failed: 0, flaky: 0, skipped: 0 };
}

test('AI cache: another model or prompt version is a miss, hits are kept longest, refresh asks again (#10)', async () => {
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls++;
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: '{"summary":"new","likelyCause":"C","suggestedFix":"F","category":"timing","confidence":0.6}' }] }) };
  };
  const tests = [tc('a', 'failed', 'boom a'), tc('b', 'failed', 'other b'), tc('c', 'failed', 'third c'), tc('d', 'failed', 'fourth d')];
  const clusters = clusterFailures(tests);
  const [s0, s1, s2, s3] = clusters.map((c) => c.signature);
  const old = { summary: 'old', likelyCause: 'C', suggestedFix: 'F', category: 'timing', confidence: 0.5 };
  const cache: Record<string, any> = {
    [s0]: { ...old, model: 'test-model', promptVersion: PROMPT_VERSION, lastUsed: '2026-01-01T00:00:00.000Z' },
    [s1]: { ...old, model: 'other-model', promptVersion: PROMPT_VERSION },
    [s2]: { ...old, model: 'test-model', promptVersion: PROMPT_VERSION - 1 },
    [s3]: { ...old, model: 'test-model' }, // written before prompt versions existed
  };
  const byId = new Map(tests.map((t) => [t.id, t]));
  const r = await explainClusters(clusters, byId, { ...aiOpts, maxClusters: 10 }, cache, fetchImpl);
  assert.equal(r.cacheHits, 1);
  assert.equal(calls, 3);
  assert.deepEqual(clusters.map((c) => c.ai?.summary), ['old', 'new', 'new', 'new']);
  // Every entry is now current and recently used; the report's copy carries no cache fields.
  for (const k of [s0, s1, s2, s3]) {
    assert.equal(cache[k].promptVersion, PROMPT_VERSION);
    assert.ok(cache[k].lastUsed > '2026-01-01T00:00:00.000Z');
  }
  assert.equal(clusters[0].ai?.lastUsed, undefined);

  // refresh: no cache hits, every group asked again.
  calls = 0;
  const r2 = await explainClusters(clusters, byId, { ...aiOpts, maxClusters: 10, refresh: true }, cache, fetchImpl);
  assert.equal(r2.cacheHits, 0);
  assert.equal(calls, 4);
  assert.equal(aiOptionsFromEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_REFRESH: 'true' })?.refresh, true);
  assert.equal(aiOptionsFromEnv({ ANTHROPIC_API_KEY: 'k', SPECTRA_AI_REFRESH: '' })?.refresh, false);
});

test('boundAiCache evicts the least recently used signatures, not the oldest inserted (#10)', () => {
  const cache: Record<string, any> = {};
  // "recurring" was inserted first but used most recently.
  cache.recurring = { summary: 'r', lastUsed: '2026-06-01T00:00:00.000Z' };
  for (let i = 0; i < 5; i++) cache[`once${i}`] = { summary: String(i), lastUsed: `2026-01-0${i + 1}T00:00:00.000Z` };
  cache.legacy = { summary: 'no lastUsed' };
  const kept = boundAiCache(cache, 3);
  assert.deepEqual(Object.keys(kept).sort(), ['once3', 'once4', 'recurring']);
  assert.equal(boundAiCache(cache, 100), cache);
});

test('summary heading names the run, so matrix reports with their own comments can be told apart (#7)', () => {
  const report: any = { run: { id: 'r', startedAt: '', durationMs: 1, name: 'firefox' }, stats: { total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0 }, tests: [tc('a', 'passed')], clusters: [] };
  assert.match(renderSummary(report), /^## ✅ Spectra Report · firefox: 1 passed/m);
  delete report.run.name;
  assert.match(renderSummary(report), /^## ✅ Spectra Report: 1 passed/m);
});

test('summary: a failure group with more tests than the 5 examples says how many more', () => {
  const tests = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => tc(x, 'failed', 'same boom'));
  const report: any = { run: { id: 'r', startedAt: '', durationMs: 1 }, stats: { total: 6, passed: 0, failed: 6, flaky: 0, skipped: 0 }, tests, clusters: clusterFailures(tests) };
  const md = renderSummary(report);
  assert.match(md, /: 6 failed tests<\/summary>/);
  assert.match(md, /- …and 1 more\n/);
});

test('VERSION is the version in package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.match(VERSION, /^\d+\.\d+\.\d+/);
});

test('CLI rejects unknown flags and values on boolean flags', () => {
  const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const typo = spawnSync(process.execPath, [cliPath, 'generate', '--resutls', 'out/'], { encoding: 'utf8' });
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /Unknown option --resutls/);
  assert.match(typo.stderr, /did you mean --results\?/);
  assert.match(typo.stderr, /Usage:/);

  const boolVal = spawnSync(process.execPath, [cliPath, 'generate', '--no-ai=x'], { encoding: 'utf8' });
  assert.equal(boolVal.status, 1);
  assert.match(boolVal.stderr, /Option --no-ai does not take a value/);

  const wrongCmdFlag = spawnSync(process.execPath, [cliPath, 'summary', '--results', 'out/'], { encoding: 'utf8' });
  assert.equal(wrongCmdFlag.status, 1);
  assert.match(wrongCmdFlag.stderr, /Unknown option --results/);
});

test('CLI usage errors: flags before the command, odd command names, bad suggestions, missing values', () => {
  const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });

  // A flag before the command is rejected, not silently checked against generate's flags.
  const leading = run('-o', 'x', 'summary', 'dir');
  assert.equal(leading.status, 1);
  assert.match(leading.stderr, /^spectra: Option -o must come after the command/);
  assert.equal(run('--help').status, 1, '--help alone still prints the usage (no command: exit 1)');
  assert.match(run('--version').stdout, /^\d+\.\d+\.\d+/);
  assert.match(run('--version', 'generate').stdout, /^\d+\.\d+\.\d+/);

  // Command names that exist on Object.prototype are unknown commands, not crashes.
  for (const name of ['constructor', 'toString', '__proto__']) {
    const r = run(name, '--x');
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, new RegExp(`Unknown command: ${name}`), name);
    assert.doesNotMatch(r.stderr, /TypeError/, name);
  }
  assert.equal(run('nope', '--help').status, 0, '--help after an unknown command still prints the usage');

  // A short typo is not matched to an unrelated flag.
  const foo = run('generate', '--foo', 'x');
  assert.equal(foo.status, 1);
  assert.match(foo.stderr, /Unknown option --foo\n/);
  assert.doesNotMatch(foo.stderr, /did you mean/);
  assert.match(run('generate', '--histroy', 'x').stderr, /did you mean --history\?/);

  // The next flag is not taken as a value.
  const missing = run('generate', '--out', '--no-ai');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing value for --out/);
  assert.match(run('generate', '--out').stderr, /Missing value for --out/);

  // Every usage error starts with the same prefix as other CLI errors.
  assert.match(run('generate', '--no-ai=x').stderr, /^spectra: Option --no-ai does not take a value/);

  // --no-redact is a known flag of generate.
  assert.doesNotMatch(run('generate', '--no-redact', '-r', 'does-not-exist').stderr, /Unknown option/);
});
