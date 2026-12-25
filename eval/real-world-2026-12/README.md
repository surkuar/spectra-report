# Spectra Report on two open-source Playwright suites (December 2026)

On December 25, 2026, Spectra Report 0.3.2, installed from npm, was run against the real Playwright suites of two open-source projects. Each suite ran once unchanged, then with small product bugs added on purpose, then unchanged again. The goal was to check every Spectra feature on test suites that Spectra's author did not write.

Result: the reporter, report builder, history, new-failure detection, AI step and viewer worked on both suites. The test found two grouping bugs and one display problem. They are listed under [Issues found](#issues-found).

## Projects tested

| Project | What it is | Commit | Suite run | Playwright | Node |
| --- | --- | --- | --- | --- | --- |
| [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) | Terminal emulator for the web | `196f7bc` | Core integration tests (`test/playwright`), Chromium project | 1.65.0 | 22.24.0 |
| [withastro/starlight](https://github.com/withastro/starlight) | Documentation theme for Astro | `4958a7d` | `packages/starlight/__e2e__` | 1.61.1 | 26.15.0 |

Both ran in Google Chrome for Testing 159.0.8154.112 on Linux with 2 workers and `retries: 1`.

## Results

Runs are listed in order. Each Spectra report after the first was built with the previous run's `history.json`.

### xterm.js

| Run | Product change | Total | Passed | Failed | Flaky | Skipped | Duration | Failure groups | AI calls |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | none | 486 | 427 | 0 | 0 | 59 | 19 s | 0 | 0 |
| 2 | tab stop width 8 → 4 | 486 | 424 | 3 | 0 | 59 | 31 s | 1 | 1 |
| 3 | run 2 + delete-characters bug | 486 | 423 | 4 | 0 | 59 | 38 s | 1 (should be 2) | 0 (1 cached) |
| 4 | none (both bugs removed) | 486 | 427 | 0 | 0 | 59 | 20 s | 0 | 0 |

The 59 skipped tests are skipped by xterm.js itself in Chromium.

Failed tests in runs 2 and 3:

| Test | Run 2 | Run 3 |
| --- | --- | --- |
| CSI Ps I - CHT: Cursor Forward Tabulation | failed (new) | failed |
| CSI Ps Z - CBT: Cursor Backward Tabulation | failed (new) | failed |
| CSI Ps g - TBC: Tab Clear | failed (new) | failed |
| CSI Ps P - DCH: Delete Ps Character(s) | passed | failed (new) |

### Starlight

| Run | Product change | Total | Passed | Failed | Flaky | Skipped | Duration | Failure groups | AI calls |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | none | 67 | 67 | 0 | 0 | 0 | 30 s | 0 | 0 |
| 2 | table of contents sets `aria-current="page"` instead of `"true"` | 67 | 39 | 28 | 0 | 0 | 590 s | 2 | 2 |
| 3 | none (bug removed) | 67 | 67 | 0 | 0 | 0 | 30 s | 0 | 0 |

Run 2 took longer because each failing test waited for its locator timeout, twice (first attempt and retry).

Failure groups in run 2:

| Group | Failed tests | New |
| --- | --- | --- |
| `toHaveText` on `locator('mobile-starlight-toc [aria-current="true"]')` | 18 (ToC highlighting, tablet and mobile viewports) | 18 |
| `toHaveText` on `locator('starlight-toc [aria-current="true"]')` | 10 (ToC highlighting, desktop viewport) | 10 |

Both groups come from the same product change but check different elements, so two groups is acceptable.

### Spectra features checked

| Feature | Result |
| --- | --- |
| Playwright reporter writes `run.json` and attachments | Works on both suites |
| Failure grouping | Works for locator errors (Starlight). Wrong for generic assertion errors (xterm.js run 3) and for long locators: see issues |
| New-failure detection from history | Works: run 2 marked every failure new; xterm.js run 3 marked only DCH new |
| Recovery shown in history | Works: in the last run, formerly failing tests show `passed, failed → passed` |
| Pass-rate trend | Works: 3 to 4 runs shown |
| AI step (mock server) | One call per new group; cache used on the next run |
| PR comment and job summary markdown | Correct counts, new and still-failing sections, group details. Samples in [`sample-output/`](sample-output/) |
| Report viewer | Opened in Chrome with no console errors |
| Flaky detection | Not exercised: no test was flaky in 7 runs |

## Issues found

| Issue | Labels | Found in |
| --- | --- | --- |
| [#52](https://github.com/surkuar/spectra-report/issues/52) Long locators are masked as `<STR>`, so unrelated failures share one group | bug, good first issue | Starlight run 2 |
| [#54](https://github.com/surkuar/spectra-report/issues/54) Generic assertion errors put unrelated failures in one group and reuse a stale AI hint | bug, help wanted | xterm.js run 3 |
| [#55](https://github.com/surkuar/spectra-report/issues/55) Test file paths outside Playwright's rootDir show as `../../` in the report | enhancement, good first issue | xterm.js, all runs |

Checked and not a Spectra issue: the AI request reached the mock server with the API key as a Bearer token and no `x-api-key` header. A direct test of `@anthropic-ai/sdk` 1.25.0 with a plain `apiKey` sends the same headers, so this comes from the SDK.

## How to run it yourself

You need Node 22 (xterm.js), Node 26 (Starlight), Git, pnpm 12, and Chrome at `/usr/bin/google-chrome`. Adjust the path for your system. Set these once:

```bash
mkdir -p ~/spectra-eval && cd ~/spectra-eval
npm init -y && npm i spectra-report@0.3.2
export SPECTRA_REPORTER=$PWD/node_modules/spectra-report/dist/src/playwright.js
export SPECTRA=$PWD/node_modules/spectra-report/dist/src/cli.js
```

The wrapper configs in [`configs/`](configs/) import each project's own config, keep its tests unchanged, add the Spectra reporter and set `retries: 1`.

### xterm.js

```bash
cd ~/spectra-eval
git clone https://github.com/xtermjs/xterm.js && cd xterm.js && git checkout 196f7bc
npm ci
npm run setup && npm run esbuild && npm run esbuild-demo-client
cp <spectra-report>/eval/real-world-2026-12/configs/xterm-spectra.config.cjs ../

SPECTRA_RESULTS_DIR=$PWD/../runs/xterm/run1/spectra-results \
  CI=1 npx playwright test -c ../xterm-spectra.config.cjs --workers=2
cd ../runs/xterm/run1 && node $SPECTRA generate -r spectra-results -o spectra-report --name "xterm.js core (Chromium)"
```

For the next run, use a new `runN` folder and add `--history ../run<N-1>/spectra-report/history.json`. To add the regressions (see [`regressions/`](regressions/)), edit the files and rebuild with `npm run esbuild && npm run esbuild-demo-client`:

```bash
sed -i 's/  tabStopWidth: 8,/  tabStopWidth: 4,/' src/common/services/OptionsService.ts
sed -i '1449s/params.params\[0\] || 1,/(params.params[0] || 1) + 1,/' src/common/InputHandler.ts
```

Firefox and WebKit were not run, because their browser downloads were not available in the test environment.

### Starlight

```bash
cd ~/spectra-eval
git clone https://github.com/withastro/starlight && cd starlight && git checkout 4958a7d
CI=1 pnpm install --frozen-lockfile
cp <spectra-report>/eval/real-world-2026-12/configs/starlight-spectra.playwright.config.ts packages/starlight/
cd packages/starlight

SPECTRA_RESULTS_DIR=$HOME/spectra-eval/runs/starlight/run1/spectra-results \
  CI=1 pnpm exec playwright test -c starlight-spectra.playwright.config.ts --workers=2
cd ~/spectra-eval/runs/starlight/run1 && node $SPECTRA generate -r spectra-results -o spectra-report --name "Starlight e2e (Chrome)"
```

With `CI=1`, Starlight's config uses the installed Chrome. The regression:

```bash
sed -i "19s/link.setAttribute('aria-current', 'true');/link.setAttribute('aria-current', 'page');/" \
  src/components-internals/TableOfContents/starlight-toc.ts
```

Starlight's `package.json` asks pnpm to download Node 26.15.0 from nodejs.org. That host was blocked in the test environment, so Node 26.15.0 came from the npm package `node-linux-x64@26.15.0`, and `devEngines.runtime.onFail` was set to `warn` locally. With normal internet access, `pnpm install` works unchanged.

### AI step without a key

The AI calls used the mock server in this repo, so the hints in the sample output read "Mock AI summary":

```bash
node <spectra-report>/scripts/mock-ai.mjs 8787 mock-ai-requests.jsonl &
SPECTRA_AI_PROVIDER=anthropic SPECTRA_AI_API_KEY=mock SPECTRA_AI_BASE_URL=http://127.0.0.1:8787 \
  node $SPECTRA generate -r spectra-results -o spectra-report --history ../run1/spectra-report/history.json
```

Use a real `ANTHROPIC_API_KEY` and no base URL to get real hints.

## Limits

- Chromium only.
- The failures were added on purpose: one-line product changes chosen to break a known set of tests. They show how Spectra handles failures but say nothing about how often real bugs look like them.
- AI hint quality was not measured; the mock returns a fixed answer. For measured hint accuracy on a real project, see [`../element-web/`](../element-web/).
- One person ran and checked this; no second reviewer.
