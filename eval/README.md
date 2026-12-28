# Real-suite evaluations of Spectra Report

Spectra Report has been run against four open-source Playwright projects. This page says what each project is, which tests were run, how Spectra was run on it, and how to set it up on your machine. Only the TodoMVC suite is copied into this repository; for the others you clone the project at the pinned commit.

## Projects at a glance

| Project | Suite and size | Run on | Spectra | What was done | Folder |
|---|---|---|---|---|---|
| [element-hq/element-web](https://github.com/element-hq/element-web) (Matrix web client) | 700 to 4,400 Playwright tests per run, sharded; Playwright 1.65.2 | 24 failed CI runs from 2 to 7 December 2026 (23,253 test results) | 0.2.0, then `main` | Replayed the project's CI blob reports through Spectra. The suite itself was not run. Measured grouping, flaky grouping, AI cost (101 real Claude Haiku 5.5 calls, $0.039) and hint accuracy. | [`element-web/`](element-web/README.md) |
| [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) (terminal emulator) at `196f7bc` | `test/playwright` core integration tests, Chromium: 486 tests, 59 skipped by the project | Linux, 25 December 2026, 4 runs | 0.3.2 | Ran the real suite unchanged, then with two product bugs added on purpose, then unchanged again | [`real-world-2026-12/`](real-world-2026-12/README.md) |
| [withastro/starlight](https://github.com/withastro/starlight) (documentation theme) at `4958a7d` | `packages/starlight/__e2e__`, Chrome: 67 tests | Linux, 25 December 2026, 3 runs | 0.3.2 | Same approach, with one product bug added on purpose | [`real-world-2026-12/`](real-world-2026-12/README.md) |
| [microsoft/playwright](https://github.com/microsoft/playwright) `examples/todomvc` at `854ed01` | 24 tests against <https://demo.playwright.dev/todomvc>; 72 test runs on Chromium, Firefox and WebKit | Windows 11, Node 26.13.0, 28 December 2026, 4 runs | 0.3.2 | Ran the real suite natively on Windows, with two regressions added on purpose. Also compared the JUnit importer with the Playwright reporter. | [`todomvc/`](todomvc/README.md) |

## Which test cases are in this repository

| Project | Test cases in this repo? | Why | Where to get them |
|---|---|---|---|
| TodoMVC | Yes: all 24 tests, the upstream config and a Spectra wrapper config, under `todomvc/` | Small, Apache-2.0, and the app is a public demo site, so it runs with no setup | Nothing to clone |
| xterm.js | No: wrapper config and regression patches only, under `real-world-2026-12/` | The project needs a build and a pinned toolchain, and the suite is large | Clone at `196f7bc`; steps in [`real-world-2026-12/README.md`](real-world-2026-12/README.md#how-to-run-it-yourself) |
| Starlight | No: wrapper config and regression patch only, under `real-world-2026-12/` | Needs a pnpm workspace install | Clone at `4958a7d`; same README |
| Element Web | No: only run lists, metrics and scores, under `element-web/` | The suite needs Docker and a Synapse server, and the project is AGPL-licensed. Only its public CI artifacts were used, never its code. | The replay scripts in `element-web/scripts/` download the CI artifacts with `gh`. CI artifacts expire after about 10 days, so only recent runs can be replayed. |

## Quick start: the fastest way to see Spectra on a real suite

Needs Node 20 or later and internet access.

```bash
cd eval/todomvc
npm install
npx playwright install chromium
export SPECTRA_RESULTS_DIR="$PWD/../../.todomvc-runs/run1/spectra-results"
CI=1 npm test
npx spectra generate -r "$SPECTRA_RESULTS_DIR" -o "$PWD/../../.todomvc-runs/run1/spectra-report" --name "TodoMVC run 1"
```

Then open `.todomvc-runs/run1/spectra-report/index.html`. The full steps, including history between runs, the regression patches and the mock AI server, are in [`todomvc/README.md`](todomvc/README.md#set-up-and-run-it-locally).

## What the runs covered

| Spectra feature | element-web | xterm.js | Starlight | TodoMVC |
|---|---|---|---|---|
| Playwright reporter | via blob reports | yes | yes | yes (Windows) |
| Failure grouping | yes | yes | yes | yes |
| New versus still-failing, from history | replayed runs | yes | yes | yes |
| Flaky detection | yes (56 flaky tests) | not exercised | not exercised | yes (one real flaky test) |
| AI hints | real model, 101 calls, scored by hand | mock server | mock server | mock server |
| Several browsers | Chrome, Firefox, WebKit (scheduled run) | Chromium only | Chrome only | Chromium, Firefox, WebKit |
| JUnit importer | no | no | no | yes, compared with the reporter |
| Report viewer in a browser | yes | yes | yes | yes, Windows |
| Windows | no | no | no | yes |

## Issues found by these runs

Each issue says which project and run it came from.

| Issue | Found in |
|---|---|
| [#52](https://github.com/surkuar/spectra-report/issues/52) Long locators are masked as `<STR>`, so unrelated failures share one group | Starlight |
| [#54](https://github.com/surkuar/spectra-report/issues/54) Generic assertion errors put unrelated failures in one group and reuse a stale AI hint | xterm.js |
| [#55](https://github.com/surkuar/spectra-report/issues/55) Test file paths outside Playwright's rootDir show as `../../` in the report | xterm.js |
| [#58](https://github.com/surkuar/spectra-report/issues/58) JUnit import: the same test gets a different id on Windows and Linux | TodoMVC, run 3 (JUnit import) |
| [#59](https://github.com/surkuar/spectra-report/issues/59) Failures on one locator split into several groups by action (expect, fill, click timeout) | TodoMVC, run 2 |
| [#60](https://github.com/surkuar/spectra-report/issues/60) Flaky list shows a regression that was fixed in the next run as unstable | TodoMVC, run 4 |
| [#61](https://github.com/surkuar/spectra-report/issues/61) Flake rate says 100% after a single run | TodoMVC, run 1 |
| [#62](https://github.com/surkuar/spectra-report/issues/62) Option to publish attachments only for failed and flaky tests | TodoMVC, runs 1 to 4 |
