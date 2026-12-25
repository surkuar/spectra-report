#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { generate } from './generate.js';
import { failureGroups } from './cluster.js';
import { passRate, VERSION } from './util.js';
const HELP = `spectra ${VERSION}: AI-assisted test reports

Usage:
  spectra generate [options]     Build a static report from test results
  spectra summary <reportDir>    Print the markdown summary of a built report

generate options:
  -r, --results <dir>      Folder written by the Playwright reporter (repeatable; default: spectra-results)
  -j, --junit <file>       JUnit XML file to import (repeatable)
  -o, --out <dir>          Output folder (default: spectra-report)
      --history <file>     history.json from the previous run
      --history-out <file> Where to write updated history (default: <out>/history.json)
      --report-url <url>   Public URL of this report, used in summary links
      --name <text>        Run name shown in the report
      --no-ai              Disable AI analysis even if an API key is set
      --no-redact          Keep secrets in the report as they are (default: masked; also SPECTRA_REDACT=off)

AI (optional) is enabled when ANTHROPIC_API_KEY or OPENAI_API_KEY is set, or for Anthropic without a key:
  ANTHROPIC_AUTH_TOKEN, Workload Identity Federation (ANTHROPIC_FEDERATION_RULE_ID + ANTHROPIC_ORGANIZATION_ID
  + ANTHROPIC_IDENTITY_TOKEN_FILE), or SPECTRA_AI_PROVIDER=anthropic with an \`ant auth login\` profile.
  SPECTRA_AI_PROVIDER=anthropic|openai  SPECTRA_AI_MODEL=<model>  SPECTRA_AI_BASE_URL=<url>
  SPECTRA_AI_MAX_CLUSTERS=10  SPECTRA_AI_MAX_CHARS=6000  SPECTRA_AI_TIMEOUT_MS=30000
  SPECTRA_AI_RUN_CONTEXT=off  (leave the run's other groups out of each prompt)
  SPECTRA_AI_REFRESH=true  (ignore cached AI answers for this run)
`;
const ALIAS = { r: 'results', j: 'junit', o: 'out', h: 'help', v: 'version' };
const GLOBAL_BOOLS = new Set(['help', 'version']);
const CMD_FLAGS = {
    generate: {
        values: new Set(['results', 'junit', 'out', 'history', 'history-out', 'report-url', 'name']),
        bools: new Set(['no-ai', 'no-redact', 'help', 'version']),
    },
    summary: {
        values: new Set(),
        bools: new Set(['help', 'version']),
    },
};
function editDistance(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
    for (let j = 1; j <= b.length; j++) {
        let prev = dp[0];
        dp[0] = j;
        for (let i = 1; i <= a.length; i++) {
            const cur = dp[i];
            dp[i] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[i], dp[i - 1]);
            prev = cur;
        }
    }
    return dp[a.length];
}
function closestFlag(key, candidates) {
    // Allow about one edit per three letters, so a short typo is not matched to an unrelated flag.
    const limit = Math.max(1, Math.floor(key.length / 3));
    let best;
    let bestDist = limit + 1;
    for (const c of candidates) {
        const d = editDistance(key, c);
        if (d < bestDist) {
            bestDist = d;
            best = c;
        }
    }
    return best;
}
class CliUsageError extends Error {
}
function parseArgs(argv) {
    const out = {
        positional: [],
        flags: {},
        bools: new Set(),
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('-')) {
            const rawName = a.split('=', 2)[0];
            const eqIdx = a.indexOf('=');
            const rawKey = rawName.replace(/^--?/, '');
            let val = eqIdx >= 0 ? a.slice(eqIdx + 1) : undefined;
            const key = ALIAS[rawKey] ?? rawKey;
            if (!out.cmd) {
                // Which flags exist depends on the command, and a value flag would swallow the command
                // name, so before the command only --help and --version are allowed.
                if (!GLOBAL_BOOLS.has(key))
                    throw new CliUsageError(`Option ${rawName} must come after the command`);
                if (val !== undefined)
                    throw new CliUsageError(`Option --${key} does not take a value`);
                out.bools.add(key);
                continue;
            }
            // Own properties only: a command named "constructor" must not find Object.prototype members.
            const spec = Object.hasOwn(CMD_FLAGS, out.cmd) ? CMD_FLAGS[out.cmd] : undefined;
            if (!spec) {
                // Unknown command: main() reports it. Still honour --help and --version.
                if (GLOBAL_BOOLS.has(key))
                    out.bools.add(key);
                continue;
            }
            if (spec.bools.has(key)) {
                if (val !== undefined)
                    throw new CliUsageError(`Option --${key} does not take a value`);
                out.bools.add(key);
                continue;
            }
            if (!spec.values.has(key)) {
                const suggestion = closestFlag(key, [...spec.values, ...spec.bools]);
                const hint = suggestion ? ` (did you mean --${suggestion}?)` : '';
                throw new CliUsageError(`Unknown option ${rawName}${hint}`);
            }
            if (val === undefined) {
                // `--out --no-ai` is a missing value, not a folder named "--no-ai". Use --out=-x for a value starting with "-".
                const next = argv[i + 1];
                if (next === undefined || (next.startsWith('-') && next !== '-'))
                    throw new CliUsageError(`Missing value for --${key}`);
                val = argv[++i];
            }
            (out.flags[key] ??= []).push(val);
        }
        else if (!out.cmd)
            out.cmd = a;
        else
            out.positional.push(a);
    }
    return out;
}
function setGithubOutputs(values) {
    const file = process.env.GITHUB_OUTPUT;
    if (!file)
        return;
    fs.appendFileSync(file, Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
}
async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.bools.has('version')) {
        console.log(VERSION);
        return 0;
    }
    if (!args.cmd || args.bools.has('help')) {
        console.log(HELP);
        return args.cmd ? 0 : 1;
    }
    if (args.cmd === 'generate') {
        const resultsDirs = args.flags.results ?? (args.flags.junit ? [] : ['spectra-results']);
        const outDir = args.flags.out?.[0] ?? 'spectra-report';
        const { report } = await generate({
            resultsDirs,
            junitFiles: args.flags.junit,
            outDir,
            historyFile: args.flags.history?.[0],
            historyOut: args.flags['history-out']?.[0],
            reportUrl: args.flags['report-url']?.[0],
            runName: args.flags.name?.[0],
            ai: args.bools.has('no-ai') ? false : undefined,
            redact: args.bools.has('no-redact') ? false : undefined,
        });
        const s = report.stats;
        // `failure-groups` keeps counting only groups with a failed test: workflows may gate on it.
        const groups = failureGroups(report.clusters).length;
        const flakyOnly = report.clusters.length - groups;
        console.error(`spectra: ${s.total} tests, ${s.passed} passed, ${s.failed} failed, ${s.flaky} flaky, ${s.skipped} skipped, ` +
            `${groups} failure group(s)${flakyOnly ? `, ${flakyOnly} flaky group(s)` : ''} -> ${path.resolve(outDir, 'index.html')}`);
        setGithubOutputs({
            total: s.total,
            passed: s.passed,
            failed: s.failed,
            flaky: s.flaky,
            skipped: s.skipped,
            'pass-rate': (passRate(s) * 100).toFixed(1),
            'failure-groups': groups,
        });
        return 0;
    }
    if (args.cmd === 'summary') {
        const dir = args.positional[0] ?? 'spectra-report';
        process.stdout.write(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'));
        return 0;
    }
    console.error(`Unknown command: ${args.cmd}\n\n${HELP}`);
    return 1;
}
main().then((code) => process.exit(code), (err) => {
    if (err instanceof CliUsageError) {
        console.error(`spectra: ${err.message}\n\n${HELP}`);
    }
    else {
        console.error(`spectra: ${err?.message ?? err}`);
    }
    process.exit(1);
});
