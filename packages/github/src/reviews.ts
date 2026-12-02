/**
 * Review comments with hygiene: comments from earlier runs are removed before the new review is
 * posted, so a PR does not accumulate a pile of stale suggestions. Comments that cannot be anchored
 * to the diff (GitHub 422s the whole review otherwise) are folded into the review body.
 */

import type { ReviewComment, DiffFile } from "@prdoctor/core";
import type { GhClient, PullRef } from "./types.js";

const DEFAULT_MARKER = "<!-- pr-doctor -->";
const PER_PAGE = 100;

export interface PublishReviewInput extends PullRef {
  commitId: string;
  body: string;
  comments: readonly ReviewComment[];
  /** Added lines per file, used to keep inline comments anchorable. */
  files?: readonly DiffFile[];
  marker?: string;
}

export interface PublishReviewResult {
  posted: number;
  foldedIntoBody: number;
  notes: string[];
}

interface ReviewCommentPayload {
  id?: number;
  body?: string;
}

interface ReviewPayload {
  id?: number;
  body?: string;
  state?: string;
}

function summarize(comment: ReviewComment): string {
  const text = comment.body
    .replace(DEFAULT_MARKER, "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("<!--"));
  return `${comment.path}:${comment.line} — ${(text ?? "see the check summary").replace(/\*\*/g, "").slice(0, 180)}`;
}

function addedLines(files: readonly DiffFile[] | undefined): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const file of files ?? []) {
    map.set(file.path, new Set(file.additions.map((addition) => addition.line)));
  }
  return map;
}

/** Delete our previous inline comments and dismiss our previous reviews. */
async function cleanupStale(
  client: GhClient,
  args: PullRef & { marker: string },
  notes: string[],
): Promise<void> {
  const comments = await client.request<unknown[]>("GET /repos/{owner}/{repo}/pulls/{pull_number}/comments", {
    owner: args.owner,
    repo: args.repo,
    pull_number: args.pullNumber,
    per_page: PER_PAGE,
  });

  if (comments.status >= 400) throw new Error(`listing review comments failed (${comments.status})`);

  for (const entry of Array.isArray(comments.data) ? comments.data : []) {
    const comment = entry as ReviewCommentPayload;
    if (typeof comment.id !== "number" || !comment.body?.includes(args.marker)) continue;
    try {
      await client.request("DELETE /repos/{owner}/{repo}/pulls/comments/{comment_id}", {
        owner: args.owner,
        repo: args.repo,
        comment_id: comment.id,
      });
    } catch {
      notes.push("Could not remove an earlier inline comment.");
    }
  }

  const reviews = await client.request<unknown[]>("GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
    owner: args.owner,
    repo: args.repo,
    pull_number: args.pullNumber,
    per_page: PER_PAGE,
  });

  if (reviews.status >= 400) throw new Error(`listing reviews failed (${reviews.status})`);

  for (const entry of Array.isArray(reviews.data) ? reviews.data : []) {
    const review = entry as ReviewPayload;
    if (typeof review.id !== "number") continue;
    if (!review.body?.includes(args.marker)) continue;
    if (review.state === "DISMISSED" || review.state === "PENDING") continue;
    try {
      await client.request(
        "PUT /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/dismissals",
        {
          owner: args.owner,
          repo: args.repo,
          pull_number: args.pullNumber,
          review_id: review.id,
          message: "Superseded by a newer PR Doctor review.",
          event: "DISMISS",
        },
      );
    } catch {
      notes.push("Could not dismiss an earlier review.");
    }
  }
}

export async function publishReview(
  client: GhClient,
  input: PublishReviewInput,
): Promise<PublishReviewResult> {
  const notes: string[] = [];
  const marker = input.marker ?? DEFAULT_MARKER;

  try {
    await cleanupStale(client, { ...input, marker }, notes);
  } catch {
    notes.push("Could not read earlier reviews; continuing with a fresh review.");
  }

  const anchorable = addedLines(input.files);
  const inline = input.files
    ? input.comments.filter((comment) => anchorable.get(comment.path)?.has(comment.line) === true)
    : input.comments;
  const folded = input.comments.filter((comment) => !inline.includes(comment));

  let body = input.body.includes(marker) ? input.body : `${marker}\n${input.body}`;
  if (folded.length > 0) {
    body += `\n\n### Findings that could not be placed inline\n\n${folded.map((c) => `- ${summarize(c)}`).join("\n")}`;
  }

  const payload = {
    owner: input.owner,
    repo: input.repo,
    pull_number: input.pullNumber,
    commit_id: input.commitId,
    body,
    event: "COMMENT",
    comments: inline,
  };

  const response = await client.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", payload);

  if (response.status === 422 && inline.length > 0) {
    notes.push("Inline comments could not be anchored to the diff; they were folded into the review body.");
    const all = input.comments.map((c) => `- ${summarize(c)}`).join("\n");
    await client.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
      ...payload,
      body: `${body}\n\n### Findings\n\n${all}`,
      comments: [],
    });
    return { posted: 0, foldedIntoBody: input.comments.length, notes };
  }

  return { posted: inline.length, foldedIntoBody: folded.length, notes };
}

/** Reply to a slash command with a plain PR comment. */
export async function postIssueComment(
  client: GhClient,
  args: PullRef & { body: string },
): Promise<boolean> {
  const response = await client.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
    owner: args.owner,
    repo: args.repo,
    issue_number: args.pullNumber,
    body: args.body,
  });
  return response.status >= 200 && response.status < 300;
}
