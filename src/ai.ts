/**
 * AI failure explanation: one call per failure group, cached by signature.
 * Providers: Anthropic Messages API (default) through the official SDK, or any
 * OpenAI-compatible Chat Completions API through global fetch.
 *
 * Anthropic credentials, first match wins: SPECTRA_AI_API_KEY, ANTHROPIC_API_KEY,
 * ANTHROPIC_AUTH_TOKEN, then the SDK's credential chain: Workload Identity Federation
 * (ANTHROPIC_FEDERATION_RULE_ID + ANTHROPIC_ORGANIZATION_ID + an identity token) or an
 * `ant auth login` profile. No long-lived key has to be stored for the last two.
 */
// Types only: the SDK is loaded on the first Anthropic call, so runs without AI need nothing installed.
import type Anthropic from '@anthropic-ai/sdk';
import type { AiCategory, AiInsight, Cluster, TestCase } from './types.js';
import type { ChangeSet } from './changes.js';
import { primaryAttempt } from './cluster.js';
import { redact } from './redact.js';
import { truncate } from './util.js';

export type AiProvider = 'anthropic' | 'openai';

export interface AiOptions {
  provider: AiProvider;
  /** Empty for Anthropic means: let the SDK resolve a token, federation or a profile. */
  apiKey: string;
  model: string;
  baseUrl?: string;
  maxClusters: number;
  maxChars: number;
  timeoutMs: number;
  /** Retries per call on 429, 5xx and connection errors (Anthropic, via the SDK). Default: SDK's. */
  maxRetries?: number;
  extraRedactions?: RegExp[];
  /** Tell the model about the run's other failure groups (default on; SPECTRA_AI_RUN_CONTEXT=off disables). */
  runContext?: boolean;
  /** Tell the model what the run changed (default on; SPECTRA_AI_CHANGE_CONTEXT=off disables). */
  changeContext?: boolean;
  /** The change set to describe; `generate` fills it from the CI environment. */
  changes?: ChangeSet;
  /** Ignore cached hints and ask again (SPECTRA_AI_REFRESH=true). New answers are cached. */
  refresh?: boolean;
}

/** Which Anthropic credential the environment offers besides an API key, if any. */
export function anthropicKeylessCredential(env: NodeJS.ProcessEnv): 'auth-token' | 'federation' | 'profile' | undefined {
  const str = (name: string): string | undefined => env[name]?.trim() || undefined;
  if (str('ANTHROPIC_AUTH_TOKEN')) return 'auth-token';
  if (str('ANTHROPIC_FEDERATION_RULE_ID') && str('ANTHROPIC_ORGANIZATION_ID')) return 'federation';
  if (str('ANTHROPIC_PROFILE')) return 'profile';
  return undefined;
}

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-4.1-mini',
};

/**
 * Reads AI settings from the environment. Empty values count as unset: the GitHub Action
 * passes every optional input through, so `SPECTRA_AI_PROVIDER=''` is the normal case.
 */
