import type { CiInfo, Stats, TestCase } from './types.js';
export declare const VERSION = "0.2.0";
export declare function sha1(input: string | Buffer): string;
/** Stable test id from project, file and title path. */
export declare function testId(project: string | undefined, file: string, titlePath: string[]): string;
export declare function stripAnsi(s: string): string;
export declare function computeStats(tests: TestCase[]): Stats;
export declare function passRate(stats: Stats): number;
export declare function formatDuration(ms: number): string;
/** CI metadata from the environment (GitHub Actions today). */
export declare function detectCi(env?: NodeJS.ProcessEnv): CiInfo | undefined;
export declare function runIdFromEnv(env?: NodeJS.ProcessEnv, startedAt?: Date): string;
export declare function truncate(s: string, max: number): string;
/** File Spectra writes into every folder it creates, so it knows the folder is its own to clear. */
export declare const OUTPUT_MARKER = ".spectra-output";
/**
 * Empties `dir` (creating it if needed) and marks it as Spectra's own. Refuses, with an error,
 * a folder that is clearly not ours to delete: a filesystem root, the home folder, the current
 * folder or a parent of it, a git repository, or a folder that is not empty and was not written
 * by Spectra (no marker file, and not a report or results folder from an older version).
 * `legacy` lists files whose presence marks a folder written by a version without the marker.
 */
export declare function prepareOutputDir(dir: string, legacy?: string[], cwd?: string): string;
/** True when `child` is `parent` or inside it. */
export declare function isInside(child: string, parent: string): boolean;
/** File name for an attachment in a published report: active types get a `.txt` suffix. */
export declare function inertFileName(name: string): string;
