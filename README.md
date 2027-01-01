# Spectra Report

[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-Spectra%20Playwright%20Report-7c3aed?logo=github)](https://github.com/marketplace/actions/spectra-playwright-report)
[![npm](https://img.shields.io/npm/v/spectra-report?logo=npm)](https://www.npmjs.com/package/spectra-report)
[![CI](https://github.com/surkuar/spectra-report/actions/workflows/ci.yml/badge.svg)](https://github.com/surkuar/spectra-report/actions/workflows/ci.yml)

**Playwright test reports that tell you *why* tests failed, not just *which* ones.**

Spectra groups failures by root cause, adds an AI hint with the likely cause and a suggested fix for each group, and publishes a fast static report to GitHub Pages. On pull requests it posts one sticky comment that separates new failures from known ones.

- 🧩 **Failure groups.** 40 red tests with one broken locator show up as one group with 40 tests, so you fix the top group first.
- ✦ **AI root-cause hints (optional).** One model call per *new* group, cached by signature, so recurring failures cost nothing. Works with Anthropic, OpenAI or any OpenAI-compatible endpoint (Azure OpenAI, Ollama). Secrets are redacted before anything is sent.
- 🆕 **New vs known failures.** History is stored on `gh-pages`, so every test shows its last 20 results and PRs are compared with the base branch.
- 🔁 **Flaky detection.** Flake rate per test, plus a copyable quarantine list.
- 💬 **Meets developers on the PR.** A sticky PR comment and a summary on the Actions run page, both linking to the full report.
- 📦 **Zero infrastructure.** One static HTML page, with no server, database or CDN. It opens from GitHub Pages, a CI artifact or your disk.
- 🌗 **Light/dark switch, keyboard navigation, deep links** for every filter and test.
- 📤 **Export** tests and failure groups (with AI hints) to CSV, or the page or full report to PDF.

**[Open the live demo report →](https://surkuar.github.io/spectra-report/demo/)** It is built from the sample suite in `examples/demo`, and its AI hints are labelled sample output.

[![Failure groups with AI hints](docs/failure-groups.png)](https://surkuar.github.io/spectra-report/demo/)

> Status: **v0.3**. Playwright is fully supported; any other framework works at a basic level through JUnit XML.

---

## Quick start

### 1. Add the reporter

```bash
npm i -D spectra-report
```

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  retries: process.env.CI ? 1 : 0,           // retries let Spectra detect flaky tests
  use: { screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  reporter: [
    ['list'],
    ['spectra-report/playwright', { outputDir: 'spectra-results' }],
  ],
});
```

### 2. Add the Action

The Action is on the GitHub Marketplace as [Spectra Playwright Report](https://github.com/marketplace/actions/spectra-playwright-report). Use it as `surkuar/spectra-report@v0`:

```yaml
# .github/workflows/e2e.yml
name: e2e
on: [push, pull_request]

permissions:
  contents: write        # publish to gh-pages
  pull-requests: write   # PR comment

concurrency:
  group: spectra-${{ github.ref }}
  cancel-in-progress: false

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npm ci
      - run: npx playwright install --with-deps
      - run: npx playwright test

      - name: Spectra Report
        if: always()                      # report on red runs too
        uses: surkuar/spectra-report@v0
        with:
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}   # optional: AI hints
```

### 3. Turn on GitHub Pages (once)

In **Settings → Pages**, set **Source: Deploy from a branch** and choose **`gh-pages` / root**. The branch is created on the first run.

Reports are published at:

| What | URL |
| --- | --- |
| Latest report for a branch | `https://<owner>.github.io/<repo>/<branch>/latest/` |
| A specific run | `https://<owner>.github.io/<repo>/<branch>/<run-number>/` |
| A named report (`report-name`) | `https://<owner>.github.io/<repo>/<branch>/<report-name>/latest/` |
| All branches | `https://<owner>.github.io/<repo>/` |

`<branch>` is the branch name in lower case with other characters turned into `-`. When that changes the name (`feature/login`, `Fix-Bug`, or a name over 80 characters), a short hash of the full name is added (`feature-login-1f2cdd33`), so two branches never share a folder. Simple names such as `main` or `release-1.2` are used as they are.

> ⚠️ **A GitHub Pages site is public, even when the repository is private** (unless your organization uses GitHub Enterprise Cloud with Pages access control). Anyone with the URL can read the reports, including screenshots, videos and traces. Spectra masks secrets in error messages, logs and text attachments (see [Redaction](#redaction)), but it cannot mask images, videos or traces. For a private repo, or tests that touch real customer data, set `publish: false` and upload `spectra-report/` as a workflow artifact instead:
>
> ```yaml
>       - uses: surkuar/spectra-report@v0
>         with:
>           publish: false
>       - uses: actions/upload-artifact@v4
>         with:
>           name: spectra-report
>           path: spectra-report
> ```

### Redaction

Before the report is written, Spectra masks secrets in error messages, stacks, code snippets, step titles and errors, stdout/stderr, inline text attachments and annotations: bearer tokens, `Authorization` and `Cookie`/`Set-Cookie` headers, `x-api-key`-style token headers, Anthropic, OpenAI, GitHub, AWS and Slack keys, JWTs, Azure storage keys, session, token, OAuth code and signature query parameters (presigned S3/GCS URLs, Azure SAS), passwords in URLs and `key=value`, private keys and email addresses. The same text is what the PR comment, the job summary and the AI prompt see.

It cannot mask **screenshots, videos or traces**, and it only knows common secret formats: a value typed with `fill()` shows up in a step title as it is. Keep real credentials out of test output, and rotate any secret that has appeared in a published report (old runs stay in the history of the `gh-pages` branch).

To turn masking off, use `redact: false` (Action), `--no-redact` (CLI) or `SPECTRA_REDACT=off`.

### Attachments on a shared origin

All of an owner's Pages sites share one origin (`https://<owner>.github.io`). An HTML or SVG file opened there could run scripts against every one of those sites, so Spectra saves HTML, SVG and other active attachment types with a `.txt` suffix: they open as source text or download instead of running. Screenshots, videos, traces, JSON and plain text keep their names.

### Output folders

`spectra generate` and the reporter delete and rebuild their output folder on every run. To keep a typo from deleting real files, they write a `.spectra-output` marker file into the folder and refuse to clear a folder that is a filesystem root, your home folder, the current folder or one of its parents, a git repository, or a non-empty folder without the marker.

---

## Local use

```bash
npx playwright test                 # writes spectra-results/
npx spectra generate                # builds spectra-report/
open spectra-report/index.html      # or: npx serve spectra-report
```

Keep history between local runs:

```bash
npx spectra generate --history spectra-report/history.json --history-out .spectra-history.json
```

### CLI

```
spectra generate [options]
  -r, --results <dir>      Folder written by the Playwright reporter (repeatable for shards)
  -j, --junit <file>       JUnit XML to import: TestNG, JUnit, pytest, Cucumber-JVM, Jest... (repeatable)
  -o, --out <dir>          Output folder (default: spectra-report)
      --history <file>     history.json from the previous run
      --history-out <file> Where to write the updated history
      --report-url <url>   Public URL, used for links in the summary
      --name <text>        Run name shown in the header
      --no-ai              Disable AI even if a key is set
      --no-redact          Keep secrets in the report as they are

spectra summary <reportDir> Print the markdown summary
```

### Sharded runs

Give each shard its own results folder, then pass all of them. Spectra merges them into one report:

```bash
SPECTRA_RESULTS_DIR=spectra-results-1 npx playwright test --shard=1/2
SPECTRA_RESULTS_DIR=spectra-results-2 npx playwright test --shard=2/2
npx spectra generate -r spectra-results-1 -r spectra-results-2
```

In the Action: `results-dir: "spectra-results-1 spectra-results-2"`.

### Matrix jobs and several workflows

Reports are kept per branch, and each one is numbered by `GITHUB_RUN_NUMBER`. Matrix jobs share that number, and separate workflows count it separately, so without help they overwrite each other's report, history and PR comment (the Action warns when it does). Give each one a `report-name`:

```yaml
    strategy:
      matrix:
        browser: [chromium, firefox]
    steps:
      # ...
      - uses: surkuar/spectra-report@v0
        with:
          report-name: ${{ matrix.browser }}
```

Each name gets its own folder (`<branch>/chromium/latest/`), history, flake rates and PR comment. To get **one** report for the whole matrix instead, upload each job's `spectra-results` as an artifact, then download them all in a later job and pass them to `results-dir`, as for [sharded runs](#sharded-runs).

---

## AI hints

AI is **off unless a credential is set**: an API key, or for Anthropic a keyless credential (see [Anthropic without an API key](#anthropic-without-an-api-key)). When it is on, Spectra:

1. groups failures deterministically (no AI) by a normalized error signature: numbers, ids and long strings are masked, and the locator is kept;
2. sends **one** prompt per *new* group, with the signature, up to 3 example errors, code snippets and step titles, plus a short **run context**: the run's 5 largest other groups (signature and one evidence line each), so a group whose cause shows up in another group's error (an SDK change, a build break, a blocking toast) can be linked to it; and a short **change context** in GitHub Actions: the PR title (or the merge-queue or push head commit), up to 8 commit subjects and the changed file paths, dependency manifests and lockfiles first, so a failure caused by the change under test (a dependency bump, a UI change, an edited fixture) can be traced to it. Commits and files need the commit range in the checkout (`fetch-depth: 0` in `actions/checkout`); with the default shallow checkout only the title is sent;
3. stores the answer in `history.json` by signature, so the same failure tomorrow costs nothing. A cached answer is used only with the same model and prompt version, so changing `ai-model`, or a Spectra release that changes the prompt, asks again; the 300 most recently used answers are kept;
4. never fails your build because of AI. Errors and timeouts show on the group card instead.

**Never sent:** screenshots, videos, traces, environment variables, file contents and diffs (only changed file *paths*). **Masked before sending:** bearer tokens, `Authorization` headers, Anthropic, OpenAI, GitHub, AWS and Slack keys, JWTs, passwords in URLs and `key=value`, private keys and emails.

| Env var / Action input | Default | Purpose |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` / `anthropic-api-key` | none | Enables Anthropic |
| `ANTHROPIC_AUTH_TOKEN` | none | Enables Anthropic with an OAuth access token instead of a key |
| `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID` / `anthropic-federation-rule-id`, `anthropic-organization-id` | none | Enables Anthropic with Workload Identity Federation (no stored key) |
| `OPENAI_API_KEY` / `openai-api-key` | none | Enables OpenAI or a compatible API |
| `SPECTRA_AI_PROVIDER` / `ai-provider` | auto | `anthropic` or `openai` |
| `SPECTRA_AI_MODEL` / `ai-model` | `claude-haiku-5-5` / `gpt-4.1-mini` | Any model your key can use |
| `SPECTRA_AI_BASE_URL` / `ai-base-url` | provider default | Azure OpenAI, Ollama (`http://localhost:11434/v1`), proxies |
| `SPECTRA_AI_MAX_CLUSTERS` / `ai-max-groups` | `10` | Cap on calls per run |
| `SPECTRA_AI_MAX_CHARS` | `6000` | Cap on prompt size per group |
| `SPECTRA_AI_TIMEOUT_MS` | `30000` | Per-call timeout |
| `SPECTRA_AI_RUN_CONTEXT=off` | on | Leave the run's other groups out of each prompt |
| `SPECTRA_AI_CHANGE_CONTEXT=off` | on | Leave the PR title, commit subjects and changed file paths out of each prompt |
| `SPECTRA_AI_REFRESH=true` / `ai-refresh` | off | Ignore cached answers for this run and ask again |
| `SPECTRA_AI=off` | none | Force off |

AI text is always labelled as a hint with a confidence score. Treat it as a starting point, not a diagnosis.

### Anthropic without an API key

Anthropic calls go through the official SDK, so Spectra accepts any credential the SDK does. An API key, when set, always wins. Without one, Spectra uses, in this order: `ANTHROPIC_AUTH_TOKEN`, then Workload Identity Federation or an `ant auth login` profile.

**In GitHub Actions, with no stored key (Workload Identity Federation).** GitHub issues a short-lived OIDC token for the job; Anthropic exchanges it for a short-lived access token. Nothing long-lived is kept in GitHub.

1. In the Claude Console, once: create a service account, register the issuer `https://token.actions.githubusercontent.com`, and create a federation rule that matches your repository and branch (for example `repo:your-org/your-repo:ref:refs/heads/main`) and targets that service account. A rule that matches `repo:your-org/*` without a ref also matches fork pull requests. See [Workload Identity Federation](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation).
2. In the workflow:

```yaml
permissions:
  contents: write
  pull-requests: write
  id-token: write          # lets the job request an OIDC token

# ...
      - name: Spectra Report
        if: always()
        uses: surkuar/spectra-report@v0
        with:
          anthropic-federation-rule-id: fdrl_...          # not secrets
          anthropic-organization-id: 00000000-0000-0000-0000-000000000000
          # anthropic-workspace-id: wrkspc_...            # if the rule covers several workspaces
```

The Action fetches the OIDC token (audience `https://api.anthropic.com`, see `anthropic-oidc-audience`) right before generating the report, masks it in the log and deletes it after. Pull requests from forks cannot request an OIDC token, so they get no AI hints, as with secrets.

**On your machine.** Run `ant auth login` once, then `SPECTRA_AI_PROVIDER=anthropic npx spectra generate`. The SDK uses your signed-in profile, so no key is written anywhere.

---

## Action reference

| Input | Default | Description |
| --- | --- | --- |
| `results-dir` | `spectra-results` | Reporter output folder(s), space-separated |
| `junit` | none | JUnit XML file(s) to import |
| `report-dir` | `spectra-report` | Where the report is built on the runner |
| `run-name` | none | Name in the report header and PR comment (default: `report-name`) |
| `report-name` | none | Separate report, history and PR comment for this job: set one per matrix job or workflow (see [Matrix jobs](#matrix-jobs-and-several-workflows)) |
| `publish` | `true` | Push to GitHub Pages |
| `pages-branch` | `gh-pages` | Pages branch |
| `pages-url` | `https://<owner>.github.io/<repo>` | Override for custom domains |
| `keep-runs` | `20` | Run folders kept per branch (per report name) |
| `comment-on-pr` | `true` | Sticky PR comment |
| `job-summary` | `true` | Summary on the Actions run page |
| `redact` | `true` | Mask secrets in the report (see [Redaction](#redaction)) |
| `github-token` | `github.token` | Needs `contents: write`, `pull-requests: write` |
| `fail-on-failure` | `false` | Fail the step when tests failed |
| AI inputs | none | See the AI table above |

**Outputs:** `report-url`, `total`, `passed`, `failed`, `flaky`, `skipped`, `failure-groups`, `pass-rate`.

**Forked PRs** get a read-only token, so Spectra skips publishing and commenting there and still writes the job summary.

The Action runs on Linux runners (`ubuntu-*`) and needs Node 18+, which GitHub runners already have.

---

## Using it with other frameworks (JUnit XML)

TestNG, JUnit 5, pytest, Cucumber-JVM, Jest and most CI tools can emit JUnit XML. Spectra imports it with failure grouping, history and AI hints. It has no step tree or attachments yet.

JUnit suite names use forward slashes so that a test reported with Windows and POSIX path separators keeps the same ID and history. **Upgrade note (#58):** previously stored Windows JUnit IDs whose suite names contained backslashes change once to the normalized ID; their old entries are not automatically migrated and the first new run may appear as a new test. POSIX suite names and Playwright reporter IDs are unchanged.

```yaml
- uses: surkuar/spectra-report@v0
  if: always()
  with:
    results-dir: ''
    junit: target/surefire-reports/TEST-*.xml
```

---

## How it compares

| | Spectra | Allure Report 3 | Playwright HTML reporter |
| --- | --- | --- | --- |
| Failures grouped by root cause | ✅ | Categories (regex rules you write) | ❌ |
| AI cause + fix per group | ✅ optional | ❌ | ❌ |
| New vs recurring failure | ✅ | via history | ❌ |
| PR comment + job summary | ✅ built in | ❌ | ❌ |
| GitHub Pages publishing + history | ✅ one step | DIY | DIY |
| Framework coverage | Playwright + JUnit XML | Very broad | Playwright |

Allure is broader and more mature. Spectra focuses on triage speed for Playwright teams on GitHub.

---

## Develop

```bash
git clone https://github.com/surkuar/spectra-report && cd spectra-report
npm install
npm test                    # build + unit tests
npm run demo -- --mock-ai   # real Playwright demo suite, 6 simulated runs -> demo-report/
```

`dist/` is committed because the GitHub Action runs it directly. Run `npm run build` before committing, and CI checks that it is up to date.

Project layout:

```
src/playwright.ts     Playwright reporter -> spectra-results/run.json
src/importers/junit.ts JUnit XML importer (zero-dependency parser)
src/cluster.ts        deterministic failure grouping
src/ai.ts             AI client (Anthropic / OpenAI-compatible), prompt, cache
src/redact.ts         secret masking
src/history.ts        history, flake rate, new-failure detection
src/summary.ts        PR comment / job summary markdown
src/generate.ts       builds the static report
viewer/index.html     the report UI (vanilla JS, no build step)
action.yml            composite GitHub Action
```

### Releasing

1. Bump `version` in `package.json` (for example `npm version patch --no-git-tag-version`), run `npm run build`, and merge that to `main`.
2. Push a matching tag from `main`: `git tag v0.2.1 && git push origin v0.2.1`.

The `release` workflow then checks that the tag matches `package.json`, builds, runs the tests, checks `dist/` is current and publishes to npm with provenance. It uses npm [trusted publishing](https://docs.npmjs.com/trusted-publishers/), so no npm token is stored in the repo. Set it up once on npmjs.com under `spectra-report` > Settings > Trusted Publisher > GitHub Actions: user `surkuar`, repository `spectra-report`, workflow `release.yml`, environment empty, with publish allowed (not only stage publish).

Only full version tags (`v1.2.3`) publish. Move the `v0` tag that Action users pin to yourself when a release is ready for them.

## Roadmap

- **v0.2:** Cucumber JSON and Allure-results importers, flaky quarantine helper, Slack and Teams notifications.
- **v1.0:** branch vs main comparison, in-browser SQL analytics, AI on screenshots, plugin API, frozen schema v1.

## License

MIT © Suresh Babu
