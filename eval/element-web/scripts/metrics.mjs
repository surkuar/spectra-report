// usage: node bin/metrics.mjs [runsDir] [usage.jsonl]  -> writes metrics.json and prints a markdown table
// If usage.jsonl (from hint.mjs --call) exists, also prints measured tokens and cost next to the estimate.
// Old = Spectra 0.2.0 grouping (failed tests only, errors[0]); New = branch fix/flaky-groups-primary-error.
import fs from 'node:fs';
import path from 'node:path';
import { clusterFailures, failureGroups, flakyGroups, errorSignature, buildPrompt, redactTest } from 'spectra-report';
import { SYSTEM_PROMPT } from '../node_modules/spectra-report/dist/src/ai.js';

const runsDir = process.argv[2] ?? 'runs';
const MAX_GROUPS = 10; // SPECTRA_AI_MAX_CLUSTERS default
const OUT_TOKENS = 250; // assumed reply size: JSON with 5 short fields (max_tokens is 700)
const CHARS_PER_TOKEN = 4; // rough estimate; replace with usage.input_tokens once a key is used
const PRICE = { haiku: { in: 0.1, out: 0.5 }, sonnet: { in: 2, out: 10 } }; // $ per 1M tokens, cached 2026-11-03

function oldPrimary(t) {
  for (let i = t.attempts.length - 1; i >= 0; i--) if (t.attempts[i].errors[0]) return t.attempts[i].errors[0];
}
function oldGroups(tests) {
  const sigs = new Map();
  for (const t of tests) if (t.status === 'failed') {
    const s = errorSignature(oldPrimary(t) ?? { message: 'Failed without an error message' });
    sigs.set(s, (sigs.get(s) ?? 0) + 1);
  }
  return sigs;
}

const ids = fs.readdirSync(runsDir).filter((d) => fs.existsSync(path.join(runsDir, d, 'spectra-results', 'run.json'))).sort();
const seen = new Set(); // signatures already explained, one cache for all runs: upper bound
// Spectra keeps the AI cache in <branch>/history.json on gh-pages, so in practice a run only
// reuses answers from earlier runs on the same branch (first run: base branch, not modelled).
const branchOf = new Map(fs.existsSync('branches.tsv')
  ? fs.readFileSync('branches.tsv', 'utf8').trim().split('\n').map((l) => { const [id, br, ev, at] = l.split('\t'); return [id, { br, ev, at }]; })
  : []);
const seenByBranch = new Map();
const estByGroup = new Map(); // `${run}/${cluster}` -> estimated input tokens for that one call
const rows = [];
for (const id of ids) {
  const run = JSON.parse(fs.readFileSync(path.join(runsDir, id, 'spectra-results', 'run.json'), 'utf8'));
  const tests = run.tests;
  tests.forEach((t) => redactTest(t));
  const old = oldGroups(tests);
  const clusters = clusterFailures(tests);
  const byId = new Map(tests.map((t) => [t.id, t]));
  const explained = clusters.slice(0, MAX_GROUPS);
  let promptChars = 0, cachedCalls = 0, branchCalls = 0;
  const meta = branchOf.get(id) ?? { br: id, ev: '?', at: '' };
  if (!seenByBranch.has(meta.br)) seenByBranch.set(meta.br, new Set());
  const bseen = seenByBranch.get(meta.br);
  for (const c of explained) {
    const chars = buildPrompt(c, c.testIds.map((i) => byId.get(i)), 6000).length;
    promptChars += chars;
    estByGroup.set(`${id}/${c.id}`, Math.round((chars + SYSTEM_PROMPT.length) / CHARS_PER_TOKEN));
    if (!seen.has(c.signature)) { cachedCalls++; seen.add(c.signature); }
    if (!bseen.has(c.signature)) { branchCalls++; bseen.add(c.signature); }
  }
  const calls = explained.length;
  const inTok = Math.round((promptChars + calls * SYSTEM_PROMPT.length) / CHARS_PER_TOKEN);
  const outTok = calls * OUT_TOKENS;
  const cost = (p, share = 1) => ((inTok * p.in + outTok * p.out) / 1e6) * share;
  rows.push({
    run: id,
    event: meta.ev,
    createdAt: meta.at,
    tests: tests.length,
    failed: tests.filter((t) => t.status === 'failed').length,
    flaky: tests.filter((t) => t.status === 'flaky').length,
    oldGroups: old.size,
    oldGenericTimeoutGroups: [...old.keys()].filter((s) => s.startsWith('Test timeout of')).length,
    newFailureGroups: failureGroups(clusters).length,
    newFlakyGroups: flakyGroups(clusters).length,
    newGenericTimeoutGroups: clusters.filter((c) => c.signature.startsWith('Test timeout of')).length,
    aiCalls: calls,
    aiCallsBranchCache: branchCalls,
    aiCallsSharedCache: cachedCalls,
    estInputTokens: inTok,
    estOutputTokens: outTok,
    estCostHaiku: cost(PRICE.haiku),
    estCostHaikuBranchCache: calls ? cost(PRICE.haiku, branchCalls / calls) : 0,
    estCostSonnet: cost(PRICE.sonnet),
  });
}
fs.writeFileSync('metrics.json', JSON.stringify(rows, null, 1));

