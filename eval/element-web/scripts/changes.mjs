// usage: node changes.mjs <run-id>... (run from the el/ folder; needs `gh` authenticated)
// Writes runs/<id>/changes.json: the change set the run tested, in the shape Spectra's
// change context takes ({ title, commits, files }), rebuilt from the GitHub API because a
// replay has no checkout. pull_request: the PR's commits and files (merge base...head).
// merge_group: base_sha...head_sha of the queue branch, which covers every PR in the group.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const REPO = 'element-hq/element-web';
const gh = (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 << 20 }));

for (const id of process.argv.slice(2)) {
  if (!/^\d+$/.test(id)) throw new Error(`not a run id: ${id}`);
  const run = gh(`repos/${REPO}/actions/runs/${id}`);
  let base, title;
  if (run.event === 'merge_group') {
    // gh-readonly-queue/<base branch>/pr-<n>-<base sha>
    base = /-([0-9a-f]{40})$/.exec(run.head_branch)?.[1];
    title = run.head_commit?.message?.split('\n')[0];
  } else if (run.event === 'pull_request') {
    base = run.pull_requests?.[0]?.base?.ref ?? 'develop';
    title = run.display_title;
  } else {
    console.log(`${id}: ${run.event} has no change set, skipped`);
    continue;
  }
  if (!base) throw new Error(`${id}: no base for ${run.head_branch}`);
  const cmp = gh(`repos/${REPO}/compare/${base}...${run.head_sha}`);
  const changes = {
    event: run.event,
    title,
    commits: cmp.commits.map((c) => c.commit.message.split('\n')[0]),
    files: cmp.files.map((f) => f.filename),
    filesTotal: cmp.files.length,
  };
  fs.writeFileSync(`runs/${id}/changes.json`, JSON.stringify(changes, null, 1));
  console.log(`${id}: ${run.event} commits=${changes.commits.length} files=${changes.files.length} "${title}"`);
}
