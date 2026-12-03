/**
 * `DiffView` — the pull request as a `RepoView`.
 *
 * A rule asks the view questions, never the GitHub API: changed files, added lines, whole-file
 * content. The view answers from the diff it already fetched, and only reaches for the contents API
 * when the caller asked for whole-file reads. Every read is cached, because several rules scanning
 * the same directory would otherwise fetch the same file once per rule.
 */

import { viewFromDiffFiles, type DiffFile, type RepoView } from "@repo-doctor/core";
import { getFileAtRef, listPullFiles } from "./pulls.js";
import type { GhClient } from "./types.js";

export interface DiffViewOptions {
  owner: string;
  repo: string;
  /** The ref whole-file reads resolve against — normally the head sha of the pull request. */
  ref: string;
  /** Changed files the caller already fetched. Either this or `pullNumber`. */
  files?: readonly DiffFile[];
  pullNumber?: number;
  /** Allow whole-file reads through the contents API. Off by default: no read, no request. */
  readFiles?: boolean;
}

export interface DiffViewResult {
  view: RepoView;
  files: DiffFile[];
  /** What the file listing could not include: binaries, truncated diffs, an empty view. */
  notes: string[];
}

export async function createDiffView(
  client: GhClient,
  options: DiffViewOptions,
): Promise<DiffViewResult> {
  let files: DiffFile[];
  let notes: string[];

  if (options.files) {
    files = [...options.files];
    notes = [];
  } else if (options.pullNumber !== undefined) {
    const listing = await listPullFiles(client, {
      owner: options.owner,
      repo: options.repo,
      pullNumber: options.pullNumber,
    });
    files = listing.files;
    notes = listing.notes;
  } else {
    files = [];
    notes = ["DiffView was built with neither files nor a pull request number, so it is empty."];
  }

  const read = options.readFiles
    ? (path: string) =>
        getFileAtRef(client, { owner: options.owner, repo: options.repo, path, ref: options.ref })
    : undefined;

  return { view: diffViewFrom(files, read), files, notes };
}

/**
 * A view over files a caller already holds. `read` is optional and skipped entirely when absent:
 * a diff pass has no whole-file access unless its host gives it one, and pretending otherwise would
 * let a rule believe it saw code it never received.
 */
export function diffViewFrom(
  files: readonly DiffFile[],
  read?: (path: string) => Promise<string | null>,
): RepoView {
  const base = viewFromDiffFiles(files);
  if (!read) return base;

  const reads = new Map<string, string | null>();
  return {
    ...base,
    async read(path: string): Promise<string | null> {
      const cached = reads.get(path);
      if (cached !== undefined) return cached;
      const content = await read(path);
      reads.set(path, content);
      return content;
    },
  };
}
