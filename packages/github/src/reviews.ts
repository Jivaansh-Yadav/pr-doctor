/**
 * Review comments with hygiene: comments from earlier runs are removed before the new review is
 * posted, so a PR does not accumulate a pile of stale suggestions. Comments that cannot be anchored
 * to the diff (GitHub 422s the whole review otherwise) are folded into the review body. A pull
 * request that stays clean does not collect one identical review per push: the earlier passing
 * review stands and the check run carries the verdict.
 */

import type { ReviewComment, DiffFile } from "@repo-doctor/core";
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

interface PreviousArtifacts {
  commentIds: number[];
  reviewIds: number[];
}

const MAX_PAGES = 10;

/** Every page of a list endpoint, so a long pull request does not hide our own old comments. */
async function listAll(
  client: GhClient,
  route: string,
  args: Record<string, unknown>,
): Promise<unknown[]> {
  const collected: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await client.request<unknown[]>(route, { ...args, per_page: PER_PAGE, page });
    if (response.status >= 400) throw new Error(`listing failed (${response.status})`);
    const items = Array.isArray(response.data) ? response.data : [];
    collected.push(...items);
    if (items.length < PER_PAGE) break;
  }
  return collected;
}

/** List the inline comments and reviews we left on the pull request in earlier runs. */
async function readPrevious(
  client: GhClient,
  args: PullRef & { marker: string },
): Promise<PreviousArtifacts> {
  const comments = await listAll(client, "GET /repos/{owner}/{repo}/pulls/{pull_number}/comments", {
    owner: args.owner,
    repo: args.repo,
    pull_number: args.pullNumber,
  });

  const commentIds: number[] = [];
  for (const entry of comments) {
    const comment = entry as ReviewCommentPayload;
    if (typeof comment.id !== "number" || !comment.body?.includes(args.marker)) continue;
    commentIds.push(comment.id);
  }

  const reviews = await listAll(client, "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
    owner: args.owner,
    repo: args.repo,
    pull_number: args.pullNumber,
  });

  const reviewIds: number[] = [];
  for (const entry of reviews) {
    const review = entry as ReviewPayload;
    if (typeof review.id !== "number") continue;
    if (!review.body?.includes(args.marker)) continue;
    if (review.state === "DISMISSED" || review.state === "PENDING") continue;
    reviewIds.push(review.id);
  }

  return { commentIds, reviewIds };
}

/** Delete our previous inline comments and retire our previous reviews. */
async function cleanupStale(
  client: GhClient,
  args: PullRef & { marker: string },
  previous: PreviousArtifacts,
  notes: string[],
): Promise<void> {
  for (const commentId of previous.commentIds) {
    try {
      await client.request("DELETE /repos/{owner}/{repo}/pulls/comments/{comment_id}", {
        owner: args.owner,
        repo: args.repo,
        comment_id: commentId,
      });
    } catch {
      notes.push("Could not remove an earlier inline comment.");
    }
  }

  for (const reviewId of previous.reviewIds) {
    try {
      // GitHub refuses to dismiss a review posted with event COMMENT, which is how every repo-doctor
      // review is posted (422). Rewriting the body retires the old verdict instead of leaving a
      // stale score and stale findings on the pull request forever.
      await client.request("PUT /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}", {
        owner: args.owner,
        repo: args.repo,
        pull_number: args.pullNumber,
        review_id: reviewId,
        body: `${args.marker}\n## repo-doctor — superseded\n\nA newer repo-doctor review replaces this one.`,
      });
    } catch {
      notes.push("Could not supersede an earlier review.");
    }
  }
}

export async function publishReview(
  client: GhClient,
  input: PublishReviewInput,
): Promise<PublishReviewResult> {
  const notes: string[] = [];
  const marker = input.marker ?? DEFAULT_MARKER;

  const anchorable = addedLines(input.files);
  const inline = input.files
    ? input.comments.filter((comment) => anchorable.get(comment.path)?.has(comment.line) === true)
    : input.comments;
  const folded = input.comments.filter((comment) => !inline.includes(comment));

  let previous: PreviousArtifacts | undefined;
  try {
    previous = await readPrevious(client, { ...input, marker });
  } catch {
    notes.push("Could not read earlier reviews; continuing with a fresh review.");
  }

  // Nothing to point at and the earlier review already says so: a second identical review would
  // only add timeline noise, so the check run stays the single source of truth for the verdict.
  if (previous && previous.commentIds.length === 0 && previous.reviewIds.length > 0 && input.comments.length === 0) {
    notes.push("Nothing to fix, and the earlier passing review still covers this pull request.");
    return { posted: 0, foldedIntoBody: 0, notes };
  }

  if (previous) {
    await cleanupStale(client, { ...input, marker }, previous, notes);
  }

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