export function aiOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  warn: (msg: string) => void = (m) => console.error(m),
): AiOptions | undefined {
  const str = (name: string): string | undefined => env[name]?.trim() || undefined;
  const ai = str('SPECTRA_AI')?.toLowerCase();
  if (ai === 'off' || ai === 'false') return undefined;

  let provider: AiProvider | undefined;
  const explicit = str('SPECTRA_AI_PROVIDER')?.toLowerCase();
  if (explicit === 'anthropic' || explicit === 'openai') provider = explicit;
  else {
    if (explicit) warn(`spectra: unknown SPECTRA_AI_PROVIDER "${explicit}" (expected anthropic or openai); choosing from the API key set`);
    provider =
      str('ANTHROPIC_API_KEY') || anthropicKeylessCredential(env) ? 'anthropic' : str('OPENAI_API_KEY') ? 'openai' : undefined;
  }
  if (!provider) return undefined;

  const apiKey = str('SPECTRA_AI_API_KEY') ?? str(provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
  const baseUrl = str('SPECTRA_AI_BASE_URL');
  // Anthropic also works without a key: an auth token, federation, a named profile, or, when
  // the provider is chosen explicitly, the active `ant auth login` profile.
  const keyless = provider === 'anthropic' && (anthropicKeylessCredential(env) || explicit === 'anthropic');
  if (!apiKey && !baseUrl && !keyless) {
    if (explicit) warn(`spectra: SPECTRA_AI_PROVIDER is ${provider} but no API key or base URL is set; AI is off`);
    return undefined;
  }

  const num = (name: string, fallback: number, min: number): number => {
    const raw = str(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= min) return Math.floor(n);
    warn(`spectra: ignoring ${name}="${raw}" (expected a number >= ${min}); using ${fallback}`);
    return fallback;
  };
  return {
    provider,
    apiKey: apiKey ?? '',
    model: str('SPECTRA_AI_MODEL') ?? DEFAULT_MODELS[provider],
    baseUrl,
    maxClusters: num('SPECTRA_AI_MAX_CLUSTERS', 10, 0),
    maxChars: num('SPECTRA_AI_MAX_CHARS', 6000, 1),
    timeoutMs: num('SPECTRA_AI_TIMEOUT_MS', 30000, 1),
    runContext: !['off', 'false', '0'].includes(str('SPECTRA_AI_RUN_CONTEXT')?.toLowerCase() ?? ''),
    changeContext: !['off', 'false', '0'].includes(str('SPECTRA_AI_CHANGE_CONTEXT')?.toLowerCase() ?? ''),
    refresh: ['true', 'on', '1', 'yes'].includes(str('SPECTRA_AI_REFRESH')?.toLowerCase() ?? ''),
  };
}

/**
 * Bump when the prompt or the context sent with it changes in a way that should give
 * different answers: cached hints made with another version are asked again.
 */
export const PROMPT_VERSION = 2;

export const SYSTEM_PROMPT = `You are a senior test automation engineer triaging failed end-to-end tests (usually Playwright).
You get one group of failures that share the same error signature.
Explain the most likely root cause and the most useful next step for the engineer.
Be concrete and short. Never invent file names or code that is not in the input.
Reply with ONLY a JSON object, no markdown, with exactly these keys:
{"summary": string (max 25 words, what is failing),
 "likelyCause": string (max 40 words),
 "suggestedFix": string (max 60 words, actionable; may include a short code hint),
 "category": one of "locator" | "timing" | "test-data" | "environment" | "product-bug" | "assertion" | "unknown",
 "confidence": number between 0 and 1}`;

const CONTEXT_GROUPS = 5;
const CONTEXT_LINE_CHARS = 160;
// Lines in an error that name a concrete cause, beyond the signature: an element covering the
// target, a locator handler firing (e.g. a "Failed to load service worker" toast), a JS error,
// or a network failure.
const EVIDENCE = /intercepts pointer events|found locator|Failed to |TypeError|ReferenceError|SyntaxError|is not a (constructor|function)|Cannot read propert|net::ERR_|ECONNREFUSED|ENOTFOUND|status(?: code)? [45]\d\d/i;

/** The most specific line in a group's first error that the signature does not already show. */
function evidenceLine(cluster: Cluster, testsById: Map<string, TestCase>): string | undefined {
  const first = cluster.testIds.map((id) => testsById.get(id)).find((t) => t && primaryAttempt(t)?.error);
  const message = first ? (primaryAttempt(first)?.error?.message ?? '') : '';
  for (const raw of message.split('\n')) {
    const line = raw.trim().replace(/^- /, '');
    if (line && EVIDENCE.test(line) && !cluster.signature.includes(line)) return truncate(line, CONTEXT_LINE_CHARS);
  }
  return undefined;
}

/**
 * A short summary of the run's other failure groups, for the prompt of `cluster`. Groups in one
 * run often share a cause (an SDK change, a build break, a blocking toast) that only the largest
 * group's error shows; each group is otherwise explained on its own. Returns '' when there is
 * no other group. `clusters` is expected in Spectra's ranking order (largest failures first).
 */
export function buildRunContext(cluster: Cluster, clusters: Cluster[], testsById: Map<string, TestCase>): string {
  const others = clusters.filter((o) => o !== cluster);
  if (!others.length) return '';
  const failed = clusters.reduce((s, c) => s + (c.failed ?? c.testIds.length), 0);
  const flaky = clusters.reduce((s, c) => s + (c.flaky ?? 0), 0);
  const lines = others.slice(0, CONTEXT_GROUPS).map((o) => {
    const n = o.testIds.length;
    const evidence = evidenceLine(o, testsById);
    return `- ${n} test${n === 1 ? '' : 's'}${o.failed === 0 ? ' (flaky)' : ''}: ${truncate(o.signature, CONTEXT_LINE_CHARS)}` +
      (evidence ? `\n  evidence: ${evidence}` : '');
  });
  return [
    `Run context: this run has ${failed} failed and ${flaky} flaky tests in ${clusters.length} groups. The largest other groups:`,
    ...lines,
    "Groups in one run can share a root cause, such as a dependency, build or environment change. If another group's error likely explains this one, say so. If not, ignore this context.",
  ].join('\n');
}

const CHANGE_COMMITS = 8;
const CHANGE_FILE_CHARS = 1000;
// Dependency manifests and lockfiles come first in the file list: a bump there often explains
// failures that look unrelated, and a long PR could otherwise push them past the cut-off.
const MANIFEST = /(^|\/)(package\.json|[\w.-]*lock[\w.-]*\.(json|yaml|yml)|yarn\.lock|requirements[\w.-]*\.txt|pyproject\.toml|poetry\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|pom\.xml|build\.gradle(\.kts)?|composer\.(json|lock))$/i;

/**
 * A short description of the change under test, for every prompt in the run: the title, up to
 * 8 commit subjects and as many changed files as fit in about 1,000 characters (manifests and
 * lockfiles first). Returns '' when there is nothing to describe.
 */
export function buildChangeContext(changes: ChangeSet | undefined): string {
  if (!changes) return '';
  const commits = changes.commits ?? [];
  const files = [...(changes.files ?? [])].sort((a, b) => Number(MANIFEST.test(b)) - Number(MANIFEST.test(a)));
  if (!changes.title && !commits.length && !files.length) return '';
  const lines = ['Changes under test in this run:'];
  if (changes.title) lines.push(`Title: ${truncate(changes.title, CONTEXT_LINE_CHARS)}`);
  // A single commit whose subject is the title adds nothing.
  if (commits.length && !(commits.length === 1 && commits[0] === changes.title)) {
    lines.push(`Commits (${commits.length}):`, ...commits.slice(-CHANGE_COMMITS).map((c) => `- ${truncate(c, CONTEXT_LINE_CHARS)}`));
    if (commits.length > CHANGE_COMMITS) lines.push(`- ...and ${commits.length - CHANGE_COMMITS} earlier`);
  }
  if (files.length) {
    const shown: string[] = [];
    let used = 0;
    for (const f of files) {
      if (used + f.length > CHANGE_FILE_CHARS && shown.length) break;
      shown.push(f);
      used += f.length + 2;
    }
    lines.push(`Changed files (${files.length}):`, ...shown.map((f) => `- ${f}`));
    if (files.length > shown.length) lines.push(`- ...and ${files.length - shown.length} more`);
  }
  lines.push(
    'A failure can come from these changes, such as a dependency update, a UI or style change, or an edited fixture, test or sample file. ' +
      'A dependency update or a shared style change can affect any page, even one the test never imports, so it can explain this group; an unrelated feature file is not a cause just because it changed. ' +
      'If the other groups in this run point to one shared cause that also fits this group, lead with that cause rather than a change from this list. ' +
      'If none relates, ignore this list.',
  );
  return lines.join('\n');
}

export function buildPrompt(cluster: Cluster, tests: TestCase[], maxChars: number, extra: RegExp[] = [], runContext = ''): string {
  const parts: string[] = [];
  parts.push(`Error signature: ${cluster.signature}`);
  const flaky = cluster.flaky ?? 0;
  parts.push(
    `Tests affected: ${cluster.testIds.length} (${cluster.newFailures} new since the previous run` +
      (flaky ? `; ${flaky} passed on retry, so the failure is intermittent` : '') +
      ')',
  );
  const list = tests.slice(0, 10).map((t) => `- ${[t.project, t.file, ...t.titlePath].filter(Boolean).join(' > ')}`);
  parts.push(`Affected tests:\n${list.join('\n')}${tests.length > 10 ? `\n- ...and ${tests.length - 10} more` : ''}`);
  for (const [i, t] of tests.slice(0, 3).entries()) {
    // Steps come from the attempt the error belongs to: for a flaky test the last attempt passed.
    const primary = primaryAttempt(t);
    const err = primary?.error;
    const attempt = primary?.attempt ?? t.attempts[t.attempts.length - 1];
    const failedSteps = attempt ? flattenSteps(attempt.steps).filter((s) => s.error).map((s) => s.title) : [];
    const recentSteps = attempt ? flattenSteps(attempt.steps).slice(-8).map((s) => s.title) : [];
    parts.push(
      [
        `Example ${i + 1}: ${t.titlePath.join(' > ')}`,
        `Status: ${t.status === 'flaky' ? 'flaky (failed, then passed on retry)' : t.status}. ` +
          `Retries: ${t.attempts.length - 1}. History (oldest first): ${(t.history ?? []).slice(-10).map((h) => h.status).join(', ') || 'none'}`,
        err ? `Error:\n${truncate(err.message, 1500)}` : '',
        err?.snippet ? `Code snippet:\n${truncate(err.snippet, 1200)}` : '',
        failedSteps.length ? `Failed steps: ${failedSteps.join(' | ')}` : '',
        recentSteps.length ? `Last steps: ${recentSteps.join(' | ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  const body = redact(parts.join('\n\n'), extra);
  const context = runContext ? redact(runContext, extra) : '';
  // The group's own evidence comes first: the context only gets room if at least half the
  // budget is left for the body, and the body is shortened before the context is.
  if (!context || context.length + 2 > maxChars / 2) return truncate(body, maxChars);
  return `${truncate(body, maxChars - context.length - 2)}\n\n${context}`;
}

function flattenSteps(steps: { title: string; error?: string; steps: any[] }[]): { title: string; error?: string }[] {
  const out: { title: string; error?: string }[] = [];
  for (const s of steps) {
    out.push(s);
    out.push(...flattenSteps(s.steps));
  }
  return out;
}

const CATEGORIES: AiCategory[] = ['locator', 'timing', 'test-data', 'environment', 'product-bug', 'assertion', 'unknown'];

export function parseInsight(text: string, model?: string): AiInsight {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI reply contained no JSON object');
  const obj = JSON.parse(text.slice(start, end + 1));
  const str = (v: unknown, max: number) => truncate(typeof v === 'string' ? v.trim() : '', max);
  const category = CATEGORIES.includes(obj.category) ? obj.category : 'unknown';
  const confidence = Math.min(1, Math.max(0, Number(obj.confidence) || 0));
  const insight: AiInsight = {
    summary: str(obj.summary, 300),
    likelyCause: str(obj.likelyCause, 500),
    suggestedFix: str(obj.suggestedFix, 800),
    category,
    confidence,
    model,
  };
  if (!insight.summary && !insight.likelyCause) throw new Error('AI reply was missing summary and likelyCause');
  return insight;
}

/** Injectable fetch, for tests and proxies. Headers arrive as a plain object with lower-case names. */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

// Room for the JSON answer (about 300 tokens) plus the model's thinking. Thinking counts
// against max_tokens: Haiku 5.5 used up to 540 thinking tokens on a real suite, which cut
// off the answer at 700. Only tokens actually generated are billed.
export const MAX_OUTPUT_TOKENS = 1500;

/** One SDK client per options object, so a federation token is exchanged once per run. */
const clients = new WeakMap<AiOptions, Anthropic>();

let sdk: Promise<typeof import('@anthropic-ai/sdk')> | undefined;
function loadSdk(): Promise<typeof import('@anthropic-ai/sdk')> {
  sdk ??= import('@anthropic-ai/sdk').catch((e) => {
    sdk = undefined;
    throw new Error(`the Anthropic SDK (@anthropic-ai/sdk) could not be loaded: ${(e as Error)?.message ?? e}`);
  });
  return sdk;
}

async function anthropicClient(opts: AiOptions, fetchImpl?: FetchLike): Promise<Anthropic> {
  const known = fetchImpl ? undefined : clients.get(opts);
  if (known) return known;
  const { default: AnthropicClient } = await loadSdk();
  const client = new AnthropicClient({
    // An explicit key wins. Undefined lets the SDK read ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN,
    // federation or a profile, in its documented order. Empty env values count as unset.
    apiKey: opts.apiKey || undefined,
    baseURL: opts.baseUrl?.replace(/\/$/, '') || undefined,
    timeout: opts.timeoutMs,
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(fetchImpl ? { fetch: adaptFetch(fetchImpl) } : {}),
  });
  if (!fetchImpl) clients.set(opts, client);
  return client;
}

/** Lets a FetchLike stand in for the fetch the SDK expects. */
function adaptFetch(fetchImpl: FetchLike): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const res = await fetchImpl(String(input instanceof Request ? input.url : input), {
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers)),
      body: typeof init.body === 'string' ? init.body : '',
      signal: init.signal ?? undefined,
    });
    if (res instanceof Response) return res;
    return new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

export async function callModel(prompt: string, opts: AiOptions, fetchImpl?: FetchLike): Promise<string> {
  if (opts.provider === 'anthropic') {
    const client = await anthropicClient(opts, fetchImpl);
    const { APIError } = await loadSdk();
    let message: Anthropic.Message;
    try {
      message = await client.messages.create({
        model: opts.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }],
      });
    } catch (e) {
      if (e instanceof APIError) throw new Error(`Anthropic API ${e.status ?? 'error'}: ${truncate(e.message, 300)}`);
      throw e;
    }
    if (message.stop_reason === 'max_tokens') throw new Error(`AI reply was cut off at max_tokens (${MAX_OUTPUT_TOKENS})`);
    return message.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const doFetch = fetchImpl ?? (fetch as unknown as FetchLike);
  const url = `${(opts.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  const res = await doFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: opts.model,
      temperature: 0.2,
      max_tokens: MAX_OUTPUT_TOKENS,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt },
      ],
    }),
    signal,
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`OpenAI-compatible API ${res.status}: ${truncate(body, 300)}`);
  const json = JSON.parse(body);
  if (json.choices?.[0]?.finish_reason === 'length') throw new Error(`AI reply was cut off at max_tokens (${MAX_OUTPUT_TOKENS})`);
  return json.choices?.[0]?.message?.content ?? '';
}

export interface ExplainResult {
  calls: number;
  cacheHits: number;
  errors: number;
}

/**
 * A usable cached insight for this signature, or undefined. Signatures come from error
 * text, so only own keys count: "__proto__" or "constructor" must not match built-ins
 * of Object. The cache is read from history.json, so entries are checked too. An answer
 * from another model or prompt version is a miss, so changing either refreshes hints.
 */
function cachedInsight(cache: Record<string, AiInsight>, signature: string, model: string): AiInsight | undefined {
  if (!Object.prototype.hasOwnProperty.call(cache, signature)) return undefined;
  const v = cache[signature] as Partial<AiInsight> | null | undefined;
  if (!v || typeof v !== 'object') return undefined;
  if (v.model !== model || v.promptVersion !== PROMPT_VERSION) return undefined;
  if (typeof v.summary !== 'string' && typeof v.likelyCause !== 'string') return undefined;
  return {
    summary: typeof v.summary === 'string' ? v.summary : '',
    likelyCause: typeof v.likelyCause === 'string' ? v.likelyCause : '',
    suggestedFix: typeof v.suggestedFix === 'string' ? v.suggestedFix : '',
    category: CATEGORIES.includes(v.category as AiCategory) ? (v.category as AiCategory) : 'unknown',
    confidence: Math.min(1, Math.max(0, Number(v.confidence) || 0)),
    model: typeof v.model === 'string' ? v.model : undefined,
  };
}

/**
 * Adds `ai` to each cluster. Cached answers (by signature) are reused without a call.
 * Failures are recorded on the cluster as `aiError` and never thrown.
 */
export async function explainClusters(
  clusters: Cluster[],
  testsById: Map<string, TestCase>,
  opts: AiOptions,
  cache: Record<string, AiInsight>,
  fetchImpl?: FetchLike,
  log: (msg: string) => void = () => {},
): Promise<ExplainResult> {
  const result: ExplainResult = { calls: 0, cacheHits: 0, errors: 0 };
  const now = new Date().toISOString();
  // defineProperty, not `cache[key] =`: a signature such as "__proto__" must become
  // an ordinary entry, not replace the object's prototype.
  const store = (key: string, insight: AiInsight) =>
    Object.defineProperty(cache, key, { value: { ...insight, cached: undefined, promptVersion: PROMPT_VERSION, lastUsed: now }, enumerable: true, writable: true, configurable: true });
  for (const c of clusters) {
    const cached = opts.refresh ? undefined : cachedInsight(cache, c.signature, opts.model);
    if (cached) {
      c.ai = { ...cached, cached: true };
      store(c.signature, cached); // marks it recently used
      result.cacheHits++;
      continue;
    }
    if (result.calls >= opts.maxClusters) continue;
    result.calls++;
    try {
      const tests = c.testIds.map((id) => testsById.get(id)).filter((t): t is TestCase => !!t);
      const context = [
        opts.changeContext === false ? '' : buildChangeContext(opts.changes),
        opts.runContext === false ? '' : buildRunContext(c, clusters, testsById),
      ].filter(Boolean).join('\n\n');
      const text = await callModel(buildPrompt(c, tests, opts.maxChars, opts.extraRedactions, context), opts, fetchImpl);
      c.ai = parseInsight(text, opts.model);
      store(c.signature, c.ai);
    } catch (e) {
      result.errors++;
      c.aiError = truncate(String((e as Error)?.message ?? e), 300);
      log(`spectra: AI analysis skipped for "${truncate(c.title, 60)}": ${c.aiError}`);
    }
  }
  return result;
}
