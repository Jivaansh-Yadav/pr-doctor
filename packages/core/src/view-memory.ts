/**
 * An in-memory `RepoView`. Fixtures, the benchmark and unit tests all read a change that never
 * existed on a server, and every rule takes the same interface regardless.
 */

import type { AddedLine, CommitInfo, DiffFile, FileInfo, RepoView } from "./types.js";
import { parsePatch } from "./diff.js";

export interface MemoryFile {
  path: string;
  /** `added` | `modified` | `removed` | `renamed`; defaults to `modified`. */
  status?: DiffFile["status"];
  /** Unified diff for this file. Omit for a file that exists but did not change. */
  patch?: string;
  /** Whole content, when the test wants `read()` to answer. */
  content?: string;
}

export interface MemoryViewOptions {
  commit?: CommitInfo;
  commits?: CommitInfo[];
}

const STATUSES: ReadonlySet<string> = new Set(["added", "modified", "removed", "renamed"]);

function normalize(path: string): string {
  return path.replace(/^\.\//, "").replace(/^\/+/, "");
}

export function memoryView(files: readonly MemoryFile[], options: MemoryViewOptions = {}): RepoView {
  const parsed = new Map<string, DiffFile>();
  const contents = new Map<string, string>();
  const infos: FileInfo[] = [];

  for (const file of files) {
    const path = normalize(file.path);
    const status = file.status && STATUSES.has(file.status) ? file.status : "modified";
    parsed.set(path, parsePatch(path, status, file.patch));
    if (file.content !== undefined) contents.set(path, file.content);
    infos.push({ path, status });
  }

  const view: RepoView = {
    kind: "diff",
    async files() {
      return infos;
    },
    async read(path: string) {
      return contents.get(normalize(path)) ?? null;
    },
    async added(path: string): Promise<AddedLine[]> {
      return parsed.get(normalize(path))?.additions ?? [];
    },
    isChanged(path: string) {
      return parsed.has(normalize(path));
    },
    async patch(path: string) {
      return parsed.get(normalize(path))?.patch ?? null;
    },
  };

  if (options.commit) view.commit = options.commit;
  if (options.commits) view.listCommits = async () => options.commits ?? [];
  return view;
}
