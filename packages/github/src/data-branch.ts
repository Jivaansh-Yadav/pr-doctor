/**
 * A small file on a data branch: how a repository publishes a number nobody has to update by hand.
 *
 * shields.io can read a JSON file over HTTP, but no public URL serves a file out of a branch other
 * than the default one, and committing the badge to `main` would make every scan a commit. An
 * orphan branch solves both: it is fetchable through `raw.githubusercontent.com`, it keeps the
 * history out of `main`, and it can be created from nothing by a job that has never run before.
 *
 * The write is a plain blob → tree → commit → ref sequence rather than the contents API, because
 * the contents API cannot create an orphan branch: it needs a parent commit to build on.
 */

import { z } from "zod";
import type { GhClient, RepoRef } from "./types.js";

export interface WriteFileArgs extends RepoRef {
  branch: string;
  path: string;
  content: string;
  message: string;
}

export interface WriteFileResult {
  /** False when the blob already matched, so no commit was made. */
  changed: boolean;
  commitSha: string | null;
}

const refSchema = z.object({ object: z.object({ sha: z.string() }) }).passthrough();
const commitSchema = z.object({ tree: z.object({ sha: z.string() }) }).passthrough();
const treeSchema = z
  .object({ tree: z.array(z.object({ path: z.string(), sha: z.string(), type: z.string() })) })
  .passthrough();
const createdSchema = z.object({ sha: z.string() }).passthrough();

async function getHead(
  client: GhClient,
  args: RepoRef & { branch: string },
): Promise<string | null> {
  const response = await client.request<unknown>("GET /repos/{owner}/{repo}/git/ref/{ref}", {
    owner: args.owner,
    repo: args.repo,
    ref: "heads/" + args.branch,
  });
  if (response.status === 404) return null;
  const parsed = refSchema.safeParse(response.data);
  if (!parsed.success) throw new Error("the branch ref could not be read");
  return parsed.data.object.sha;
}

async function treeOf(
  client: GhClient,
  args: RepoRef & { commitSha: string },
): Promise<string | null> {
  const response = await client.request<unknown>(
    "GET /repos/{owner}/{repo}/git/commits/{commit_sha}",
    {
      owner: args.owner,
      repo: args.repo,
      commit_sha: args.commitSha,
    },
  );
  const parsed = commitSchema.safeParse(response.data);
  return parsed.success ? parsed.data.tree.sha : null;
}

async function blobAt(
  client: GhClient,
  args: RepoRef & { treeSha: string; path: string },
): Promise<string | null> {
  const response = await client.request<unknown>("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
    owner: args.owner,
    repo: args.repo,
    tree_sha: args.treeSha,
    recursive: "1",
  });
  const parsed = treeSchema.safeParse(response.data);
  if (!parsed.success) return null;
  const entry = parsed.data.tree.find((item) => item.path === args.path && item.type === "blob");
  return entry?.sha ?? null;
}

async function createBlob(
  client: GhClient,
  args: RepoRef & { content: string },
): Promise<string | null> {
  const response = await client.request<unknown>("POST /repos/{owner}/{repo}/git/blobs", {
    owner: args.owner,
    repo: args.repo,
    content: args.content,
    encoding: "utf-8",
  });
  const parsed = createdSchema.safeParse(response.data);
  return parsed.success ? parsed.data.sha : null;
}

async function createTree(
  client: GhClient,
  args: RepoRef & { blobSha: string; path: string; baseTree?: string },
): Promise<string | null> {
  const response = await client.request<unknown>("POST /repos/{owner}/{repo}/git/trees", {
    owner: args.owner,
    repo: args.repo,
    ...(args.baseTree === undefined ? {} : { base_tree: args.baseTree }),
    tree: [{ path: args.path, mode: "100644", type: "blob", sha: args.blobSha }],
  });
  const parsed = createdSchema.safeParse(response.data);
  return parsed.success ? parsed.data.sha : null;
}

async function createCommit(
  client: GhClient,
  args: RepoRef & { treeSha: string; message: string; parents: string[] },
): Promise<string | null> {
  const response = await client.request<unknown>("POST /repos/{owner}/{repo}/git/commits", {
    owner: args.owner,
    repo: args.repo,
    message: args.message,
    tree: args.treeSha,
    parents: args.parents,
  });
  const parsed = createdSchema.safeParse(response.data);
  return parsed.success ? parsed.data.sha : null;
}

/**
 * Writes `content` to `path` on `branch`, creating the branch as an orphan when it does not exist.
 *
 * Returns `changed: false` and makes no commit when the file already holds exactly this content: a
 * weekly job that commits the same badge every week is a noisy job, and GitHub would mail the
 * watchers about it.
 */
export async function writeFileToBranch(
  client: GhClient,
  args: WriteFileArgs,
): Promise<WriteFileResult> {
  const head = await getHead(client, args);
  const baseTree = head === null ? null : await treeOf(client, { ...args, commitSha: head });

  const blobSha = await createBlob(client, args);
  if (blobSha === null) return { changed: false, commitSha: null };

  if (baseTree !== null) {
    const existing = await blobAt(client, { ...args, treeSha: baseTree });
    if (existing === blobSha) return { changed: false, commitSha: head };
  }

  const treeSha = await createTree(client, {
    ...args,
    blobSha,
    ...(baseTree === null ? {} : { baseTree }),
  });
  if (treeSha === null) return { changed: false, commitSha: null };

  const commitSha = await createCommit(client, {
    ...args,
    treeSha,
    parents: head === null ? [] : [head],
  });
  if (commitSha === null) return { changed: false, commitSha: null };

  if (head === null) {
    await client.request("POST /repos/{owner}/{repo}/git/refs", {
      owner: args.owner,
      repo: args.repo,
      ref: `refs/heads/${args.branch}`,
      sha: commitSha,
    });
  } else {
    await client.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
      owner: args.owner,
      repo: args.repo,
      ref: "heads/" + args.branch,
      sha: commitSha,
      force: true,
    });
  }

  return { changed: true, commitSha };
}
