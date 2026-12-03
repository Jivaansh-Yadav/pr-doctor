/**
 * Turning a scope — staged, a branch diff, named files, or the working tree — into the files a pass
 * reads.
 *
 * The awkward cases are real: a repository with no commit yet, a new file git does not track, and a
 * base that does not exist. Each one answers with a message a person can act on instead of a stack
 * trace, because this runs in a pre-commit hook.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DiffFile } from "@repo-doctor/core";
import {
  changesSince,
  headSha,
  scanFiles,
  stagedChanges,
  untrackedFiles,
  workingChanges,
  type GitError,
} from "@repo-doctor/node";
import { UsageError } from "./args.js";
import type { RunContext } from "./io.js";

export type Scope =
  | { kind: "staged" }
  | { kind: "diff"; base: string }
  | { kind: "paths"; paths: readonly string[] }
  | { kind: "worktree" };

export interface ResolvedChanges {
  files: DiffFile[];
  /** Where the change came from, for the header of a report. */
  label: string;
}

async function untrackedAsAdded(root: string): Promise<DiffFile[]> {
  const paths = await untrackedFiles(root);
  return paths.map((path) => ({ path, status: "added" as const, additions: [] }));
}

function explainGitError(error: unknown, base: string): never {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("unknown revision") || message.includes("bad revision")) {
    throw new UsageError(`--diff \`${base}\` is not a ref in this repository.`);
  }
  const gitError = error as GitError;
  throw new UsageError(`git could not read the change: ${gitError.message ?? message}`);
}

export async function resolveChanges(ctx: RunContext, root: string, scope: Scope): Promise<ResolvedChanges> {
  try {
    if (scope.kind === "staged") {
      const staged = await stagedChanges(root);
      return { files: staged, label: "staged changes" };
    }

    if (scope.kind === "diff") {
      const head = await headSha(root);
      if (head === null) throw new UsageError("--diff needs at least one commit in this repository.");
      return { files: await changesSince(root, scope.base), label: `changes since ${scope.base}` };
    }

    if (scope.kind === "paths") {
      const files: DiffFile[] = [];
      for (const raw of scope.paths) {
        const path = raw.replace(/^\.\//, "");
        let content: string | null = null;
        try {
          content = await readFile(join(root, path), "utf8");
        } catch {
          content = null;
        }
        if (content === null) throw new UsageError(`no such file: ${path}`);
        files.push({ path, status: "modified", additions: [] });
      }
      return { files, label: `${files.length} named file${files.length === 1 ? "" : "s"}` };
    }

    const head = await headSha(root);
    if (head === null) {
      // A repository before its first commit: everything present is new.
      const files = await scanFiles(root, { includeUntracked: true });
      return { files, label: "all files (no commit yet)" };
    }
    const changed = await workingChanges(root);
    const known = new Set(changed.map((file) => file.path));
    const untracked = (await untrackedAsAdded(root)).filter((file) => !known.has(file.path));
    return { files: [...changed, ...untracked], label: "working tree" };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    return explainGitError(error, scope.kind === "diff" ? scope.base : "");
  }
}

/** The scope a command's flags asked for; exactly one may be given. */
export function scopeFromFlags(flags: {
  staged: boolean;
  diff: string | undefined;
  paths: readonly string[];
}): Scope {
  const chosen = [flags.staged, flags.diff !== undefined, flags.paths.length > 0].filter(Boolean).length;
  if (chosen > 1) {
    throw new UsageError("choose one of --staged, --diff <base> or --paths <files...>.");
  }
  if (flags.staged) return { kind: "staged" };
  if (flags.diff !== undefined) return { kind: "diff", base: flags.diff };
  if (flags.paths.length > 0) return { kind: "paths", paths: flags.paths };
  return { kind: "worktree" };
}
