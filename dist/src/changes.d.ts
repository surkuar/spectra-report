export interface ChangeSet {
    /** PR title, or the head commit's subject for a merge group or push. */
    title?: string;
    /** Commit subjects in the range, oldest first. */
    commits?: string[];
    /** Changed file paths. */
    files?: string[];
}
export type GitRunner = (args: string[]) => string;
/** Reads the change set from the GitHub Actions environment; undefined outside a PR, merge group or push. */
export declare function changeSetFromEnv(env?: NodeJS.ProcessEnv, git?: GitRunner): ChangeSet | undefined;
