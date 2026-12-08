# Spectra Report on a real suite: Element Web replay

Handoff for the next session. Last updated: 2026-12-07, after PRs #34 to #37 merged. Everything below was measured, except where it says **estimate**.

## Goal

The project still lacks real-suite evidence for four claims:
1. Triage time before and after Spectra.
2. AI cost per CI run.
3. How often the AI hint is right.
4. One real incident to use as a case study.

The approach is to replay real Playwright CI results from a large public project through Spectra.

## State at handoff

| Item | State |
| --- | --- |
| Merged PRs | [#34](https://github.com/surkuar/spectra-report/pull/34): flaky grouping and the `primaryError` timeout fix (findings 1, 2). [#35](https://github.com/surkuar/spectra-report/pull/35): official Anthropic SDK and keyless auth. [#36](https://github.com/surkuar/spectra-report/pull/36): AI `max_tokens` 700 → 1500 (finding 7). [#37](https://github.com/surkuar/spectra-report/pull/37): run context in the AI prompt, with each other group's most specific evidence line (finding 8). All on `main`. |
| Run context default | On. `SPECTRA_AI_RUN_CONTEXT=off` turns it off. The measured hint accuracy and cost figures below were collected **without** it, except in "Experiment: run context". |
| This folder | `eval/element-web/` is committed: scripts, metrics, scores and anonymized run list. Raw hints, prompts and replayed reports stay in the scratch folder. |
| Raw data | A local scratch folder on the machine that ran the replay, `el/runs/<run-id>/` (795 MB); not in this repo. Each run has `spectra-results/run.json` and a `spectra-report/` built with v0.2.0. `47811927082/spectra-report-v2/` was built with PR #34's branch. This is a scratchpad folder and can be wiped. If it is gone, use the rebuild steps below, but only for runs whose artifacts have not expired. |
| API key | Used from a local terminal only: 101 Claude Haiku 5.5 calls covering all 24 runs, $0.039 in total. AI cost and token figures are now **measured**. See "Security rules". |

## Method

- **Project:** [element-hq/element-web](https://github.com/element-hq/element-web), the Matrix web client. It runs Playwright 1.65.2 with about 700 to 4,400 tests per run, sharded across jobs. It is AGPL-licensed, but only its public CI artifacts are used, never its code.
- **Input:** failed runs of the `build-and-test.yaml` workflow. Each run uploads Playwright **blob reports** (`blob-report-Chrome-1..4`, `blob-report-modules`; Firefox and WebKit too on the scheduled run). The desktop-app blobs (`blob-report-linux-*`, `win-*`, `macos`) are skipped.
- **Replay:** `npx playwright merge-reports --config merge.config.mjs <blobs>` feeds the blobs through the `spectra-report/playwright` reporter, then `npx spectra generate` builds the report. The suite itself is never run, so neither Docker nor Synapse is needed.
- **"Before" vs "After":** "Before" is Spectra 0.2.0 (`main`). "After" is the PR #34 branch. `scripts/metrics.mjs` re-implements the 0.2.0 grouping (failed tests only, using `errors[0]`) and compares it with the new `clusterFailures`.
- **Sample:** 24 runs from 2026-12-02 to 2026-12-07: 13 `merge_group`, 10 `pull_request`, 1 `schedule`. That is every failed `build-and-test.yaml` run whose artifacts had not expired, plus the 3 runs tied to #29698. Older runs returned "download failed" because their artifacts had expired, so 30 runs was not reachable.

## Results

### Headline metrics

| Metric | Value | Basis |
| --- | --- | --- |
| Runs replayed | 24 (23,253 test results) | measured |
| Failed tests / flaky tests | 1,211 / 56 | measured |
| Runs with at least one flaky test | 21 of 24 | measured |
| Flaky tests with a group and AI hint, before → after | **0 → 56**: 56 flaky tests, of which 49 are now in 47 flaky-only groups and 7 joined existing failure groups (not 56 groups) | measured |
| Groups that were only a generic "Test timeout of Nms exceeded.", before → after | **6 → 2** (the remaining 2 timeouts had no more specific error) | measured |
| Failures per group, typical runs (21 runs, < 100 failures) | 52 failures in 36 groups (1.4 per group) | measured |
| Failures per group, mass-failure runs (3 runs, ≥ 100 failures) | 1,159 failures in 97 groups (12 per group). One run: 299 of 313 failures in one group (`MemoryCryptoStore is not a constructor`). | measured |
| AI calls per run (≤ 10, `SPECTRA_AI_MAX_CLUSTERS`) | median 4, max 10 | measured: groups that would be sent |
| Input tokens per run | median ~5,090, max ~25,000 | measured: API `usage`, 101 calls |
| Tokens per AI call | 1,378 input + 500 output on average; about half the output (250) is thinking | measured |
| AI cost per run, Claude Haiku 5.5 (Spectra's default) | median **$0.0015** (about a seventh of a cent), max $0.0055; **$0.039 for all 24 runs** | measured: API `usage` at $0.10 / $0.50 per 1M tokens (in/out), no cache |
| AI cost per run, Claude Sonnet 5.5 | median about $0.030 | **estimate**: Haiku's measured tokens at $2 / $10 per 1M tokens |
| Earlier estimate vs measured | the characters ÷ 4 and 250-output estimate was **1.84× low** (input 1.61×, output 2.0×); estimated median was $0.00084 | comparison in [`metrics.md`](metrics.md), "Measured with the API" |
| AI calls saved by the cache as built (one cache per branch) | **7 of 101 (7%)**; 0 of 43 on merge-queue runs | measured: replayed in run order per `head_branch` |
| AI calls saved if all runs shared one cache | 52 of 101 (51%) | measured, but an upper bound: Spectra does not work this way today |
| Flaky-test issue lifetime, before Spectra (baseline) | 86 bot-filed flaky Playwright issues in 2026: 63 closed, 23 open. Median **33 days** to close (25th to 75th percentile: 15 to 122 days). | measured from GitHub issues. This is time to close, not time to diagnose. |
| Triage time with Spectra | **not measured** | needs a person to time it; see next steps |
| AI hint accuracy (Claude Haiku 5.5) | Of 65 hints that could be checked against a known cause: **right 6 (9%)**, **partial 33 (51%)**, **wrong 26 (40%)**; right or partial 60%. Where the fix is confirmed (36 hints): right or partial 75%. 36 hints (open flaky issues) can't be scored yet. | scored by hand against fix PRs and fix commits; see "Hint accuracy" below and [`hint-scores.json`](hint-scores.json) |

Per-run table and the cost of each prompt version: [`metrics.md`](metrics.md). Raw values: [`metrics.json`](metrics.json).

### Case study: element-hq/element-web#29698

- **Test:** `knock/manage-knocks.spec.ts: should approve knock using bar`. The bot filed the flaky issue on 2025-04-09. It was auto-closed twice and reopened. It has 28 comments, and it failed 3 more times on 2026-12-07 (runs 47811927082, 47816251096, 47838759391, all merge-queue).
- **Symptom:** the first attempt times out after 30 s and the retry passes. Playwright's call log for the click says `<div class="mx_JumpToBottomButton">…</div> subtree intercepts pointer events`. The button is covering the Expand toggle.
- **Real cause and fix:** [PR #36198](https://github.com/element-hq/element-web/pull/36198), open on 2026-12-07. `RoomView` recomputed `atEndOfLiveTimeline` only on scroll. When events arrived without a scroll, the "jump to bottom" button appeared and covered the target. The fix also recomputes on `onEventsChanged`. This is a product bug, not a test bug.
- **Spectra 0.2.0:** showed the test only in the flaky list, with no group and no hint, because flaky tests were never grouped. Even if grouped, the prompt would have been 561 characters with only `Test timeout of 30000ms exceeded.`, because `errors[0]` was used.
- **Spectra on PR #34:** the test gets its own flaky group, titled `locator.click: Test timeout … locator('.mx_GenericEventListSummary')`. The prompt is 2,551 characters and includes the `mx_JumpToBottomButton … intercepts pointer events` line and the snippet. It says "1 passed on retry, so the failure is intermittent", and its failed steps come from the failed attempt.
- **AI hint (Claude Haiku 5.5, 3 runs): partial.** All three hints say the `.mx_JumpToBottomButton` overlay covers the Expand toggle and intercepts pointer events, and that it appears when the timeline is not at the bottom, which is why the test is intermittent. Two of the three say to avoid `force: true` because it "can hide a real overlap bug". That is the right component and mechanism. But all three treat the button showing as normal and suggest a test-side wait (`await expect(page.locator('.mx_JumpToBottomButton')).toBeHidden()`), while the real bug is in the app (`atEndOfLiveTimeline` not recomputed when events arrive). One run also offers `force: true` "only as a last resort". Confidence given: 0.7, 0.8, 0.7.
- **Other runs of the same test:** two more runs (PR #35842) gave the same partial hint. One run (PR #36187) recorded only the generic `Test timeout of 30000ms exceeded.` with no call log; its hint blamed slow fixture setup (wrong).
- **Verdict:** Spectra 0.2.0 gave nothing for this test. With PR #34 a developer is pointed at the exact overlay, one step from the fix. The hint does not by itself say "this is a product bug".
- **Raw output:** `el/hints-29698-<run>.txt` and `el/usage.jsonl` in the scratch folder (not committed).

### Second scored group: `MemoryCryptoStore is not a constructor`

- **Runs:** 47819428091 and 47829307949, both `pull_request` runs of Element PR [#36186](https://github.com/element-hq/element-web/pull/36186) "Remove support for abandoned MSCs". 299 of 313 failures share `page.evaluateHandle: TypeError: window.matrixcs.MemoryCryptoStore is not a constructor`, so Spectra shows one group instead of 299 failures.
- **Real cause and fix:** that PR depends on [#36193](https://github.com/element-hq/element-web/pull/36193) "Prepare for matrix-js-sdk breaking changes", which removes `cryptoStore: new window.matrixcs.MemoryCryptoStore()` from the Playwright helper `playwright/pages/bot.ts`. The upcoming matrix-js-sdk no longer has that export, so every test that creates a bot client fails.
- **AI hint (2 runs): right.** Both hints say the matrix-js-sdk build no longer exposes `MemoryCryptoStore` on `window.matrixcs` because of an SDK change, that the failure comes from a shared fixture rather than the tests, and that the fix is to update the fixture that constructs `MemoryCryptoStore` to the current API (or pin the SDK). Category `environment`, confidence 0.7 both times. Raw output: `el/runs/<run>/hints.txt`.

### Hint accuracy (all 101 hints, 24 runs)

**Method.** The 101 hints cover 49 distinct failure signatures. Each hint was scored against what actually fixed the failure:
- **right:** the hint's primary (first-named) cause is the real cause, or the component that had to change;
- **partial:** the real cause is named only as an alternative, or the primary cause names the right component with the wrong mechanism or fix;
- **wrong:** the real cause isn't mentioned;
- **unverifiable:** no fix or confirmed cause exists yet.

Ground truth came from fix PRs, fix commits, and the commit range between a failing and a passing run of the same PR. It's **confirmed** when a fix changed exactly this and the test then passed. It's **probable** when the run went green after a set of fixes that explain the failure, but the specific test couldn't be confirmed, because the replay's attachments were deleted. One reviewer (Claude) did the scoring; a second, human scorer should check it. Per-hint scores, ground truth and notes: [`hint-scores.json`](hint-scores.json). Tally: `node scripts/score-hints.mjs hint-scores.json <hints-all.json>`.

| Set | Hints | Scored | Right | Partial | Wrong | Right or partial | Unverifiable |
|---|---|---|---|---|---|---|---|
| All hints | 101 | 65 | 6 (9%) | 33 (51%) | 26 (40%) | 60% | 36 |
| Ground truth confirmed | 38 | 36 | 3 (8%) | 24 (67%) | 9 (25%) | 75% | 2 |
| Ground truth probable | 29 | 29 | 3 (10%) | 9 (31%) | 17 (59%) | 41% | 0 |

Per failure group (34 scored groups; the most common verdict across its runs, ties go to the better verdict): right 4, partial 18, wrong 12. The model's own confidence barely separates them: mean 0.64 for right, 0.58 partial, 0.53 wrong.

**Where the hints went right or partly right**
- The hints are good at reading concrete evidence in the prompt. They found the overlay in the knock test (`mx_JumpToBottomButton … intercepts pointer events`). They found the missing SDK export (`MemoryCryptoStore is not a constructor`). On the Firefox nightly they found the "Failed to load service worker" toast in Playwright's call log, the cause documented in Element PR #35936.
- For screenshot diffs in PRs that change the UI, 3 of 11 hints led with "an intentional UI change, update the baseline", and 5 more offered it as an alternative.

**Where they went wrong** (most of the 26 wrong hints follow one of these patterns)
1. **No context from the rest of the run.** In the two runs built against matrix-js-sdk vNext, the 299-test `MemoryCryptoStore` group was explained correctly. But 10 smaller groups in the same runs (login, reload, soft logout, legacy crypto store) were blamed on fixtures, MAS, locators or copy: 14 of 18 hints wrong. Each group is explained on its own, so the model never saw that the SDK was the shared cause. The Firefox toast is the same story: the 195-test group named the service-worker toast, but the 7 click groups could only say "a toast".
2. **No view of what changed.** The banner module broke because the merge group contained a Renovate bump (`motion` v15) and a module-build bug. The hints guessed copy changes or test ordering: 7 of 15 wrong, 8 partial ("the banner may not be rendering"), none right. The prompt has no PR title, changed files or dependency updates.
3. **Screenshot diffs default to "noise".** With no diff image, hints for small stable diffs lead with antialiasing or fonts and suggest masking or regenerating the baseline. That was wrong for the file-panel diff (caused by a changed fixture file) and the user-view diffs (caused by the PR's UI change). It would have been harmful for PR #36198: a 6-pixel diff was a real regression that the next commit fixed, and regenerating the baseline would have hidden it.
4. **Generic timeouts.** When only `Test timeout of Nms exceeded.` is available, the hint guesses (here: slow fixtures).

**Unverifiable (36 hints).** These are mostly open bot-filed flaky issues with no fix yet (#35651, #28792, #29654, #30718, #36182, #28778, #29199, #29407, #34777, #29033, #28997), plus two nightly-only groups. Most of these hints give generic advice: wait for the element instead of using `.last()`, mask timestamps and avatars. That advice is plausible but unconfirmed.

### Experiment: run context in the prompt (finding 8)

**Change.** `scripts/hint.mjs --run-context` appends one block to each prompt: the run's totals and the 5 largest *other* groups (test count and error signature), plus one instruction. The instruction reads: "Groups in one run can share a root cause, such as a dependency, build or environment change. If another group's error likely explains this one, say so. If not, ignore this context." Spectra's code isn't changed yet.

**Re-run.** 35 calls on 4 runs, scored against the same ground truth:
- the two SDK runs (47819428091, 47829307949);
- the Firefox nightly (47760495553);
- a control run with the banner breakage and unrelated flaky tests (47842364042).

| Same 31 scored hints | Right | Partial | Wrong |
|---|---|---|---|
| Without run context | 3 | 12 | 16 |
| With run context | **17** | 11 | **3** |
| of which the 18 smaller groups in the SDK runs: without → with | 0 → **13** | 4 → 3 | 14 → **2** |

- **SDK runs:** 13 of 18 smaller-group hints now lead with the shared cause, for example "the 299-test `MemoryCryptoStore` failure probably breaks app startup; fix that first". The 299-test group itself stays right. Two hints considered the big group and called it unrelated (re-login, force_verification). The soft-logout hints, partial before, didn't change.
- **Firefox nightly: no change in score, and a new failure mode.** The context carries only signatures. The big group's signature says the "Notifications" toast is missing, while the blocking "Failed to load service worker" toast appears only in its call log. So 3 click hints now guess the blocking toast *is* the Notifications prompt, which is wrong. The context should carry a group's most specific evidence, not just its signature.
- **Control run:** the 2 unrelated flaky groups weren't pinned on another group. The banner heading hint now leads with "the module isn't loading" (partial → right). The banner copy-text hint stays wrong.
- **Cost:** about +320 input tokens per call: $0.0151 → $0.0171 for these 35 calls (+13%).
- **Caveats:** one sample per prompt, and the model isn't deterministic. The scores come from the same single reviewer. Only 2 control groups test for false attribution. Per-hint scores: `experiments` in [`hint-scores.json`](hint-scores.json). Raw output: `el/runs/<run>/hints-ctx.txt` and `el/usage-ctx.jsonl`.

### Re-run: run context as shipped (PR #37), 3 samples

**Change.** Same 4 runs, now with Spectra's own `buildRunContext` (`scripts/hint.mjs --spectra-context`). Unlike the prototype, each other group in the context carries its most specific evidence line, for example the `Failed to load service worker … intercepts pointer events` line from the nightly's call log. 3 samples per prompt, 105 calls.

| Same 31 scored hints | Right | Partial | Wrong |
|---|---|---|---|
| Without run context (1 sample) | 3 | 12 | 16 |
| Prototype run context (1 sample) | 17 | 11 | 3 |
| **Shipped run context**, samples 1 / 2 / 3 | **24 / 23 / 27** | 5 / 7 / 3 | **2 / 1 / 1** |
| of which the 18 smaller groups in the SDK runs | 12 / 13 / 15 | 5 / 5 / 3 | 1 / 0 / 0 |
| of which the 8 scored Firefox nightly groups | 8 / 8 / 8 | 0 | 0 |

- **Firefox nightly: fixed.** Every scored hint in all 3 samples names the "Failed to load service worker" toast (prototype: 1 of 8). This is the evidence line at work. They are scored right because the toast is the confirmed mechanism; why Element's dismiss handler does not clear it is still unknown.
- **SDK runs:** as good as or better than the prototype in every sample. Remaining misses: soft logout stays partial (it blames reload persistence, and one sample calls the SDK group unrelated), and the force_verification groups usually lead with the verification gate.
- **Control run:** the 2 unrelated flaky groups were not pinned on another group in any sample. The banner copy-text hint stays wrong in all 3: run context cannot help when the cause is a dependency bump in the change set (finding 9).
- **Noise:** across samples, right ranges 23 to 27 of 31 and wrong 1 to 2, so the gain over the prototype is larger than the sample-to-sample spread.
- **Cost:** 1,791 input + 571 output tokens per call, $0.00046 per call, $0.049 for all 105. No reply reached `max_tokens` (1500).
- **Caveats:** same single reviewer (Claude), who knew the prototype result when scoring. Have the second scorer check these too. Per-hint scores: the second entry in `experiments` in [`hint-scores.json`](hint-scores.json). Raw output: `el/runs/<run>/hints-ctx-merged-<n>.txt` and `el/usage-ctx-merged.jsonl`.

### Experiment: change context in the prompt (finding 9)

**Change.** Branch `feat/ai-change-context` adds the change under test to the prompt, ahead of the run context: the PR title, up to 8 commit subjects and up to ~1000 characters of changed paths (lockfiles and manifests first), read from the GitHub event and `git`. For the replay, [`scripts/changes.mjs`](scripts/changes.mjs) rebuilds the same data from the GitHub API. 10 runs, 3 samples, both conditions with the shipped run context: 129 calls each.

| 34 scored hints per sample | Right | Partial | Wrong |
|---|---|---|---|
| Run context only (main), samples 1 / 2 / 3 | 12 / 13 / 13 | 18 / 18 / 14 | 4 / 3 / 7 |
| **Run + change context**, samples 1 / 2 / 3 | **21 / 20 / 22** | 7 / 8 / 6 | 6 / 6 / 6 |
| of which 19 groups whose cause is in the change list: without → with | 3–5 → **14–15** | | 1–5 → **1–2** |
| of which 15 control groups: without → with | 8–9 → 6–7 | | 2–3 → **4–5** |

- **UI-change screenshots: fixed.** On the 11 G5 groups, right goes 8 → 31 of 33 and wrong 3 → 0. The hints name the changed component or stylesheet (the MVVM refactor, `_JoinRuleDropdown.pcss` for create-room) instead of "rendering noise".
- **Dependency bump: fixed when it is in the range.** On run 47842364042 the banner copy-text group goes wrong → right in all 3 samples by naming the motion v15 bump.
- **Merge-queue limit.** On run 47843992067 the bump was merged ahead of this queue entry, so it is not in `base_sha..head_sha` and nothing changes (still wrong in all 3). The change list only covers the entry's own PR.
- **It can mislead.** The file-size screenshot (c-1bdada956d) goes partial → wrong in all 3: the hints blame avatar CSS from the change list, and none names the changed sample file `matrix-org-client-versions.json`, though it was listed. In the vNext SDK run the companion groups go from 0 to 8 wrong of 27: several hints blame an in-PR change or call the MemoryCryptoStore group unrelated, dropping the shared cause the run context gave them.
- **Unchanged:** the generic knock timeout (wrong), the knock overlay (partial). The 6-pixel real regression improves (2 of 3 name the TimelinePanel change) but 1 sample still says to regenerate the baseline (finding 10).
- **Cost:** about +410 input and +80 output tokens per call: $0.058 → $0.069 for 129 calls (+18%). No reply reached `max_tokens`.
- **Caveat:** same single reviewer, not blind to condition.

**Rewording the instruction.** The table above uses the first wording. Two more wordings were tried on 4 of the runs (the SDK run, the file-size PR, a UI-change run and the in-range banner run: 21 groups, 3 samples each). The third was then checked on the other 6 runs, which were not used to tune it.

| Right / partial / wrong | Run context only | Wording 1 | Wording 2 | **Wording 3** |
|---|---|---|---|---|
| SDK run, 10 groups | 24 / 6 / 0 | 16 / 6 / 8 | 26 / 3 / 1 | 23 / 4 / 3 |
| File-size PR, 3 groups | 0 / 9 / 0 | 0 / 6 / 3 | 0 / 9 / 0 | 0 / 6 / 3 |
| UI-change screenshots, 5 groups | 4 / 9 / 2 | 14 / 1 / 0 | 6 / 8 / 1 | 12 / 3 / 0 |
| Banner, bump in range, 3 groups | 3 / 3 / 3 | 8 / 1 / 0 | 4 / 2 / 3 | 8 / 1 / 0 |
| **Tuning runs, 21 groups** | 31 / 27 / 5 | 38 / 14 / 11 | 36 / 22 / 5 | **43 / 14 / 6** |
| **Held-out runs, 13 groups** | 7 / 23 / 9 | 25 / 7 / 7 | | **26 / 7 / 6** |

- **Wording 2** added "lead with a cause shared across the run" and "name a change only if it touches what this test exercises". The first rule fixed the SDK run. The second made the model argue real causes away ("the motion bump is unlikely to hide text"), so it was dropped.
- **Wording 3 (committed)** keeps the shared-cause rule and says instead that a dependency update or a shared style change can affect any page, while an unrelated feature file is not a cause just because it changed.
- **Held-out:** the gains hold (right 7 → 26 of 39, wrong 9 → 6). The 6-pixel real regression is right in all 3 samples; none calls it noise.
- **Still open:** the file-size screenshot is wrong in all 3 samples again (the shared-style sentence brings back the theme CSS blame), and 3 SDK companion hints still call the shared group unrelated. No held-out run has a shared cause like the SDK run, so that rule is tested on one run only.
- **Cost:** wording 3 used about 1,900 to 2,100 input and 700 output tokens per call; $0.044 for 78 calls and $0.027 for 51. No reply reached `max_tokens`. On the same groups, the final prompt costs 1.45× the original prompt without context, and the run context alone 1.14× (see "Measured cost by prompt version" in [`metrics.md`](metrics.md)).
- Per-hint scores: the third entry in `experiments` in [`hint-scores.json`](hint-scores.json), with wordings 2 and 3 under `revisions`. Raw output: `el/runs/<run>/hints-chg-base-<n>.txt`, `hints-chg-<n>.txt`, `hints-chg2-<n>.txt`, `hints-chg3-<n>.txt` and the matching `el/usage-chg*.jsonl`.

## Product findings

| # | Finding | Status |
| --- | --- | --- |
| 1 | Flaky tests were never grouped or given an AI hint (`clusterFailures` used `status === 'failed'` only). | Fixed in PR #34 |
| 2 | `primaryError` used `errors[0]`, which is Playwright's generic timeout. That hid the cause from the AI and grouped all timeouts together. The prompt also took its steps from the passing retry. | Fixed in PR #34 |
| 3 | The AI cache is per branch (`<branch>/history.json` on gh-pages; falls back to the base branch). Merge-queue branches (`gh-readonly-queue/...`) and new PR branches start empty, so the README's "recurring failures cost nothing" saved only 7% of calls on this suite. A cache shared across branches (for example, a `ai-cache.json` at the gh-pages root) would save about 51%. | Open: proposal |
| 4 | `callModel` (src/ai.ts) discards the API's `usage`, so Spectra cannot report its own token use or cost. | Open: needed for exact cost figures |
| 5 | When one UI change breaks many screenshots, they split by locator. On run 47873741609, 8 `toHaveScreenshot` failures from one PR became 5 groups. | Open: consider grouping screenshot diffs by snapshot name or by run |
| 6 | Mass failures: with `ai-max-groups` = 10, runs with 73 or 12 groups leave most groups without a hint. The ranking (by failed tests) still sends the largest groups first. | By design. Note it in the write-up. |
| 7 | Thinking tokens count against `max_tokens`. Haiku 5.5 used up to 543 thinking tokens per hint and thought on 83 of 101 calls. At Spectra's `max_tokens: 700`, 6 of 101 replies (6%) would stop mid-JSON (`stop_reason: max_tokens`): 1 did in the first batch, and 5 more in the second batch used 700 to 799 tokens under the raised limit. Those groups would get no hint, and the only error was a JSON parse failure. | Fixed in PR [#36](https://github.com/surkuar/spectra-report/pull/36): limit 1500 (no reply reached it), and a cut-off reply now reports `AI reply was cut off at max_tokens (1500)`. |
| 8 | Each group is explained alone. When one large group has the real cause (an SDK removal, a blocking toast), the smaller groups from the same run get guessed causes: 14 of 18 hints wrong in the vNext runs. | Fixed in PR [#37](https://github.com/surkuar/spectra-report/pull/37), on by default: the prompt carries the run's other groups with each one's most specific evidence line. The prototype scored wrong 16 → 3 and right 3 → 17 on 31 hints, for +13% cost. Re-measured on the merged build with 3 samples: right 23 to 27 and wrong 1 to 2 of 31, and the Firefox toast misattribution is fixed (see "Re-run: run context as shipped"). |
| 9 | The prompt has no change-set context (PR title, changed files, dependency updates). Failures caused by the change under test, such as a Renovate bump or a UI change, are blamed on copy, timing or the environment. | Built on branch `feat/ai-change-context`, measured (see "Experiment: change context"). With the final wording: right 31 → 43 of 63 on the tuning runs and 7 → 26 of 39 on held-out runs, with big gains on UI-change screenshots and the in-range dependency bump. Known gaps: merge-queue runs miss changes merged ahead, the file-size screenshot is blamed on CSS, and a few SDK companion hints drop the shared cause. |
| 10 | Screenshot diffs reach the model as pixel counts only. Hints default to "rendering noise, mask or regenerate the baseline", which would hide a real regression (PR #36198's 6-pixel diff). | Open: proposal. Tell the model the diff region and whether the PR touched related CSS or components, or tell it not to recommend regenerating a baseline without checking the diff. |

## Next steps (in order)

Done: PRs #34 to #37 merged; exact AI cost measured (101 calls, 24 runs, $0.039); all 101 hints scored once; finding 8 built and re-measured on the merged build (105 calls, 3 samples; see "Re-run: run context as shipped").

To repeat the re-run: from `el/`, run `npm install`, set `ANTHROPIC_API_KEY` in the terminal session only, then `node bin/hint.mjs runs/<id>/spectra-results/run.json --spectra-context --call --usage usage-ctx-merged.jsonl` for each run and sample.

1. **Second scorer.** A person re-scores, blind, the 65 scored hints, the 93 from the run-context re-run and the 204 from the change-context experiment (plus the 102 from wordings 2 and 3 and the held-out check), and reports agreement with [`hint-scores.json`](hint-scores.json).
2. **Measure triage time.** Pick 10 groups that have a known fix. For each, time (a) the raw Playwright HTML report from the run, then (b) the Spectra report, measuring how long it takes to name the cause. Counterbalance the order across people. Report the median for each and the paired difference.
3. **Finding 9:** open the PR for `feat/ai-change-context`. Later: for `merge_group` runs, diff against the merge base with the target branch so changes queued ahead are included.
4. **Next product changes**, each tested the same way as finding 8: finding 10 (no "regenerate the baseline" without checking the diff), finding 3 (shared AI cache), finding 4 (record `usage` in the report).
5. **Later:** re-check the 36 unverifiable hints as Element closes those flaky issues (`gh issue list -R element-hq/element-web --label Z-Flaky-Test --state closed`).

## Rebuild or extend the data

Run from a folder with `@playwright/test@1.65.2` and this repo installed (`npm i -D @playwright/test@1.65.2 <path-to-spectra-report>`), with the scripts in `bin/`, `merge.config.mjs` alongside, and `gh` authenticated. The repo must be on `main` (PR #34 or later) and built: `metrics.mjs` imports `failureGroups` and `flakyGroups`, which only exist there.

```bash
gh run list -R element-hq/element-web --workflow build-and-test.yaml --status failure --limit 100 \
  --json databaseId,createdAt,event -q '.[]|"\(.databaseId) \(.createdAt) \(.event)"' > failed-build-and-test.yaml.txt
bin/collect.sh 27          # replays until 27 runs with e2e blobs; logs to collect.log
bin/replay.sh <run-id>     # one run
node bin/metrics.mjs > metrics.md   # needs branches.tsv (run id, branch, event, created_at); reads usage*.jsonl if present
```

In the committed `branches.tsv`, branch names are replaced with neutral labels (`branch-01`, …) because Element's branch names contain contributors' usernames. Runs on the same branch share a label, so the per-branch cache figures can still be recomputed. A fresh `gh run view` gives the real names.

Artifacts expire within about 10 days on this repo, so recent runs are the only ones available. Blobs are 5 to 50 MB per shard. Delete `runs/*/blobs` and `*/attachments` after replaying.

## Security rules for this work

- `ANTHROPIC_API_KEY` must **not** be stored on GitHub: not in the repo, and not as an Actions secret. For keyless use in CI, use Workload Identity Federation (branch `feat/anthropic-sdk-auth`).
- Set the key only in the local terminal session. Never echo it, write it to a file, or paste it into chat.
- Do not publish replayed Element reports on GitHub Pages. They contain the project's screenshots and logs. Cite runs by URL instead.

## Files here

| File | What |
| --- | --- |
| `metrics.md` / `metrics.json` | Per-run metrics (24 runs), plus measured API usage for all 101 calls and the cost of each prompt version in `metrics.md` |
| `branches.tsv` | Run id, head branch, event, created time |
| `flaky-issues-2026.json` | `createdAt` / `closedAt` of bot-filed flaky Playwright issues created in 2026 (baseline) |
| `collect.log.txt` | Replay log, including runs whose download failed |
| `scripts/replay.sh`, `collect.sh` | Download blobs → merge-reports → spectra generate |
| `scripts/metrics.mjs` | Before/after grouping, AI calls, cache scenarios, token and cost estimates; with `usage.jsonl`, measured tokens and cost next to the estimate; with the experiment logs (`usage-ctx*.jsonl`, `usage-chg*.jsonl`), the cost of each prompt version on the same groups |
| `scripts/hint.mjs` | Spectra's exact AI prompts; `--call` sends them and logs usage; `--spectra-context` adds Spectra's run context |
| `hint-scores.json` | Per-hint accuracy scores with rubric, ground truth and evidence for each failure group |
| `scripts/extract-hints.mjs` | Collects all `hints.txt` outputs into one JSON file keyed by failure signature (prompts included, so keep it out of the repo) |
| `scripts/score-hints.mjs` | Joins the scores with the hints, checks every hint is scored once, prints the accuracy table |
| `scripts/viewer-check.mjs` | Headless load of a report (Overview, Failure groups, Flaky); reports console errors |
| `scripts/merge.config.mjs` | Reporter config for `merge-reports` |
