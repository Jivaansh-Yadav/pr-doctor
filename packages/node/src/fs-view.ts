/**
 * The filesystem view: a checkout, read as a `RepoView`.
 *
 * Two rules keep it honest. It never invents content — a file that cannot be read answers `null`,
 * and a rule that needs the whole file skips instead of analysing half of it. And it never lets one
 * file decide the pass: an unreadable or enormous file becomes a note, because a 500 MB lockfile
 * is not a finding and must not be an out-of-memory crash either.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { join, normalize, sep } from "node:path";
import {
  parsePatch,
  type AddedLine,
  type DiffFile,
  type FileInfo,
  type RepoView,
} from "@repo-doctor/core";
import { runCommand } from "./exec.js";
import { trackedFiles, untrackedFiles } from "./git.js";

/** Files above this are listed but not read: no rule needs a 5 MB minified bundle. */
export const MAX_FILE_BYTES = 1_500_000;

/** A NUL byte in the head of a file means "not text"; rules work on text. */
const BINARY_PROBE_BYTES = 8_000;

export interface FsViewOptions {
  /** Absolute path to the repository root. */
  root: string;
  /** The files to expose, with status and (when the change has one) a patch. */
  files: readonly DiffFile[];
  /** Run commands in the checkout. Only a local run may do this; a hosted pass must not. */
  allowExec?: boolean;
}

export interface FsViewResult {
  view: RepoView;
  /** Notes for the report: files that were skipped and why. */
  notes: string[];
}

