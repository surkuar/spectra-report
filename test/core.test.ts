import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clusterFailures, errorSignature, extractLocator, normalizeLine } from '../src/cluster.js';
import { flakeRate, annotateWithHistory, emptyHistory, nextHistory } from '../src/history.js';
import { redact, redactTest } from '../src/redact.js';
import { importJUnit, parseXml } from '../src/importers/junit.js';
import { aiOptionsFromEnv, buildPrompt, explainClusters, parseInsight, type AiOptions, type FetchLike } from '../src/ai.js';
import { renderSummary, COMMENT_MARKER } from '../src/summary.js';
import { generate, safeJson } from '../src/generate.js';
import type { HistoryEntry, RawRun, Status, TestCase } from '../src/types.js';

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

test('flakeRate: retries and blips count, a lasting break does not', () => {
  assert.equal(flakeRate(hist('passed', 'passed', 'passed'), 'passed'), 0);
  assert.equal(flakeRate(hist('passed', 'passed', 'passed'), 'failed'), 0);
  assert.equal(flakeRate(hist('passed', 'failed', 'failed'), 'failed'), 0);
  assert.equal(flakeRate(hist('passed', 'flaky', 'passed'), 'flaky'), 0.5);
  assert.equal(flakeRate(hist('passed', 'failed', 'passed'), 'passed'), 0.25);
  assert.equal(flakeRate([], 'passed'), 0);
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

test('importJUnit uses testsuite timestamps and root/suite time for run start and duration', () => {
  const withRootTime = `
    <testsuites time="4.25" timestamp="2026-10-01T10:00:00Z">
      <testsuite name="s1" timestamp="2026-10-01T10:00:01Z" time="2.0">
        <testcase name="a" time="2.0"/>
      </testsuite>
      <testsuite name="s2" timestamp="2026-10-01T10:00:00Z" time="3.5">
        <testcase name="b" time="3.5"/>
      </testsuite>
    </testsuites>`;
  const r1 = importJUnit(withRootTime);
  assert.equal(r1.run.startedAt, '2026-10-01T10:00:00.000Z');
  assert.equal(r1.run.durationMs, 4250);

  const parallelSuites = `
    <testsuites>
      <testsuite name="s1" timestamp="2026-10-01T10:00:00Z" time="2.0">
        <testcase name="a" time="2.0"/>
      </testsuite>
      <testsuite name="s2" timestamp="2026-10-01T10:00:01Z" time="2.0">
        <testcase name="b" time="2.0"/>
      </testsuite>
    </testsuites>`;
  const r2 = importJUnit(parallelSuites);
  assert.equal(r2.run.startedAt, '2026-10-01T10:00:00.000Z');
  assert.equal(r2.run.durationMs, 3000);
});

const aiOpts: AiOptions = { provider: 'anthropic', apiKey: 'k', model: 'test-model', maxClusters: 2, maxChars: 4000, timeoutMs: 2000 };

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
  assert.equal(calls[0].headers['x-api-key'], 'k');
  assert.equal(calls[0].body.model, 'test-model');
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
  const cache: Record<string, any> = { [s0]: 'not an object', [s1]: { category: 'locator' }, [s2]: { summary: 'old', category: 'bogus', confidence: 9 } };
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
