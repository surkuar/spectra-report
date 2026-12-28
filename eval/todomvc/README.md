# Spectra Report on Playwright's TodoMVC example (December 2026)

This folder holds a complete, runnable copy of Playwright's own TodoMVC example suite, wired to Spectra Report. You can run it from this repository with no cloning. It was used on 28 December 2026 to test Spectra Report 0.3.2 (from npm) natively on Windows, with Chromium, Firefox and WebKit.

## What it runs against

| | |
|---|---|
| Project | [microsoft/playwright](https://github.com/microsoft/playwright), folder `examples/todomvc` |
| Commit | `854ed01` (27 December 2026) |
| License | Apache-2.0. The copied files are under [`LICENSE-playwright.txt`](LICENSE-playwright.txt) and [`NOTICE-playwright.txt`](NOTICE-playwright.txt). |
| Application under test | The public demo at <https://demo.playwright.dev/todomvc>. The tests call the live site, so you need internet access, and a site change can change the results. |
| What is copied | `tests/` and `playwright.config.ts`, unchanged. Everything else in this folder was added for Spectra. |
| Suite size | 24 tests in 24 files, one per file. Chromium only by default; 72 test runs with all three browsers. |
| Suite settings | `timeout` 15 s, `expect` timeout 5 s, `video: 'on'` for every test, `trace: 'on-first-retry'`. |

## Test cases

All 24 tests, as listed by `npx playwright test --list`. Each test opens the demo app through the shared fixture in `tests/fixtures.ts`, then adds, completes, edits, deletes or filters to-do items and checks what the page shows.

| # | File | Group | Test | Line |
|---|---|---|---|---|
| 1 | `tests/adding-todos/should-add-multiple-todos.spec.ts` | Adding Todos | should add multiple todos | 6 |
| 2 | `tests/adding-todos/should-add-single-todo.spec.ts` | Adding Todos | should add single todo | 6 |
| 3 | `tests/adding-todos/should-not-add-empty-todo.spec.ts` | Adding Todos | should not add empty todo | 7 |
| 4 | `tests/adding-todos/should-trim-whitespace-from-new-todo.spec.ts` | Adding Todos | should trim whitespace from new todo | 7 |
| 5 | `tests/completing-todos/should-complete-multiple-todos.spec.ts` | Completing Todos | should complete multiple todos | 7 |
| 6 | `tests/completing-todos/should-complete-single-todo.spec.ts` | Completing Todos | should-complete-single-todo | 7 |
| 7 | `tests/completing-todos/should-toggle-all-todos-complete.spec.ts` | Completing Todos | should-toggle-all-todos-complete | 7 |
| 8 | `tests/completing-todos/should-toggle-all-todos-incomplete.spec.ts` | Completing Todos | should toggle all todos incomplete | 7 |
| 9 | `tests/completing-todos/should-uncomplete-completed-todo.spec.ts` | Completing Todos | should-uncomplete-completed-todo | 7 |
| 10 | `tests/deleting-todos/should-clear-all-completed-todos.spec.ts` | Deleting Todos | should-clear-all-completed-todos | 7 |
| 11 | `tests/deleting-todos/should-delete-single-todo.spec.ts` | Deleting Todos | should-delete-single-todo | 7 |
| 12 | `tests/deleting-todos/should-delete-specific-todo-from-multiple.spec.ts` | Deleting Todos | should-delete-specific-todo-from-multiple | 7 |
| 13 | `tests/editing-todos/should-cancel-edit-on-escape.spec.ts` | Editing Todos | should-cancel-edit-on-escape | 7 |
| 14 | `tests/editing-todos/should-delete-todo-when-edited-to-empty.spec.ts` | Editing Todos | should delete todo when edited to empty | 7 |
| 15 | `tests/editing-todos/should-edit-todo-by-double-clicking.spec.ts` | Editing Todos | should edit todo by double-clicking | 7 |
| 16 | `tests/editing-todos/should-save-edit-on-blur.spec.ts` | Editing Todos | should-save-edit-on-blur | 7 |
| 17 | `tests/editing-todos/should-trim-whitespace-when-editing.spec.ts` | Editing Todos | should trim whitespace when editing | 6 |
| 18 | `tests/filtering-todos/should-filter-active-todos.spec.ts` | Filtering Todos | should-filter-active-todos | 7 |
| 19 | `tests/seed.spec.ts` |  | seed | 3 |
| 20 | `tests/todo-creation/add-multiple-todos.spec.ts` | Todo Creation | Add multiple todos | 6 |
| 21 | `tests/todo-creation/add-single-todo.spec.ts` | Todo Creation | Add a single todo | 6 |
| 22 | `tests/todo-creation/add-todo-special-chars.spec.ts` | Todo Creation | Add todo with special characters | 6 |
| 23 | `tests/todo-creation/prevent-empty-todo.spec.ts` | Todo Creation | Prevent adding empty todo | 7 |
| 24 | `tests/todo-creation/prevent-whitespace-todo.spec.ts` | Todo Creation | Prevent adding whitespace-only todo | 7 |

Notes on the suite:
- `seed.spec.ts` only opens the app. It is the seed for Playwright's test-generation agents.
- `adding-todos/` and `todo-creation/` overlap: both add items and reject empty input. Both are kept, because they are upstream's files.
- A first run on Windows had one genuinely flaky test (`should add multiple todos`), which timed out once and passed on retry. That is the only flaky test seen in the four runs below.

## Folder contents

| Path | What it is |
|---|---|
| `tests/`, `playwright.config.ts` | Upstream files, unchanged |
| `spectra.config.ts` | Wraps the upstream config. Adds the Spectra reporter and a JUnit reporter, sets `retries: 1` and `workers: 2`, and writes everything to `$SPECTRA_RESULTS_DIR`. `SPECTRA_BROWSERS=chromium,firefox,webkit` adds the other browsers. |
| `package.json`, `package-lock.json` | Pinned: `@playwright/test` 1.66.1, `spectra-report` 0.3.2 |
| `regressions/` | Two patches that break tests on purpose, so Spectra has failures to group |
| `LICENSE-playwright.txt`, `NOTICE-playwright.txt` | Upstream license files |

## Set up and run it locally

You need Node 20 or later (it ran on Node 26.13.0) and internet access. From the root of this repository:

```bash
cd eval/todomvc
npm install
npx playwright install chromium          # add firefox webkit for all three browsers
npm run test:list                        # lists the 24 tests
```

Run one round and build the report (bash; on PowerShell, set the variable with `$env:SPECTRA_RESULTS_DIR = "$PWD/../../.todomvc-runs/run1/spectra-results"`):

```bash
export SPECTRA_RESULTS_DIR="$PWD/../../.todomvc-runs/run1/spectra-results"
CI=1 npm test                            # CI=1 keeps the upstream config in CI mode
npx spectra generate -r "$SPECTRA_RESULTS_DIR" -o "$PWD/../../.todomvc-runs/run1/spectra-report" --name "TodoMVC run 1"
```

Open `.todomvc-runs/run1/spectra-report/index.html` in a browser. Put the output outside `eval/todomvc` as shown, because the reporter deletes and rebuilds its output folder.

For the next run, add the previous run's history so Spectra can mark new failures and flaky tests:

```bash
npx spectra generate -r "$SPECTRA_RESULTS_DIR" -o <new-report-dir> --history <previous-report-dir>/history.json
```

To add the failures, apply a patch (undo it with `git apply -R`, same arguments), then run again. `--directory` is needed because `git apply` reads patch paths from the repository root; it works from this folder or from the root:

```bash
git apply --directory=eval/todomvc regressions/input-label-renamed.patch      # run 2: nine tests fail on one cause
git apply --directory=eval/todomvc regressions/two-assertions-changed.patch   # run 3: two more, unrelated failures
```

To try the AI step without an API key, start the mock server from the repository root (`node scripts/mock-ai.mjs 8787 requests.jsonl`) and generate with `SPECTRA_AI_PROVIDER=anthropic SPECTRA_AI_API_KEY=mock SPECTRA_AI_BASE_URL=http://127.0.0.1:8787`. The hints then read "Mock AI summary".

## The four runs

Spectra Report 0.3.2 from npm, Playwright 1.66.1, Windows 11, Node 26.13.0.

| Run | Change | Browsers | Total | Passed | Failed | Flaky | Failure groups | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | none | Chromium | 24 | 23 | 0 | 1 | 0 (1 flaky group) | Real flaky test: `should add multiple todos` |
| 2 | `input-label-renamed.patch` | Chromium | 24 | 15 | 9 | 0 | 3 | One cause, three groups (see issue below) |
| 3 | run 2 + `two-assertions-changed.patch` | Chromium | 24 | 13 | 11 | 0 | 5 | The 2 new failures marked new, the 9 old ones still failing. 5 groups with the mock AI. |
| 4 | none | Chromium, Firefox, WebKit | 72 | 72 | 0 | 0 | 0 | 3 tests listed as "unstable" (see issues below) |

What the patches do:
- `input-label-renamed.patch` changes the accessible name of the new-todo input from "What needs to be done?" to "What needs doing?" in the 9 tests of `adding-todos/` and `todo-creation/`. It simulates a product change that renames one field.
- `two-assertions-changed.patch` changes one expected value in `should-delete-single-todo` ("1 item left" to "2 items left") and one in `should-edit-todo-by-double-clicking` ("Buy milk" to "Buy bread"). The two failures are unrelated, so they should stay in two groups.

Checked and working: the Playwright reporter on Windows (backslash paths are stored with forward slashes), video, trace and error-context attachments, failure grouping, new versus still-failing detection from history, recovery in the history strip, the flaky list, the PR-comment markdown, the pass-rate trend, the AI step with a mock server, the JUnit importer, and the report viewer on the Overview, Failure groups and Flaky pages with no console errors in Chrome. Report size grew from 5.8 MB to 13 MB over the four runs.

## Issues found

| Issue | Seen in |
|---|---|
| [#58](https://github.com/surkuar/spectra-report/issues/58) JUnit import: the same test gets a different id on Windows and Linux | Run 3, JUnit import of the Windows run |
| [#59](https://github.com/surkuar/spectra-report/issues/59) Failures on one locator split into several groups by action | Run 2: 9 tests, one cause, 3 groups |
| [#60](https://github.com/surkuar/spectra-report/issues/60) Flaky list shows a regression that was fixed in the next run as unstable | Run 4: "3 unstable tests" with 72 passed |
| [#61](https://github.com/surkuar/spectra-report/issues/61) Flake rate says 100% after a single run | Run 1 |
| [#62](https://github.com/surkuar/spectra-report/issues/62) Option to publish attachments only for failed and flaky tests | Runs 1 to 4: 12 of 13 MB were videos of passing tests |

The full list for all projects is in [`../README.md`](../README.md#issues-found-by-these-runs).
