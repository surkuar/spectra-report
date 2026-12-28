import { formatDuration, passRate, truncate } from './util.js';
import { failureGroups } from './cluster.js';
export const COMMENT_MARKER = '<!-- spectra-report -->';
/**
 * Makes text that Spectra does not control (test titles, error messages, AI hints that error
 * text can steer) inert in GitHub markdown: no links, images, headings, emphasis, HTML or table
 * breaks, and no @-mentions that would notify people. The result is one line.
 */
export function esc(s) {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/[\\`*_[\]()#!|~$]/g, '\\$&')
        .replace(/@/g, '@\u200b')
        .replace(/[\r\n]+/g, ' ');
}
/**
 * For text inside a raw HTML block (the `<details><summary>` line). GitHub does not parse
 * markdown there, so backslash escapes would show; HTML escaping alone makes it inert.
 */
export function escHtml(s) {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/@/g, '@\u200b')
        .replace(/[\r\n]+/g, ' ');
}
/** A fenced code block whose fence is longer than any run of backticks in the text (CommonMark). */
export function codeBlock(text) {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return [fence, text, fence];
}
function testName(t) {
    return esc(truncate(t.titlePath.join(' › '), 90)) + (t.project ? ` <sub>${esc(t.project)}</sub>` : '');
}
function link(report, hash) {
    return report.reportUrl ? `${report.reportUrl.replace(/\/?$/, '/')}#${hash}` : '';
}
export function renderSummary(report, opts = {}) {
    const max = opts.maxRows ?? 10;
    const s = report.stats;
    const ok = s.failed === 0;
    const rate = (passRate(s) * 100).toFixed(1);
    const lines = [COMMENT_MARKER];
    const name = report.run.name ? ` · ${esc(report.run.name)}` : '';
    lines.push(`## ${ok ? '✅' : '❌'} Spectra Report${name}: ${s.passed} passed, ${s.failed} failed, ${s.flaky} flaky, ${s.skipped} skipped`);
    const meta = [`**Pass rate** ${rate}%`, `**Duration** ${formatDuration(report.run.durationMs)}`];
    if (report.run.ci?.commit)
        meta.push(`**Commit** \`${report.run.ci.commit.slice(0, 7)}\``);
    if (report.reportUrl)
        meta.push(`[**Open full report →**](${report.reportUrl})`);
    lines.push(meta.join(' · '), '');
    const byId = new Map(report.tests.map((t) => [t.id, t]));
    const failed = report.tests.filter((t) => t.status === 'failed');
    const fresh = failed.filter((t) => t.isNewFailure);
    const known = failed.filter((t) => !t.isNewFailure);
    if (fresh.length) {
        lines.push(`### 🆕 New failures (${fresh.length})`, '', '| Test | Project | Likely cause |', '| --- | --- | --- |');
        for (const t of fresh.slice(0, max)) {
            const c = report.clusters.find((x) => x.id === t.clusterId);
            const cause = c?.ai?.summary ?? c?.title ?? '';
            const title = esc(truncate(t.titlePath.join(' › '), 90));
            const name = report.reportUrl ? `[${title}](${link(report, `/test/${t.id}`)})` : title;
            lines.push(`| ${name} | ${esc(t.project ?? '')} | ${esc(truncate(cause, 120))} |`);
        }
        if (fresh.length > max)
            lines.push('', `…and ${fresh.length - max} more.`);
        lines.push('');
    }
    if (known.length) {
        lines.push(`### Still failing (${known.length})`, '', known.slice(0, max).map((t) => `- ${testName(t)}`).join('\n'));
        if (known.length > max)
            lines.push(`- …and ${known.length - max} more`);
        lines.push('');
    }
    const groups = failureGroups(report.clusters);
    if (groups.length) {
        lines.push(`### Failure groups (${groups.length})`, '');
        for (const c of groups.slice(0, 5)) {
            const badge = c.ai ? ` · ${c.ai.category} · ${Math.round(c.ai.confidence * 100)}% confidence` : '';
            const n = c.failed ?? c.testIds.length;
            const alsoFlaky = c.flaky ? ` (+${c.flaky} flaky)` : '';
            lines.push(`<details><summary><b>${escHtml(truncate(c.title, 110))}</b>: ${n} failed test${n === 1 ? '' : 's'}${alsoFlaky}${badge}</summary>`, '');
            if (c.ai) {
                lines.push(`**AI hint:** ${esc(c.ai.summary)}`, '');
                lines.push(`**Likely cause:** ${esc(c.ai.likelyCause)}`, '');
                lines.push(`**Suggested fix:** ${esc(c.ai.suggestedFix)}`, '');
            }
            const examples = c.testIds.slice(0, 5).map((id) => byId.get(id)).filter((t) => !!t);
            lines.push(examples.map((t) => `- ${testName(t)}`).join('\n'));
            if (c.testIds.length > examples.length)
                lines.push(`- …and ${c.testIds.length - examples.length} more`);
            lines.push('', ...codeBlock(truncate(c.sampleError, 600)), '', '</details>', '');
        }
    }
    const flaky = report.tests.filter((t) => t.status === 'flaky');
    if (flaky.length) {
        lines.push(`### 🔁 Flaky (${flaky.length}): passed on retry`, '');
        lines.push(flaky
            .slice(0, max)
            .map((t) => {
            const c = report.clusters.find((x) => x.id === t.clusterId);
            const cause = c?.ai?.summary ?? c?.title;
            const evidence = t.flakeEvidence;
            const label = evidence?.total ? `flaky in ${evidence.unstable} of ${evidence.total} runs` : 'history sample unavailable';
            return `- ${testName(t)} (${label})${cause ? `: ${esc(truncate(cause, 120))}` : ''}`;
        })
            .join('\n'));
        if (flaky.length > max)
            lines.push(`- …and ${flaky.length - max} more`);
        lines.push('');
    }
    if (!failed.length && !flaky.length)
        lines.push('All tests passed. 🎉', '');
    lines.push(`<sub>Generated by [Spectra Report](https://github.com/surkuar/spectra-report). AI hints are suggestions, not verified diagnoses.</sub>`);
    return truncate(lines.join('\n'), 60000);
}
