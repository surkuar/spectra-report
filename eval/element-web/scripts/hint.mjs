// usage: node hint.mjs <run.json> [--include-flaky] [--title <substr>] [--run-context | --spectra-context] [--usage <file>] [--call]
// --run-context: the original prototype for finding 8; appends the run's other groups (signatures only) to each prompt.
// --spectra-context: the run context as shipped in Spectra (PR #37, buildRunContext), with each group's evidence line.
// --change-context: Spectra's change context (buildChangeContext) from runs/<id>/changes.json (see changes.mjs).
// Builds Spectra's exact AI prompts; with --call, sends them to Anthropic and records token usage.
import { readFileSync, appendFileSync } from 'node:fs';
import { clusterFailures, buildPrompt, buildRunContext, buildChangeContext, redactTest } from 'spectra-report';
import { dirname, join } from 'node:path';
import { SYSTEM_PROMPT, DEFAULT_MODELS } from '../node_modules/spectra-report/dist/src/ai.js';
const a = process.argv.slice(2), run = JSON.parse(readFileSync(a[0], 'utf8'));
const flaky = a.includes('--include-flaky'), call = a.includes('--call');
const ti = a.indexOf('--title'), only = ti > 0 ? a[ti + 1] : null;
const ui = a.indexOf('--usage'), usageFile = ui > 0 ? a[ui + 1] : 'usage.jsonl';
const withContext = a.includes('--run-context'), spectraContext = a.includes('--spectra-context'), changeContext = a.includes('--change-context');
const changes = changeContext ? JSON.parse(readFileSync(join(dirname(a[0]), '..', 'changes.json'), 'utf8')) : undefined;
let tests = run.tests; tests.forEach((t) => redactTest(t)); if (a.includes("--prefer-specific")) for (const t of tests) for (const x of t.attempts) if (x.errors.length > 1 && /^Test timeout of \d+ms exceeded\.?$/.test(x.errors[0].message.trim())) x.errors.push(x.errors.shift());
if (flaky) tests = tests.map((t) => t.status === 'flaky'
  ? { ...t, status: 'failed', attempts: t.attempts.filter((x) => x.status !== 'passed') } : t);
if (only) tests = tests.filter((t) => t.status !== 'failed' || t.titlePath.join(' ').includes(only));
const clusters = clusterFailures(tests), byId = new Map(tests.map((t) => [t.id, t]));
const key = (process.env.ANTHROPIC_API_KEY ?? '').trim();
if (call && !/^[!-~]+$/.test(key)) { console.error(`ANTHROPIC_API_KEY is ${key ? `invalid: ${key.length} chars, ${[...key].filter((ch) => !/[!-~]/.test(ch)).length} not allowed (spaces/control chars)` : 'not set in this window'}`); process.exit(1); }
const model = process.env.SPECTRA_AI_MODEL || DEFAULT_MODELS.anthropic;
// Finding 8: one short block of run context, the same for every group except that the group itself is left out.
const MAX_OTHERS = 5, SIG_CHARS = 160;
const failedTotal = tests.filter((t) => t.status === 'failed').length, flakyTotal = tests.filter((t) => t.status === 'flaky').length;
function runContext(c) {
  const others = clusters.filter((o) => o !== c).slice(0, MAX_OTHERS);
  if (!others.length) return '';
  const line = (o) => `- ${o.testIds.length} test${o.testIds.length === 1 ? '' : 's'}${o.failed === 0 ? ' (flaky)' : ''}: ${o.signature.slice(0, SIG_CHARS)}`;
  return `\n\nRun context: this run has ${failedTotal} failed and ${flakyTotal} flaky tests in ${clusters.length} groups. The largest other groups:\n${others.map(line).join('\n')}\n` +
    "Groups in one run can share a root cause, such as a dependency, build or environment change. If another group's error likely explains this one, say so. If not, ignore this context.";
}
for (const c of clusters.slice(0, 10)) {
  // The same context explainClusters builds: change context first, then run context.
  const ctx = [changeContext ? buildChangeContext(changes) : '', spectraContext ? buildRunContext(c, clusters, byId) : ''].filter(Boolean).join('\n\n');
  const prompt = buildPrompt(c, c.testIds.map((i) => byId.get(i)), 6000, [], ctx) + (withContext ? runContext(c) : '');
  if (ctx && !prompt.includes(ctx.split('\n')[0])) console.error(`context dropped for ${c.id}: ${ctx.length} chars`);
  console.log(`\n### group ${c.id} (${c.testIds.length} tests): ${c.title}\n--- prompt (${prompt.length} chars) ---\n${prompt}`);
  if (!call) continue;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 1500, system: SYSTEM_PROMPT, messages: [{ role: 'user', content: prompt }] }) });
  const j = await r.json();
  if (!r.ok) { console.error(`Anthropic API ${r.status}: ${j.error?.message ?? JSON.stringify(j)}`); process.exit(2); }
  console.log('--- response ---\n' + ((j.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('') || JSON.stringify(j)) + `\nusage: ${JSON.stringify(j.usage)}`);
  appendFileSync(usageFile, JSON.stringify({ run: a[0], cluster: c.id, model, maxTokens: 1500, runContext: spectraContext ? 'spectra' : withContext, changeContext, usage: j.usage }) + '\n');
}
