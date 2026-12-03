/**
 * Commit and compare reads for the commit pass.
 *
 * The compare endpoint answers "what did this push change?" in one request and is the diff a push is
 * scored on. The commit endpoint answers "which commit changed this line?" and is only used for
 * attribution, so it is fetched per commit and capped. Both share the pull request file parser: a
 * diff is a diff, and a rule must see the same `DiffFile` whichever host produced it.
 *
 * Writes (commit comments, issues) live here too: they are about a commit or a repository rather
 * than about a pull request, and keeping the routes next to the reads that feed them makes the
 * permission surface easy to audit.
 */

import { z } from "zod";
import { parsePatch, type DiffFile } from "@repo-doctor/core";
import type { GhClient, RepoRef } from "./types.js";

/** GitHub caps the compare endpoint's file list. Past this, the pass says so and scores what it saw. */
export const MAX_COMPARE_FILES = 300;

const fileSchema = z
  .object({
    filename: z.string(),
    status: z.string().optional(),
    patch: z.string().optional(),
    additions: z.number().optional(),
    deletions: z.number().optional(),
  })
  .passthrough();

const commitSchema = z
  .object({
    sha: z.string(),
    commit: z
      .object({
        message: z.string().optional(),
        author: z
          .object({ name: z.string().optional(), email: z.string().optional(), date: z.string().optional() })
          .passthrough()
          .nullish(),
        committer: z
          .object({ name: z.string().optional(), email: z.string().optional(), date: z.string().optional() })
          .passthrough()
          .nullish(),
      })
      .passthrough()
      .optional(),
    author: z.object({ login: z.string() }).passthrough().nullish(),
    committer: z.object({ login: z.string() }).passthrough().nullish(),
    parents: z.array(z.object({ sha: z.string() }).passthrough()).optional(),
  })
  .passthrough();

export interface CommitSummary {
  sha: string;
  message: string;
  /** GitHub login when the author has an account, otherwise the commit's display name. */
  author: string | null;
  committer: string | null;
  parents: string[];
  date?: string;
}

export interface CompareResult {
  files: DiffFile[];
  commits: CommitSummary[];
  notes: string[];
}

export interface CommitDetail {
  commit: CommitSummary;
  files: DiffFile[];
  notes: string[];
}

function toCommit(entry: z.infer<typeof commitSchema>): CommitSummary {
  const author = entry.author?.login ?? entry.commit?.author?.name ?? null;
  const committer = entry.committer?.login ?? entry.commit?.committer?.name ?? null;
  const date = entry.commit?.author?.date ?? entry.commit?.committer?.date;
  return {
    sha: entry.sha,
    message: entry.commit?.message ?? "",
    author,
    committer,
    parents: (entry.parents ?? []).map((parent) => parent.sha),
    ...(date === undefined ? {} : { date }),
  };
}

function toFiles(entries: readonly z.infer<typeof fileSchema>[]): { files: DiffFile[]; skipped: number } {
  const files: DiffFile[] = [];
  let skipped = 0;
  for (const entry of entries) {
    if (files.length >= MAX_COMPARE_FILES) break;
    if (entry.patch === undefined) {
      skipped += 1;
      continue;
    }
    files.push(parsePatch(entry.filename, entry.status, entry.patch));
  }
  return { files, skipped };
}

function skippedNote(skipped: number): string | null {
  if (skipped === 0) return null;
  return `${skipped} file${skipped === 1 ? "" : "s"} had no diff to review (binary, generated, or too large).`;
}

/**
 * `before...after` — everything the push added, in one diff. A three-dot compare against the merge
 * base would be wrong for a push: the pass scores what arrived on this ref, not what diverged from
 * somewhere else. GitHub's compare of two commits of the same branch is that diff.
 */