function isInsideRoot(root: string, path: string): boolean {
  const resolved = normalize(join(root, path));
  return resolved === root || resolved.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function isBinary(buffer: Buffer): boolean {
  const end = Math.min(buffer.length, BINARY_PROBE_BYTES);
  for (let index = 0; index < end; index += 1) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

function wholeFileAdditions(content: string): AddedLine[] {
  const lines = content.split("\n");
  // A trailing newline produces one empty element that is not a line of the file.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((text, index) => ({ line: index + 1, text }));
}

/**
 * A file's added lines. A patch answers when the change has one; otherwise the whole file is the
 * change, which is what `scan` and a brand-new untracked file both mean.
 */
function additionsFor(file: DiffFile, content: string | null): AddedLine[] {
  if (file.patch !== undefined) return parsePatch(file.path, file.status, file.patch).additions;
  if (file.status === "removed") return [];
  return content === null ? [] : wholeFileAdditions(content);
}

export async function fsView(options: FsViewOptions): Promise<FsViewResult> {
  const root = normalize(options.root);
  const contents = new Map<string, string | null>();
  const notes: string[] = [];
  const tooLarge: string[] = [];
  const unreadable: string[] = [];
  const parsed = new Map<string, DiffFile>();

  for (const file of options.files) {
    parsed.set(file.path, file);
    if (!isInsideRoot(root, file.path)) {
      unreadable.push(file.path);
      continue;
    }
    if (file.status === "removed") {
      contents.set(file.path, null);
      continue;
    }
    const absolute = join(root, file.path);
    try {
      const info = await stat(absolute);
      if (!info.isFile()) {
        contents.set(file.path, null);
        continue;
      }
      if (info.size > MAX_FILE_BYTES) {
        tooLarge.push(file.path);
        contents.set(file.path, null);
        continue;
      }
      const buffer = await readFile(absolute);
      contents.set(file.path, isBinary(buffer) ? null : buffer.toString("utf8"));
    } catch {
      contents.set(file.path, null);
      unreadable.push(file.path);
    }
  }

  if (tooLarge.length > 0) {
    notes.push(
      `${tooLarge.length} file${tooLarge.length === 1 ? " was" : "s were"} larger than ${Math.round(MAX_FILE_BYTES / 1000)} kB and ${tooLarge.length === 1 ? "was" : "were"} not read: ${list(tooLarge)}.`,
    );
  }
  if (unreadable.length > 0) {
    notes.push(
      `${unreadable.length} file${unreadable.length === 1 ? "" : "s"} could not be read and ${unreadable.length === 1 ? "was" : "were"} skipped: ${list(unreadable)}.`,
    );
  }

  const infos: FileInfo[] = options.files.map((file) => ({ path: file.path, status: file.status }));
  const additions = new Map<string, AddedLine[]>();
  for (const file of options.files) {
    additions.set(file.path, additionsFor(file, contents.get(file.path) ?? null));
  }

  const view: RepoView = {
    kind: "fs",
    async files() {
      return infos;
    },
    async read(path: string) {
      const key = normalize(path);
      if (contents.has(key)) return contents.get(key) ?? null;
      if (!isInsideRoot(root, key)) return null;
      try {
        const info = await stat(join(root, key));
        if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
        const buffer = await readFile(join(root, key));
        return isBinary(buffer) ? null : buffer.toString("utf8");
      } catch {
        return null;
      }
    },
    async added(path: string) {
      return additions.get(normalize(path)) ?? [];
    },
    isChanged(path: string) {
      return parsed.has(normalize(path));
    },
    async patch(path: string) {
      return parsed.get(normalize(path))?.patch ?? null;
    },
  };

  if (options.allowExec === true) {
    view.exec = (cmd, opts) =>
      runCommand(cmd, { cwd: root, timeoutSec: opts.timeoutSec, minimalEnv: true });
  }

  return { view, notes };
}

function list(paths: readonly string[]): string {
  const head = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${head} and ${paths.length - 5} more` : head;
}

/**
 * Every tracked (and untracked) file as a whole-file change — the view a `scan` uses. `changed`
 * stays true for each of them: a full scan is asking about the repository, not about a diff.
 */
/**
 * Directories that never hold source worth scanning. Used only for the walk below: in a git
 * repository `git ls-files` already applies `.gitignore`, and this list is the fallback for a
 * checkout that has no `.git` at all (a tarball, a container, an Actions workspace without a repo).
 */
const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "bower_components",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  "dist",
  "build",
  "out",
  "coverage",
  "vendor",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".mypy_cache",
  ".pytest_cache",
]);

/** Depth and count caps: a scan must not be turned into a denial of service by a deep tree. */
const WALK_MAX_DEPTH = 24;
const WALK_MAX_FILES = 20_000;

async function walkFiles(root: string): Promise<string[] | null> {
  const found: string[] = [];

  const walk = async (relative: string, depth: number): Promise<void> => {
    if (depth > WALK_MAX_DEPTH || found.length >= WALK_MAX_FILES) return;
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path, depth + 1);
      } else if (entry.isFile()) {
        found.push(path);
      }
    }
  };

  await walk("", 0);
  return found.sort();
}

/**
 * Every file in the checkout.
 *
 * `git ls-files` is preferred because it respects `.gitignore`. A checkout without `.git` — a
 * tarball, a container image, an Actions workspace with `fetch-depth` quirks — still has files, so
 * the walk is the fallback rather than an error: a scan that refuses to run is worse than a scan
 * that reads one directory too many.
 */
export async function scanFiles(
  root: string,
  options: { includeUntracked?: boolean } = {},
): Promise<DiffFile[]> {
  let tracked: string[];
  try {
    tracked = await trackedFiles(root);
  } catch {
    tracked = (await walkFiles(root)) ?? [];
  }
  const seen = new Set(tracked);
  const files: DiffFile[] = tracked.map((path) => ({ path, status: "modified", additions: [] }));

  if (options.includeUntracked === true) {
    let untracked: string[] = [];
    try {
      untracked = await untrackedFiles(root);
    } catch {
      untracked = [];
    }
    for (const path of untracked) {
      if (seen.has(path)) continue;
      seen.add(path);
      files.push({ path, status: "added", additions: [] });
    }
  }

  // Directories that only exist as a submodule entry read as `removed` from git's point of view
  // and are skipped by the view; nothing to do here.
  return files;
}
