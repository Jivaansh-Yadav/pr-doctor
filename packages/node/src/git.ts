/**
 * Git, read-only. The CLI must answer three questions and nothing more: *what changed* (staged,
 * working tree, or against a base), *what does the repository contain* (tracked files), and *what
 * did recent commits touch* (history).
 *
 * Parsing is split from running. `parseNameStatus` and `attachPatches` are pure, so the awkward
 * cases — a rename, a path with a space, a binary file, a file deleted on one side — are tested
 * without a repository on disk.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DiffFile } from "@repo-doctor/core";

export interface GitOptions {
  cwd: string;
  /** Milliseconds; a wedged git process must not hang a check. */
  timeoutMs?: number;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
  ) {
    super(message);
    this.name = "GitError";
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;

/** Runs git and returns stdout. Throws `GitError` with git's own message, never a bare `exit 1`. */
export async function git(args: readonly string[], options: GitOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: 128 * 1024 * 1024,
        encoding: "utf8",
        // Quoted paths would make `a/`-prefixed parsing unreliable; `-z` output is unaffected.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      },
      (error, stdout, stderr) => {
        if (error) {
          const message = (stderr || error.message).trim().split("\n")[0] ?? "git failed";
          reject(new GitError(message.slice(0, 300), args));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/** True when git can answer for this directory. */
export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    const out = await git(["rev-parse", "--is-inside-work-tree"], { cwd });
    return out.trim() === "true";
  } catch {
    return false;
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  return (await git(["rev-parse", "--show-toplevel"], { cwd })).trim();
}

/** `null` in a repository that has no commit yet — a state `check` has to handle, not crash on. */
export async function headSha(cwd: string): Promise<string | null> {
  try {
    return (await git(["rev-parse", "--verify", "HEAD"], { cwd })).trim();
  } catch {
    return null;
  }
}

/** Tracked files, repo-relative, in git's order. `-z` because a path may contain a newline. */
export async function trackedFiles(cwd: string): Promise<string[]> {
  const out = await git(["ls-files", "-z"], { cwd });
  return out.split("\0").filter((path) => path !== "");
}

/** Files git knows about but does not track yet — `check` must see a brand-new file. */
export async function untrackedFiles(cwd: string): Promise<string[]> {
  const out = await git(["ls-files", "-z", "--others", "--exclude-standard"], { cwd });
  return out.split("\0").filter((path) => path !== "");
}

const STATUS_MAP: Readonly<Record<string, DiffFile["status"]>> = {
  A: "added",
  M: "modified",
  T: "modified",
  D: "removed",
  R: "renamed",
  C: "added",
};

/**
 * `git diff --name-status -z` → paths and statuses.
 *
 * The `-z` format is `STATUS\0path\0` for most entries and `R100\0old\0new\0` for a rename: the
 * score is attached to the status and the rename carries two paths.
 */
export function parseNameStatus(raw: string): Array<{ path: string; status: DiffFile["status"] }> {
  const tokens = raw.split("\0").filter((token) => token !== "");
  const entries: Array<{ path: string; status: DiffFile["status"] }> = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const code = tokens[index] ?? "";
    const letter = code.charAt(0);
    const status = STATUS_MAP[letter];
    if (status === undefined) continue;
    if (letter === "R" || letter === "C") {
      const from = tokens[index + 1] ?? "";
      const to = tokens[index + 2] ?? "";
      index += 2;
      if (to !== "") entries.push({ path: to, status });
      else if (from !== "") entries.push({ path: from, status });
      continue;
    }
    const path = tokens[index + 1] ?? "";
    index += 1;
    if (path !== "") entries.push({ path, status });
  }

  return entries;
}

/**
 * The path on a `---`/`+++` header line. Git writes `a/path`, `b/path`, or `"a/path with spaces"`,
 * and `/dev/null` when one side does not exist.
 */
export function headerPath(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  let value = raw.trim();
  if (value === "/dev/null") return null;
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  // A tab separates the path from a trailing timestamp in `git diff --no-index` output.
  const tab = value.indexOf("\t");
  if (tab !== -1) value = value.slice(0, tab);
  return value.replace(/^[ab]\//, "");
}

/**
 * Attaches each file's hunks to the entry `--name-status` reported.
 *
 * A patch chunk names its file twice (`--- a/path`, `+++ b/path`), and one side is `/dev/null` for
 * an addition or a deletion, so a chunk is matched by whichever side exists. A path containing a
 * space survives that, because the whole rest of the line is the path.
 */
export function attachPatches(
  entries: ReadonlyArray<{ path: string; status: DiffFile["status"] }>,
  diffText: string,
): DiffFile[] {
  const chunks = diffText.split(/^diff --git /m).slice(1);
  const known = new Set(entries.map((entry) => entry.path));
  const patches = new Map<string, string>();

  for (const [index, chunk] of chunks.entries()) {
    const hunkAt = chunk.search(/^@@/m);
    if (hunkAt === -1) continue;
    const patch = chunk.slice(hunkAt);

    const minus = headerPath(/^--- (.*)$/m.exec(chunk)?.[1]);
    const plus = headerPath(/^\+\+\+ (.*)$/m.exec(chunk)?.[1]);
    const named = [plus, minus].find((path) => path !== null && known.has(path));
    // Git lists both sides in the same order, so the positional fallback is exact, not a guess.
    const path = named ?? entries[index]?.path;
    if (path !== undefined) patches.set(path, patch);
  }

  return entries.map((entry) => {
    const patch = patches.get(entry.path);
    return { path: entry.path, status: entry.status, additions: [], ...(patch !== undefined ? { patch } : {}) };
  });
}

/** `git diff` for the given arguments, as files a view can read. */
async function diff(cwd: string, args: readonly string[]): Promise<DiffFile[]> {
  const base = ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "-U3"];
  const names = await git([...base, "-z", "--name-status", ...args], { cwd });
  const entries = parseNameStatus(names);
  if (entries.length === 0) return [];
  const text = await git([...base, ...args], { cwd });
  return attachPatches(entries, text);
}

/** Staged changes: what the next commit would contain. */
export function stagedChanges(cwd: string): Promise<DiffFile[]> {
  return diff(cwd, ["--cached"]);
}

/** Working-tree changes against `HEAD`, without untracked files (callers add those). */
export function workingChanges(cwd: string): Promise<DiffFile[]> {
  return diff(cwd, ["HEAD"]);
}

/** Changes on this branch since it diverged from `base`. */
export function changesSince(cwd: string, base: string): Promise<DiffFile[]> {
  return diff(cwd, [`${base}...HEAD`]);
}

/**
 * One commit's own diff. `git show` rather than `<sha>^..<sha>` because a root commit has no
 * parent, and the first commit in a repository is exactly where a secret is most likely to be.
 */
export async function commitChanges(cwd: string, sha: string): Promise<DiffFile[]> {
  const base = ["-c", "core.quotePath=false", "show", "--no-color", "--no-ext-diff", "--format="];
  const names = await git([...base, "-z", "--name-status", sha], { cwd });
  const entries = parseNameStatus(names);
  if (entries.length === 0) return [];
  const text = await git([...base, "-U3", sha], { cwd });
  return attachPatches(entries, text);
}

export interface CommitSummary {
  sha: string;
  message: string;
  authorName: string;
  authorEmail: string;
  date: string;
  files: string[];
}

const RECORD = "\u001e";
const FIELD = "\u001f";

/**
 * Recent commits with the paths they touched, read in one git call rather than one per commit.
 * `--no-merges` because a merge's diff is the union of its parents, which would double-report.
 */
export async function recentCommits(cwd: string, limit: number): Promise<CommitSummary[]> {
  const out = await git(
    [
      "-c",
      "core.quotePath=false",
      "log",
      "--no-merges",
      `--max-count=${Math.max(1, limit)}`,
      `--format=${RECORD}%H${FIELD}%an${FIELD}%ae${FIELD}%aI${FIELD}%s`,
      "--name-only",
    ],
    { cwd },
  );

  const commits: CommitSummary[] = [];
  for (const record of out.split(RECORD).slice(1)) {
    const [header = "", ...rest] = record.split("\n");
    const [sha = "", authorName = "", authorEmail = "", date = "", message = ""] = header.split(FIELD);
    if (sha === "") continue;
    const files = rest.map((line) => line.trim()).filter((line) => line !== "");
    commits.push({ sha, message, authorName, authorEmail, date, files });
  }
  return commits;
}

/**
 * A diff that only adds files the repository already contained — how a missing history becomes a
 * whole-file scan instead of an empty one.
 */
export async function addedFromDisk(root: string, paths: readonly string[]): Promise<DiffFile[]> {
  const files: DiffFile[] = [];
  for (const path of paths) {
    try {
      const content = await readFile(join(root, path), "utf8");
      if (content === "") {
        files.push({ path, status: "added", additions: [] });
        continue;
      }
      const lines = content.split("\n");
      files.push({
        path,
        status: "added",
        additions: [],
        patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`,
      });
    } catch {
      // Unreadable (permissions, a submodule, a directory) is not a finding source.
    }
  }
  return files;
}
