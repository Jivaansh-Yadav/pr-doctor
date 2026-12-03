/**
 * `push` routing. Pure, like the webhook decision for pull requests: a verified payload becomes a
 * job, and every branch (new branch, force push, deletion, tag, huge push) is unit-testable.
 *
 * The job carries what the worker cannot re-derive cheaply later — the commit list and the refs —
 * but nothing it could be tricked by: the worker re-reads `before` for config and re-reads the ref
 * before publishing, so a stale or forged payload cannot loosen a rule or overwrite a newer result.
 */

import { z } from "zod";
import type { PushJob } from "./jobs.js";

const ZERO = /^0+$/;

const accountSchema = z
  .object({
    login: z.string().optional(),
    name: z.string().optional(),
    username: z.string().nullish(),
    email: z.string().nullish(),
  })
  .passthrough();

const commitSchema = z
  .object({
    id: z.string(),
    message: z.string().default(""),
    author: accountSchema.nullish(),
    committer: accountSchema.nullish(),
    timestamp: z.string().optional(),
    added: z.array(z.string()).optional(),
    removed: z.array(z.string()).optional(),
    modified: z.array(z.string()).optional(),
  })
  .passthrough();

const pushEventSchema = z
  .object({
    ref: z.string(),
    before: z.string(),
    after: z.string(),
    created: z.boolean().optional(),
    deleted: z.boolean().optional(),
    forced: z.boolean().optional(),
    repository: z
      .object({
        id: z.number(),
        name: z.string(),
        full_name: z.string(),
        default_branch: z.string().optional(),
        owner: z.object({ login: z.string() }).passthrough(),
      })
      .passthrough(),
    installation: z.object({ id: z.number() }).passthrough(),
    commits: z.array(commitSchema).default([]),
    // GitHub truncates `commits` (at most 20) but always reports how many the push really carried.
    size: z.number().optional(),
    distinct_size: z.number().optional(),
  })
  .passthrough();

export type PushDecision =
  | { kind: "ignored"; reason: string }
  | { kind: "commit"; job: PushJob }
  | { kind: "invalid"; reason: string };

export interface PushOptions {
  /** How many commits are analyzed individually. The rest are only covered by the aggregate diff. */
  maxCommits?: number;
  /** Analyze tag pushes too. Off by default: a tag rarely adds code a branch pass has not seen. */
  analyzeTags?: boolean;
}

export const MAX_ANALYZED_COMMITS = 20;

function loginOf(account: z.infer<typeof accountSchema> | null | undefined): string | null {
  if (!account) return null;
  return account.login ?? account.username ?? account.name ?? null;
}

function pathsOf(commit: z.infer<typeof commitSchema>): string[] {
  return [...(commit.added ?? []), ...(commit.modified ?? []), ...(commit.removed ?? [])];
}

export function decidePush(payload: unknown, deliveryId: string, options: PushOptions = {}): PushDecision {
  const parsed = pushEventSchema.safeParse(payload);
  if (!parsed.success) return { kind: "invalid", reason: "push payload did not match the schema" };

  const data = parsed.data;
  const maxCommits = options.maxCommits ?? MAX_ANALYZED_COMMITS;

  if (data.deleted === true || ZERO.test(data.after)) {
    return { kind: "ignored", reason: `push deleted ${data.ref}; there is nothing to analyze` };
  }
  if (!data.ref.startsWith("refs/heads/")) {
    if (data.ref.startsWith("refs/tags/") && options.analyzeTags !== true) {
      return { kind: "ignored", reason: "tag pushes are not analyzed: a tag repeats commits a branch pass already saw" };
    }
    if (!data.ref.startsWith("refs/tags/")) {
      return { kind: "ignored", reason: `${data.ref} is not a branch` };
    }
  }

  const branch = data.ref.replace(/^refs\/(?:heads|tags)\//, "");
  const created = data.created === true || ZERO.test(data.before);

  // A push with no commits carries no diff of its own (a rewind, a re-point). The aggregate compare
  // would be empty too, so there is nothing an honest pass could report.
  if (data.commits.length === 0) {
    return { kind: "ignored", reason: `push to ${branch} contained no commits` };
  }

  // GitHub lists commits oldest first and truncates the array at twenty, so the count has to come
  // from `size`, not from the array length. Keep the newest ones for per-commit analysis: they are
  // the ones that introduced the code a reviewer is looking at, and the aggregate compare still
  // covers the older ones.
  const total = Math.max(data.size ?? data.commits.length, data.commits.length);
  const analyzed = data.commits.slice(-maxCommits);
  const commits = analyzed.map((commit) => ({
    id: commit.id,
    message: commit.message,
    author: loginOf(commit.author),
    committer: loginOf(commit.committer),
    ...(commit.timestamp === undefined ? {} : { timestamp: commit.timestamp }),
    paths: pathsOf(commit),
  }));

  return {
    kind: "commit",
    job: {
      kind: "push",
      installationId: data.installation.id,
      repositoryId: data.repository.id,
      owner: data.repository.owner.login,
      repo: data.repository.name,
      ref: data.ref,
      branch,
      before: created ? null : data.before,
      after: data.after,
      created,
      forced: data.forced === true,
      commits,
      omittedCommits: total - commits.length,
      defaultBranch: data.repository.default_branch ?? null,
      deliveryId,
    },
  };
}