const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
const med = (k) => { const v = rows.map((r) => r[k]).sort((a, b) => a - b); const n = v.length; return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; };
const $ = (n) => '$' + n.toFixed(5);
console.log('| Run | Event | Tests | Failed | Flaky | Groups before | of which "Test timeout" | Failure groups after | Flaky groups after | AI calls (no cache) | branch cache | shared cache | Est. input tokens | Est. cost Haiku 5.5 | Est. cost, branch cache |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.run} | ${r.event} | ${r.tests} | ${r.failed} | ${r.flaky} | ${r.oldGroups} | ${r.oldGenericTimeoutGroups} | ${r.newFailureGroups} | ${r.newFlakyGroups} | ${r.aiCalls} | ${r.aiCallsBranchCache} | ${r.aiCallsSharedCache} | ${r.estInputTokens} | ${$(r.estCostHaiku)} | ${$(r.estCostHaikuBranchCache)} |`);
console.log(`| **Total (${rows.length} runs)** | | ${sum('tests')} | ${sum('failed')} | ${sum('flaky')} | ${sum('oldGroups')} | ${sum('oldGenericTimeoutGroups')} | ${sum('newFailureGroups')} | ${sum('newFlakyGroups')} | ${sum('aiCalls')} | ${sum('aiCallsBranchCache')} | ${sum('aiCallsSharedCache')} | ${sum('estInputTokens')} | ${$(sum('estCostHaiku'))} | ${$(sum('estCostHaikuBranchCache'))} |`);
console.log(`\nMedian per run: AI calls ${med('aiCalls')}, est input tokens ${Math.round(med('estInputTokens'))}, est cost Haiku ${$(med('estCostHaiku'))}, Sonnet ${$(med('estCostSonnet'))}`);
console.log(`Runs with at least one flaky test: ${rows.filter((r) => r.flaky).length}/${rows.length}; flaky tests with a group before: 0, after: ${sum('flaky')} (in ${sum('newFlakyGroups')} flaky-only groups or joined to failure groups)`);

const usageFile = process.argv[3] ?? 'usage.jsonl';
const used = fs.existsSync(usageFile)
  ? fs.readFileSync(usageFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((u) => u.usage)
  : [];
if (used.length) {
  const runOf = (u) => path.basename(path.dirname(path.dirname(u.run.split(String.fromCharCode(92)).join('/'))));
  const n = used.length, tot = (f) => used.reduce((s, u) => s + f(u), 0);
  const inT = tot((u) => u.usage.input_tokens), outT = tot((u) => u.usage.output_tokens);
  const think = tot((u) => u.usage.output_tokens_details?.thinking_tokens ?? 0);
  const cut = used.filter((u) => u.usage.output_tokens >= (u.maxTokens ?? 700)).length;
  const matched = used.filter((u) => estByGroup.has(`${runOf(u)}/${u.cluster}`));
  const estIn = matched.reduce((s, u) => s + estByGroup.get(`${runOf(u)}/${u.cluster}`), 0);
  const realIn = matched.reduce((s, u) => s + u.usage.input_tokens, 0);
  const real$ = (inT * PRICE.haiku.in + outT * PRICE.haiku.out) / 1e6;
  const est$ = (estIn * PRICE.haiku.in + matched.length * OUT_TOKENS * PRICE.haiku.out) / 1e6;
  const factor = matched.length === n && est$ ? real$ / est$ : NaN;
  const runs = [...new Set(used.map(runOf))].sort();
  console.log(`\n## Measured with the API (${n} calls, ${runs.length} runs: ${runs.join(', ')}; model ${[...new Set(used.map((u) => u.model))].join(', ')})\n`);
  console.log('| | Estimate (same groups) | Measured | Measured ÷ estimate |');
  console.log('|---|---|---|---|');
  console.log(`| Input tokens per call | ${Math.round(estIn / (matched.length || 1))} | ${Math.round(inT / n)} | ${(realIn / estIn).toFixed(2)}× |`);
  console.log(`| Output tokens per call | ${OUT_TOKENS} (assumed) | ${Math.round(outT / n)} (of which thinking ${Math.round(think / n)}) | ${(outT / n / OUT_TOKENS).toFixed(2)}× |`);
  console.log(`| Cost per call, Haiku 5.5 | ${$(est$ / (matched.length || 1))} | ${$(real$ / n)} | ${factor.toFixed(2)}× |`);
  console.log(`| Cost of these ${n} calls | ${$(est$)} | ${$(real$)} | |`);
  const wouldCut700 = used.filter((u) => (u.maxTokens ?? 700) > 700 && u.usage.output_tokens >= 700).length;
  console.log(`\nReplies that hit max_tokens: ${cut} of ${n}. Replies sent with a higher limit that used 700 or more tokens (would have been cut at Spectra's old 700): ${wouldCut700}.`);
  const callCost = (u) => (u.usage.input_tokens * PRICE.haiku.in + u.usage.output_tokens * PRICE.haiku.out) / 1e6;
  const perRun = rows.map((r) => ({ r, us: used.filter((u) => runOf(u) === r.run) }));
  if (perRun.every(({ r, us }) => us.length === r.aiCalls)) {
    const costs = perRun.map(({ us }) => us.reduce((s, u) => s + callCost(u), 0)).sort((a, b) => a - b);
    const m = costs.length, median = m % 2 ? costs[(m - 1) / 2] : (costs[m / 2 - 1] + costs[m / 2]) / 2;
    console.log(`Every run measured (${m} runs, no cache): median ${$(median)} per run, max ${$(costs[m - 1])}, total ${$(costs.reduce((s, c) => s + c, 0))} (estimate: median ${$(med('estCostHaiku'))}, total ${$(sum('estCostHaiku'))}).`);
  } else if (Number.isFinite(factor)) {
    console.log(`Median run, Haiku 5.5, scaled by the measured factor: ${$(med('estCostHaiku') * factor)} (estimate ${$(med('estCostHaiku'))}). All ${rows.length} runs: ${$(sum('estCostHaiku') * factor)}. Scaling assumes these ${n} calls (from ${runs.length} of ${rows.length} runs) are typical.`);
  }

  // Cost of each prompt version, from the usage logs of the experiments (hint.mjs --usage). Each version is
  // compared with the no-context calls above on the same groups (run + cluster), so different run sets compare fairly.
  const VERSIONS = [
    ['Run context, prototype (finding 8)', ['usage-ctx.jsonl']],
    ['Run context as shipped (PR #37)', ['usage-ctx-merged.jsonl', 'usage-chg-base.jsonl']],
    ['Run + change context, wording 1 (finding 9)', ['usage-chg.jsonl']],
    ['Run + change context, wording 2 (rejected)', ['usage-chg2.jsonl']],
    ['Run + change context, wording 3 (final)', ['usage-chg3.jsonl', 'usage-chg3-heldout.jsonl']],
  ];
  const readUsage = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((u) => u.usage);
  const key = (u) => `${runOf(u)}/${u.cluster}`;
  const base = new Map(used.map((u) => [key(u), u]));
  const vrows = VERSIONS.map(([label, files]) => [label, files.filter((f) => fs.existsSync(f)).flatMap(readUsage)]).filter(([, us]) => us.length);
  if (vrows.length) {
    console.log('\n## Measured cost by prompt version\n');
    console.log('Calls are repeated samples of the same groups. "vs no context" divides each version\'s cost by the no-context cost of the same groups (from the table above).\n');
    console.log('| Prompt | Calls | Runs | Input tokens per call | Output tokens per call | Cost per call | vs no context, same groups | Hit max_tokens |');
    console.log('|---|---|---|---|---|---|---|---|');
    console.log(`| No context (original prompt) | ${n} | ${runs.length} | ${Math.round(inT / n)} | ${Math.round(outT / n)} | ${$(real$ / n)} | 1.00× | ${cut} |`);
    for (const [label, us] of vrows) {
      const m = us.length, i = us.reduce((s, u) => s + u.usage.input_tokens, 0), o = us.reduce((s, u) => s + u.usage.output_tokens, 0);
      const paired = us.filter((u) => base.has(key(u)));
      const ratio = paired.reduce((s, u) => s + callCost(u), 0) / paired.reduce((s, u) => s + callCost(base.get(key(u))), 0);
      const hit = us.filter((u) => u.usage.output_tokens >= (u.maxTokens ?? 700)).length;
      console.log(`| ${label} | ${m} | ${new Set(us.map(runOf)).size} | ${Math.round(i / m)} | ${Math.round(o / m)} | ${$((i * PRICE.haiku.in + o * PRICE.haiku.out) / 1e6 / m)} | ${paired.length ? ratio.toFixed(2) + '×' : 'n/a'} | ${hit} |`);
    }
  }
}
