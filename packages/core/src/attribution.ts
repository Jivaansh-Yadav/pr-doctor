/**
 * Blame, for a push.
 *
 * A commit pass scores the whole push at once — one diff, one score, one check. When it reports a
 * finding, the reader needs the commit to look at, not just the file. `attribute` answers that from
 * the per-commit diffs the worker already fetched: the earliest commit in the push whose diff added
 * the line.
 *
 * "Earliest" matters. A file edited three times in one push should point at the commit that
 * introduced the problem, so moving a line around in a later commit does not take the blame for it.
 * When the exact line is gone (a later commit shifted it), the commit that first touched the path is
 * used instead and the match is reported as `file` rather than `line`, so a caller can tell an exact
 * attribution from a hint.
 */

import type { DiffFile, Finding } from "./types.js";

export interface CommitDiff {
  sha: string;
  files: readonly DiffFile[];
}

export type AttributionMatch = "line" | "file";

export interface Attribution {
  sha: string;
  match: AttributionMatch;
}

export function attribute(
  finding: Pick<Finding, "file" | "line">,
  commits: readonly CommitDiff[],
): Attribution | null {
  let pathOnly: Attribution | null = null;

  for (const commit of commits) {
    const file = commit.files.find((candidate) => candidate.path === finding.file);
    if (file === undefined) continue;

    const exact = file.additions.find((addition) => addition.line === finding.line);
    if (exact !== undefined) return { sha: commit.sha, match: "line" };

    if (pathOnly === null && file.additions.length > 0) {
      pathOnly = { sha: commit.sha, match: "file" };
    }
  }

  return pathOnly;
}

/** Map every finding to the commit that introduced it. Findings with no match are left alone. */
export function attributeFindings(
  findings: readonly Finding[],
  commits: readonly CommitDiff[],
): Finding[] {
  return findings.map((finding) => {
    if (finding.introducedIn !== undefined) return finding;
    const match = attribute(finding, commits);
    return match === null ? finding : { ...finding, introducedIn: match.sha };
  });
}
