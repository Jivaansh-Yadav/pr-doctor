/**
 * Check runs. GitHub accepts at most 50 annotations per request, so a review with more findings
 * creates the check with the first chunk and appends the rest with PATCH requests.
 */

import type { Annotation } from "@repo-doctor/core";
import type { GhClient, RepoRef } from "./types.js";

/**
 * Check names. One name per pass so a commit pass and a PR pass on the same SHA never overwrite each
 * other's result (the `repo-doctor / <pass>` convention).
 */
export const CHECK_NAMES = {
  commit: "repo-doctor / commit",
  pr: "repo-doctor / pr",
  scan: "repo-doctor / scan",
} as const;
export const CHECK_NAME = CHECK_NAMES.pr;
const MAX_SUMMARY_CHARS = 65_000;

export type CheckConclusion = "success" | "failure" | "neutral";

export interface PublishCheckArgs extends RepoRef {
  headSha: string;
  conclusion: CheckConclusion;
  title: string;
  summary: string;
  annotations: Annotation[][];
  name?: string;
  detailsUrl?: string;
}

function outputOf(args: PublishCheckArgs, annotations: Annotation[]) {
  return {
    title: args.title.slice(0, 255),
    summary: args.summary.slice(0, MAX_SUMMARY_CHARS),
    annotations,
  };
}

/** Create an `in_progress` check immediately so the PR shows that work has started. */
export async function startCheck(
  client: GhClient,
  args: RepoRef & { headSha: string; name?: string; output?: { title: string; summary: string } },
): Promise<number | null> {
  const response = await client.request<{ id?: number }>("POST /repos/{owner}/{repo}/check-runs", {
    owner: args.owner,
    repo: args.repo,
    name: args.name ?? CHECK_NAME,
    head_sha: args.headSha,
    status: "in_progress",
    output: args.output ?? {
      title: "Reviewing this pull request",
      summary: "repo-doctor is analyzing the added lines. This usually takes a few seconds.",
    },
  });
  return typeof response.data?.id === "number" ? response.data.id : null;
}

/** Create the completed check with the first 50 annotations, then PATCH the remaining chunks. */
export async function publishCheck(client: GhClient, args: PublishCheckArgs): Promise<number | null> {
  const name = args.name ?? CHECK_NAME;
  const [first = [], ...rest] = args.annotations;

  const created = await client.request<{ id?: number }>("POST /repos/{owner}/{repo}/check-runs", {
    owner: args.owner,
    repo: args.repo,
    name,
    head_sha: args.headSha,
    status: "completed",
    conclusion: args.conclusion,
    ...(args.detailsUrl ? { details_url: args.detailsUrl } : {}),
    output: outputOf(args, first),
  });

  const checkRunId = typeof created.data?.id === "number" ? created.data.id : null;
  if (checkRunId === null) return null;

  for (const chunk of rest) {
    await client.request("PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}", {
      owner: args.owner,
      repo: args.repo,
      check_run_id: checkRunId,
      output: outputOf(args, chunk),
    });
  }

  return checkRunId;
}

/** Finish a check that was started earlier (used on the error path). */
export async function completeCheck(
  client: GhClient,
  args: RepoRef & { checkRunId: number; conclusion: CheckConclusion; title: string; summary: string },
): Promise<void> {
  await client.request("PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}", {
    owner: args.owner,
    repo: args.repo,
    check_run_id: args.checkRunId,
    status: "completed",
    conclusion: args.conclusion,
    output: { title: args.title.slice(0, 255), summary: args.summary.slice(0, MAX_SUMMARY_CHARS) },
  });
}
