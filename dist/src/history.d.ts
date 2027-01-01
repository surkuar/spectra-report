import type { AiInsight, HistoryEntry, HistoryFile, Report, Status, TestCase } from './types.js';
export declare function emptyHistory(): HistoryFile;
export declare function loadHistory(file?: string): HistoryFile;
/**
 * Share of recent runs (this one included) that look flaky: the test passed only
 * on retry, or failed on a single attempt between two passing runs (a "blip").
 * A test that breaks and stays broken is a real failure, not flakiness.
 * 0 = stable, 1 = unstable every run.
 */
export declare function flakeRate(previous: HistoryEntry[], current: Status, window?: number): number;
/** Attach history, flake rate and new-failure flags to this run's tests. */
export declare function annotateWithHistory(tests: TestCase[], history: HistoryFile): void;
/**
 * Keeps the AI cache at `max` signatures, dropping the least recently used: a failure that
 * keeps coming back keeps its hint, a one-off loses it first. Entries without `lastUsed`
 * (older files) count as the oldest.
 */
export declare function boundAiCache(cache: Record<string, AiInsight>, max?: number): Record<string, AiInsight>;
/** History to persist after this run. */
export declare function nextHistory(history: HistoryFile, report: Report, maxPerTest?: number, maxRuns?: number): HistoryFile;
