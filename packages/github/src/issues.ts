/**
 * Issues: the one place repo-doctor writes a durable report.
 *
 * Two features need one: the commit pass opens an issue for critical findings on the default
 * branch, and the scheduled pass keeps a single "Repo Health Report" up to date. Both must find
 * their issue before writing, or a weekly cron leaves one issue per week behind, so the lookup
 * lives here rather than in each caller.
 */

import { z } from "zod";
import type { GhClient, RepoRef } from "./types.js";

/** The label every repo-doctor issue carries, so a maintainer can filter or mute them in one click. */
export const ISSUE_LABEL = "repo-doctor";

const issueSchema = z
  .object({
    number: z.number(),
    title: z.string(),
    body: z.string().nullish(),
    state: z.string(),
    pull_request: z.unknown().optional(),
  })
  .passthrough();

export interface IssueSummary {
  number: number;
  title: string;
  body: string;
  state: string;
}

/**
 * Open issues carrying a label. Used to find the issue that already reports something before
 * opening a second one.
 */
export async function listIssuesByLabel(
  client: GhClient,
  args: RepoRef & { label: string; state?: "open" | "closed" | "all" },
): Promise<IssueSummary[]> {
  const response = await client.request<unknown[]>("GET /repos/{owner}/{repo}/issues", {
    owner: args.owner,
    repo: args.repo,
    labels: args.label,
    state: args.state ?? "open",
    per_page: 100,
  });
  if (response.status !== 200 || !Array.isArray(response.data)) return [];

  const issues: IssueSummary[] = [];
  for (const entry of response.data) {
    const parsed = issueSchema.safeParse(entry);
    if (!parsed.success) continue;
    // The issues endpoint returns pull requests too; they are not ours to reuse.
    if (parsed.data.pull_request !== undefined) continue;
    issues.push({
      number: parsed.data.number,
      title: parsed.data.title,
      body: parsed.data.body ?? "",
      state: parsed.data.state,
    });
  }
  return issues;
}

export async function createIssue(
  client: GhClient,
  args: RepoRef & { title: string; body: string; labels: string[] },
): Promise<number | null> {
  const response = await client.request<{ number?: number }>("POST /repos/{owner}/{repo}/issues", {
    owner: args.owner,
    repo: args.repo,
    title: args.title,
    body: args.body,
    labels: args.labels,
  });
  return typeof response.data?.number === "number" ? response.data.number : null;
}

export async function updateIssue(
  client: GhClient,
  args: RepoRef & {
    issueNumber: number;
    body?: string;
    title?: string;
    state?: "open" | "closed";
  },
): Promise<boolean> {
  const response = await client.request<{ number?: number }>(
    "PATCH /repos/{owner}/{repo}/issues/{issue_number}",
    {
      owner: args.owner,
      repo: args.repo,
      issue_number: args.issueNumber,
      ...(args.body === undefined ? {} : { body: args.body }),
      ...(args.title === undefined ? {} : { title: args.title }),
      ...(args.state === undefined ? {} : { state: args.state }),
    },
  );
  return typeof response.data?.number === "number";
}

export interface UpsertResult {
  /** The issue that now carries the report, or `null` when the create call failed. */
  number: number | null;
  created: boolean;
  /** Numbers of duplicates that were closed because they repeated the same report. */
  closed: number[];
}

/**
 * Create the issue, or rewrite the open one that already speaks for this marker.
 *
 * `needle` is the hidden identity marker the caller puts in the body (`<!-- repo-doctor:health -->`).
 * The label alone is not enough: a repository can hold the critical-findings issue and the health
 * report at once, and both carry it.
 *
 * Duplicates are closed rather than left alone. A run that crashed after creating an issue, a
 * renamed marker, or a maintainer who reopened a copy can all leave a second one behind, and a
 * weekly cron would then keep two reports diverging forever.
 */
export async function upsertIssue(
  client: GhClient,
  args: RepoRef & { label: string; title: string; body: string; needle: string },
): Promise<UpsertResult> {
  const open = await listIssuesByLabel(client, {
    owner: args.owner,
    repo: args.repo,
    label: args.label,
  });
  const matches = open.filter((issue) => issue.body.includes(args.needle));
  const [existing, ...duplicates] = matches.sort((a, b) => a.number - b.number);

  const closed: number[] = [];
  for (const duplicate of duplicates) {
    const done = await updateIssue(client, {
      owner: args.owner,
      repo: args.repo,
      issueNumber: duplicate.number,
      state: "closed",
    });
    if (done) closed.push(duplicate.number);
  }

  if (existing === undefined) {
    const number = await createIssue(client, {
      owner: args.owner,
      repo: args.repo,
      title: args.title,
      body: args.body,
      labels: [args.label],
    });
    return { number, created: true, closed };
  }

  // The title carries the score, so it changes on every run that moves the number.
  await updateIssue(client, {
    owner: args.owner,
    repo: args.repo,
    issueNumber: existing.number,
    title: args.title,
    body: args.body,
  });
  return { number: existing.number, created: false, closed };
}
