/**
 * Diff parsing. GitHub gives one unified-diff `patch` per file; analyzers only ever look at the
 * added lines, so that is all we keep.
 */

import type { AddedLine, DiffFile } from "./types.js";

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const STATUSES: ReadonlySet<string> = new Set(["added", "modified", "removed", "renamed"]);

function normalizeStatus(status: string | undefined): DiffFile["status"] {
  if (status && STATUSES.has(status)) {
    return status as DiffFile["status"];
  }
  // `changed`, `copied`, `unchanged` and unknown values are treated as modifications.
  return "modified";
}

/**
 * Walk a unified diff, tracking the NEW-file line number. `context` decides whether unchanged lines
 * are kept — they are needed to find a comment on the line above a finding, and everything else
 * wants only what the change added.
 */
function walk(patch: string | undefined, context: boolean): AddedLine[] {
  if (!patch) return [];

  const lines: AddedLine[] = [];
  let newLine = 0;
  let inHunk = false;

  for (const raw of patch.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

    const header = HUNK_HEADER.exec(line);
    if (header) {
      newLine = Number(header[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;

    // "\ No newline at end of file" is metadata, not content.
    if (line.startsWith("\\")) continue;

    const marker = line.charAt(0);
    if (marker === "+") {
      lines.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
    } else if (marker === " ") {
      if (context) lines.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
    } else if (marker === "-") {
      // Deleted lines do not exist in the new file: the line number does not advance.
    } else {
      // Anything else (e.g. a blank line produced by a trailing newline) ends the hunk.
      inHunk = false;
    }
  }

  return lines;
}

/** Collect the added lines of a unified diff, tracking the NEW-file line number. */
export function collectAddedLines(patch: string | undefined): AddedLine[] {
  return walk(patch, false);
}

/**
 * Added lines plus the unchanged lines a hunk carries. Only the hunks are visible, so this is the
 * cheapest way to see the line above a finding without reading the whole file.
 */
export function collectVisibleLines(patch: string | undefined): AddedLine[] {
  return walk(patch, true);
}

/** Turn one GitHub file entry into a `DiffFile`. */
export function parsePatch(path: string, status: string | undefined, patch?: string): DiffFile {
  const diffFile: DiffFile = {
    path,
    status: normalizeStatus(status),
    additions: collectAddedLines(patch),
  };
  if (patch !== undefined) {
    diffFile.patch = patch;
  }
  return diffFile;
}

/** Convenience for fixtures and for callers that already hold a list. */
export function parsePatches(
  files: ReadonlyArray<{ path: string; status?: string; patch?: string }>,
): DiffFile[] {
  return files.map((file) => parsePatch(file.path, file.status, file.patch));
}

/** All added lines across the diff, in file order. Used by the secrets sweeper. */
export function allAddedLines(files: readonly DiffFile[]): Array<AddedLine & { path: string }> {
  return files.flatMap((file) => file.additions.map((addition) => ({ ...addition, path: file.path })));
}
