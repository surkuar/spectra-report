/**
 * The change set a CI run tested: the PR title, commit subjects and changed files. Failures
 * caused by the change under test (a dependency bump, a UI change, an edited fixture) are hard
 * to explain from the error alone, so the AI prompt can carry this list.
 *
 * GitHub Actions only, for now: the title and commit range come from the event payload
 * ($GITHUB_EVENT_PATH), the commits and files from `git` in the checkout. With a shallow
 * checkout (actions/checkout's default `fetch-depth: 1`) git cannot see the range, so only
 * the title is used; `fetch-depth: 0` gives the full list.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

export interface ChangeSet {
  /** PR title, or the head commit's subject for a merge group or push. */
  title?: string;
  /** Commit subjects in the range, oldest first. */
  commits?: string[];
  /** Changed file paths. */
  files?: string[];
}

export type GitRunner = (args: string[]) => string;

const runGit: GitRunner = (args) =>
  execFileSync('git', args, { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20 });

const SHA = /^[0-9a-f]{7,64}$/i;

/** Reads the change set from the GitHub Actions environment; undefined outside a PR, merge group or push. */
export function changeSetFromEnv(env: NodeJS.ProcessEnv = process.env, git: GitRunner = runGit): ChangeSet | undefined {
  if (env.GITHUB_ACTIONS !== 'true' || !env.GITHUB_EVENT_PATH) return undefined;
  let event: any;
  try {
    event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  } catch {
    return undefined;
  }
  let title: string | undefined, base: string | undefined, head: string | undefined;
  if (event?.pull_request) {
    title = event.pull_request.title;
    base = event.pull_request.base?.sha;
    head = event.pull_request.head?.sha;
  } else if (event?.merge_group) {
    title = event.merge_group.head_commit?.message;
    base = event.merge_group.base_sha;
    head = event.merge_group.head_sha;
  } else if (event?.head_commit) {
    title = event.head_commit.message;
    base = event.before;
    head = event.after;
  } else return undefined;
  title = typeof title === 'string' ? title.split('\n')[0].trim() || undefined : undefined;

  const set: ChangeSet = { title };
  // Only commit ids from the payload reach git, never refs or other text, and no shell is used.
  if (typeof base === 'string' && typeof head === 'string' && SHA.test(base) && SHA.test(head) && !/^0+$/.test(base)) {
    const lines = (out: string) => out.split('\n').map((l) => l.trim()).filter(Boolean);
    try {
      // Three dots: changes on head since the merge base, as GitHub's "Files changed" shows them.
      set.files = lines(git(['diff', '--name-only', `${base}...${head}`]));
      set.commits = lines(git(['log', '--reverse', '--format=%s', `${base}..${head}`]));
    } catch {
      // Shallow clone or missing objects: keep the title alone.
      set.files = undefined;
      set.commits = undefined;
    }
  }
  return set.title || set.files?.length || set.commits?.length ? set : undefined;
}
