import type { AiInsight, Cluster, TestCase } from './types.js';
import type { ChangeSet } from './changes.js';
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
export declare function anthropicKeylessCredential(env: NodeJS.ProcessEnv): 'auth-token' | 'federation' | 'profile' | undefined;
export declare const DEFAULT_MODELS: Record<AiProvider, string>;
/**
 * Reads AI settings from the environment. Empty values count as unset: the GitHub Action
 * passes every optional input through, so `SPECTRA_AI_PROVIDER=''` is the normal case.
 */
export declare function aiOptionsFromEnv(env?: NodeJS.ProcessEnv, warn?: (msg: string) => void): AiOptions | undefined;
/**
 * Bump when the prompt or the context sent with it changes in a way that should give
 * different answers: cached hints made with another version are asked again.
 */
export declare const PROMPT_VERSION = 2;
export declare const SYSTEM_PROMPT = "You are a senior test automation engineer triaging failed end-to-end tests (usually Playwright).\nYou get one group of failures that share the same error signature.\nExplain the most likely root cause and the most useful next step for the engineer.\nBe concrete and short. Never invent file names or code that is not in the input.\nReply with ONLY a JSON object, no markdown, with exactly these keys:\n{\"summary\": string (max 25 words, what is failing),\n \"likelyCause\": string (max 40 words),\n \"suggestedFix\": string (max 60 words, actionable; may include a short code hint),\n \"category\": one of \"locator\" | \"timing\" | \"test-data\" | \"environment\" | \"product-bug\" | \"assertion\" | \"unknown\",\n \"confidence\": number between 0 and 1}";
/**
 * A short summary of the run's other failure groups, for the prompt of `cluster`. Groups in one
 * run often share a cause (an SDK change, a build break, a blocking toast) that only the largest
 * group's error shows; each group is otherwise explained on its own. Returns '' when there is
 * no other group. `clusters` is expected in Spectra's ranking order (largest failures first).
 */
export declare function buildRunContext(cluster: Cluster, clusters: Cluster[], testsById: Map<string, TestCase>): string;
/**
 * A short description of the change under test, for every prompt in the run: the title, up to
 * 8 commit subjects and as many changed files as fit in about 1,000 characters (manifests and
 * lockfiles first). Returns '' when there is nothing to describe.
 */
export declare function buildChangeContext(changes: ChangeSet | undefined): string;
export declare function buildPrompt(cluster: Cluster, tests: TestCase[], maxChars: number, extra?: RegExp[], runContext?: string): string;
export declare function parseInsight(text: string, model?: string): AiInsight;
/** Injectable fetch, for tests and proxies. Headers arrive as a plain object with lower-case names. */
export type FetchLike = (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
}) => Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
}>;
export declare const MAX_OUTPUT_TOKENS = 1500;
export declare function callModel(prompt: string, opts: AiOptions, fetchImpl?: FetchLike): Promise<string>;
export interface ExplainResult {
    calls: number;
    cacheHits: number;
    errors: number;
}
/**
 * Adds `ai` to each cluster. Cached answers (by signature) are reused without a call.
 * Failures are recorded on the cluster as `aiError` and never thrown.
 */
export declare function explainClusters(clusters: Cluster[], testsById: Map<string, TestCase>, opts: AiOptions, cache: Record<string, AiInsight>, fetchImpl?: FetchLike, log?: (msg: string) => void): Promise<ExplainResult>;
