/** Markdown summary for the PR comment and $GITHUB_STEP_SUMMARY. */
import type { Report } from './types.js';
export declare const COMMENT_MARKER = "<!-- spectra-report -->";
/**
 * Makes text that Spectra does not control (test titles, error messages, AI hints that error
 * text can steer) inert in GitHub markdown: no links, images, headings, emphasis, HTML or table
 * breaks, and no @-mentions that would notify people. The result is one line.
 */
export declare function esc(s: string): string;
/**
 * For text inside a raw HTML block (the `<details><summary>` line). GitHub does not parse
 * markdown there, so backslash escapes would show; HTML escaping alone makes it inert.
 */
export declare function escHtml(s: string): string;
/** A fenced code block whose fence is longer than any run of backticks in the text (CommonMark). */
export declare function codeBlock(text: string): string[];
export declare function renderSummary(report: Report, opts?: {
    maxRows?: number;
}): string;