export async function getCompare(
  client: GhClient,
  args: RepoRef & { before: string; after: string },
): Promise<CompareResult> {
  const response = await client.request<unknown>(
    "GET /repos/{owner}/{repo}/compare/{basehead}",
    { owner: args.owner, repo: args.repo, basehead: `${args.before}...${args.after}`, per_page: 100 },
  );

  const parsed = z
    .object({
      files: z.array(fileSchema).optional(),
      commits: z.array(commitSchema).optional(),
      total_commits: z.number().optional(),
    })
    .passthrough()
    .safeParse(response.data);

  if (!parsed.success) {
    return { files: [], commits: [], notes: ["The compare between the two commits could not be read."] };
  }

  const entries = parsed.data.files ?? [];
  const { files, skipped } = toFiles(entries);
  const notes: string[] = [];
  const skip = skippedNote(skipped);
  if (skip !== null) notes.push(skip);
  if (entries.length >= MAX_COMPARE_FILES) {
    notes.push(`Only the first ${MAX_COMPARE_FILES} changed files were reviewed.`);
  }

  return {
    files,
    commits: (parsed.data.commits ?? []).map(toCommit),
    notes,
  };
}

/** One commit's diff. Used for attribution, and for every commit of a new branch (no compare base). */
export async function getCommitDetail(
  client: GhClient,
  args: RepoRef & { sha: string },
): Promise<CommitDetail> {
  const response = await client.request<unknown>("GET /repos/{owner}/{repo}/commits/{ref}", {
    owner: args.owner,
    repo: args.repo,
    ref: args.sha,
  });

  const parsed = z
    .object({ files: z.array(fileSchema).optional() })
    .passthrough()
    .merge(commitSchema)
    .safeParse(response.data);

  if (!parsed.success) {
    return {
      commit: { sha: args.sha, message: "", author: null, committer: null, parents: [] },
      files: [],
      notes: [`Commit ${args.sha.slice(0, 7)} could not be read.`],
    };
  }

  const { files, skipped } = toFiles(parsed.data.files ?? []);
  const notes: string[] = [];
  const note = skippedNote(skipped);
  if (note !== null) notes.push(note);
  return { commit: toCommit(parsed.data), files, notes };
}

/** The sha a ref points at right now. `null` when the ref is gone (branch deleted mid-review). */
export async function getRefSha(client: GhClient, args: RepoRef & { ref: string }): Promise<string | null> {
  const response = await client.request<unknown>("GET /repos/{owner}/{repo}/git/ref/{ref}", {
    owner: args.owner,
    repo: args.repo,
    ref: args.ref,
  });
  if (response.status === 404) return null;
  const parsed = z.object({ object: z.object({ sha: z.string() }).passthrough() }).passthrough().safeParse(response.data);
  return parsed.success ? parsed.data.object.sha : null;
}

/** A comment on a commit. The commit pass uses it for critical findings on the default branch. */
export async function createCommitComment(
  client: GhClient,
  args: RepoRef & { commitSha: string; body: string },
): Promise<boolean> {
  const response = await client.request<{ id?: number }>(
    "POST /repos/{owner}/{repo}/commits/{commit_sha}/comments",
    { owner: args.owner, repo: args.repo, commit_sha: args.commitSha, body: args.body },
  );
  return typeof response.data?.id === "number";
}

export interface IssueSummary {
  number: number;
  title: string;
  body: string;
  state: string;
}

/** Open issues carrying a label. Used to find the one health issue before opening a second. */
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

  const schema = z
    .object({
      number: z.number(),
      title: z.string(),
      body: z.string().nullish(),
      state: z.string(),
      pull_request: z.unknown().optional(),
    })
    .passthrough();

  const issues: IssueSummary[] = [];
  for (const entry of response.data) {
    const parsed = schema.safeParse(entry);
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
  args: RepoRef & { issueNumber: number; body: string },
): Promise<boolean> {
  const response = await client.request<{ number?: number }>("PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
    owner: args.owner,
    repo: args.repo,
    issue_number: args.issueNumber,
    body: args.body,
  });
  return typeof response.data?.number === "number";
}
