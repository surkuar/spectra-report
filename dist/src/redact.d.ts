/** Masks secrets before any text leaves the runner. */
import type { TestCase } from './types.js';
export declare function redact(text: string, extra?: RegExp[]): string;
/**
 * Masks secrets in the text of a test result before it is written into a report that
 * may be published (GitHub Pages is public even for private repos). Covers error
 * messages, stacks, snippets, step titles and errors, stdout/stderr, inline text
 * attachments and annotations. Binary attachments (screenshots, videos, traces) cannot
 * be redacted. Titles and file paths are left alone: test ids are built from them.
 * Returns how many fields changed.
 */
export declare function redactTest(test: TestCase, extra?: RegExp[]): number;
