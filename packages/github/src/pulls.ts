/** Pull request reads: changed files (parsed into our own diff shape) and files at a ref. */

import { z } from "zod";
import { parsePatch, type DiffFile } from "@repo-doctor/core";
import type { GhClient, PullRef, RepoRef } from "./types.js";

export const MAX_PULL_FILES = 300;
const PER_PAGE = 100;

const pullFileSchema = z
  .object({
    filename: z.string(),
    status: z.string().optional(),
    patch: z.string().optional(),
  })
  .passthrough();

const pullSchema = z
  .object({
    head: z.object({ sha: z.string() }).passthrough(),
    base: z.object({ ref: z.string() }).passthrough(),
    draft: z.boolean().optional(),
    title: z.string().optional(),
    user: z.object({ login: z.string() }).passthrough().optional(),
  })
  .passthrough();

const contentsSchema = z
  .object({
    type: z.string(),
    encoding: z.string().optional(),
    content: z.string().optional(),
  })
  .passthrough();

export interface PullFilesResult {
  files: DiffFile[];
  notes: string[];
}

/** All changed files, capped at 300; files without a patch (binaries, huge diffs) are counted. */
export async function listPullFiles(client: GhClient, ref: PullRef): Promise<PullFilesResult> {
  const files: DiffFile[] = [];
  const notes: string[] = [];
  let skipped = 0;
  let page = 1;
  let truncated = false;

  for (;;) {
    const response = await client.request<unknown[]>("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
      owner: ref.owner,
      repo: ref.repo,
      pull_number: ref.pullNumber,
      per_page: PER_PAGE,
      page,
    });

    const batch = Array.isArray(response.data) ? response.data : [];
    if (batch.length === 0) break;

    for (const entry of batch) {
      if (files.length >= MAX_PULL_FILES) {
        truncated = true;
        break;
      }
      const parsed = pullFileSchema.safeParse(entry);
      if (!parsed.success) {
        skipped += 1;
        continue;
      }
      if (parsed.data.patch === undefined) {
        skipped += 1;
        continue;
      }
      files.push(parsePatch(parsed.data.filename, parsed.data.status, parsed.data.patch));
    }

    if (truncated) break;
    if (batch.length < PER_PAGE) break;
    page += 1;
  }

  if (skipped > 0) {
    notes.push(`${skipped} file${skipped === 1 ? "" : "s"} skipped (binary, generated or too large to include a diff).`);
  }
  if (truncated) notes.push(`Only the first ${MAX_PULL_FILES} changed files were reviewed.`);
  return { files, notes };
}

function decodeBase64(content: string): string {
  const binary = atob(content.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** File content at a ref, or null when it does not exist (the common case for `.repo-doctor.yml`). */
export async function getFileAtRef(
  client: GhClient,
  args: RepoRef & { path: string; ref: string },
): Promise<string | null> {
  const response = await client.request<unknown>(
    "GET /repos/{owner}/{repo}/contents/{path}",
    { owner: args.owner, repo: args.repo, path: args.path, ref: args.ref },
  );
  if (response.status === 404) return null;

  const parsed = contentsSchema.safeParse(response.data);
  if (!parsed.success || parsed.data.type !== "file") return null;
  if (parsed.data.encoding !== "base64" || parsed.data.content === undefined) return null;
  return decodeBase64(parsed.data.content);
}

export interface PullSummary {
  headSha: string;
  baseRef: string;
  isDraft: boolean;
  title: string;
  author: string | null;
}

export async function getPullRequest(client: GhClient, ref: PullRef): Promise<PullSummary | null> {
  const response = await client.request<unknown>("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
    owner: ref.owner,
    repo: ref.repo,
    pull_number: ref.pullNumber,
  });
  const parsed = pullSchema.safeParse(response.data);
  if (!parsed.success) return null;
  return {
    headSha: parsed.data.head.sha,
    baseRef: parsed.data.base.ref,
    isDraft: parsed.data.draft ?? false,
    title: parsed.data.title ?? "",
    author: parsed.data.user?.login ?? null,
  };
}

/** Everything the AI review (and the summary) needs to know about the PR itself. */
export async function getRepository(client: GhClient, ref: RepoRef): Promise<{ id: number; fullName: string } | null> {
  const response = await client.request<unknown>("GET /repos/{owner}/{repo}", {
    owner: ref.owner,
    repo: ref.repo,
  });
  const schema = z.object({ id: z.number(), full_name: z.string() }).passthrough();
  const parsed = schema.safeParse(response.data);
  return parsed.success ? { id: parsed.data.id, fullName: parsed.data.full_name } : null;
}
