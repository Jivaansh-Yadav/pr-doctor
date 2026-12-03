/**
 * What a scan leaves behind: an issue a maintainer will see, a badge a README can embed, and a job
 * summary for the person who just clicked "Run workflow".
 *
 * The check run says what is wrong; these say whether the repository is getting better, which is a
 * question only a series of scans can answer. The series lives in the issue body — the Action has no
 * database between runs, and inventing one for a trend arrow would mean a second service to run,
 * pay for and lose.
 *
 * Every step here is best-effort. A scanner whose job fails because it could not file its own report
 * has punished the repository for a permissions mistake in the caller's workflow.
 */

import * as core from "@actions/core";
import {
  HEALTH_MARKER,
  parseHealthSnapshot,
  renderBadge,
  renderHealthReport,
  snapshotOf,
  type HealthSnapshot,
  type PassResult,
} from "@repo-doctor/core";
import {
  ISSUE_LABEL,
  listIssuesByLabel,
  upsertIssue,
  writeFileToBranch,
  type GhClient,
} from "@repo-doctor/github";

export const BADGE_BRANCH = "repo-doctor-data";
export const BADGE_PATH = "repo-doctor-badge.json";

export interface HealthTarget {
  client: GhClient;
  owner: string;
  repo: string;
  result: PassResult;
  notes: readonly string[];
  headSha: string;
  /** From `passes.scheduled.openIssue`. */
  openIssue: boolean;
  /** From `passes.scheduled.badge`. */
  badge: boolean;
  runUrl?: string;
  now?: Date;
}

/** The report without its hidden marker: the marker means something to the next scan, not to a reader. */
export function visibleReport(body: string): string {
  return body
    .split("\n")
    .filter((line) => !line.includes(HEALTH_MARKER))
    .join("\n")
    .trim();
}

async function previousSnapshot(target: HealthTarget): Promise<HealthSnapshot | null> {
  const issues = await listIssuesByLabel(target.client, {
    owner: target.owner,
    repo: target.repo,
    label: ISSUE_LABEL,
  });
  for (const issue of issues) {
    if (!issue.body.includes(HEALTH_MARKER)) continue;
    return parseHealthSnapshot(issue.body);
  }
  return null;
}

async function isPublic(target: HealthTarget): Promise<boolean> {
  const response = await target.client.request<{ private?: boolean }>("GET /repos/{owner}/{repo}", {
    owner: target.owner,
    repo: target.repo,
  });
  return response.data?.private === false;
}

/**
 * Publishes the health report and returns the notes to add to the check summary. Never throws: a
 * failure becomes a note saying which permission is missing.
 */
export async function publishHealth(target: HealthTarget): Promise<string[]> {
  const notes: string[] = [];
  if (target.result.findings.length === 0 && target.result.ran.length === 0) return notes;

  let previous: HealthSnapshot | null = null;
  try {
    previous = await previousSnapshot(target);
  } catch (error) {
    notes.push(
      `The previous scan could not be read, so this report has no trend: ${message(error)}`,
    );
  }

  const snapshot = snapshotOf({
    score: target.result.score,
    conclusion: target.result.conclusion,
    findings: target.result.findings,
    headSha: target.headSha,
    at: target.now ?? new Date(),
  });
  const report = renderHealthReport({
    snapshot,
    findings: target.result.findings,
    previous,
    notes: target.notes,
    ...(target.runUrl === undefined ? {} : { runUrl: target.runUrl }),
  });

  await writeJobSummary(visibleReport(report.body), notes);

  if (target.openIssue) {
    try {
      const outcome = await upsertIssue(target.client, {
        owner: target.owner,
        repo: target.repo,
        label: ISSUE_LABEL,
        title: report.title,
        body: report.body,
        needle: HEALTH_MARKER,
      });
      if (outcome.number === null) {
        notes.push(
          "The health report issue could not be written — check that the job has `issues: write`.",
        );
      } else {
        core.setOutput("health-issue", String(outcome.number));
      }
      if (outcome.closed.length > 0) {
        notes.push(
          `Closed ${outcome.closed.length} duplicate health report${outcome.closed.length === 1 ? "" : "s"} (#${outcome.closed.join(", #")}).`,
        );
      }
      core.info(
        `repo-doctor: ${outcome.created ? "opened" : "updated"} the health report (#${outcome.number ?? "?"})`,
      );
    } catch (error) {
      notes.push(
        `The health report issue could not be written — grant \`issues: write\` to file it: ${message(error)}`,
      );
    }
  }

  if (target.badge) await publishBadge(target, snapshot, notes);

  return notes;
}

async function publishBadge(
  target: HealthTarget,
  snapshot: HealthSnapshot,
  notes: string[],
): Promise<void> {
  try {
    if (!(await isPublic(target))) {
      notes.push("The badge is only published for public repositories; this one is private.");
      return;
    }
    const outcome = await writeFileToBranch(target.client, {
      owner: target.owner,
      repo: target.repo,
      branch: BADGE_BRANCH,
      path: BADGE_PATH,
      content: renderBadge(snapshot.score),
      message: `chore: repo-doctor badge ${snapshot.score}/100`,
    });
    const url = `https://raw.githubusercontent.com/${target.owner}/${target.repo}/${BADGE_BRANCH}/${BADGE_PATH}`;
    core.setOutput("badge", url);
    core.info(`repo-doctor: badge ${outcome.changed ? "updated" : "unchanged"} at ${url}`);
  } catch (error) {
    notes.push(
      `The badge could not be published — grant \`contents: write\` to update it: ${message(error)}`,
    );
  }
}

async function writeJobSummary(markdown: string, notes: string[]): Promise<void> {
  // The variable is set by every Actions job. Without it the Action is being used as a library, and
  // there is no summary to write rather than a summary that failed.
  if (process.env.GITHUB_STEP_SUMMARY === undefined) return;
  try {
    await core.summary.addRaw(markdown).addEOL().write();
  } catch (error) {
    notes.push(`The job summary could not be written: ${message(error)}`);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
