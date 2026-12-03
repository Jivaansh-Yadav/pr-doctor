/**
 * Bridges between `RepoView` and the older `DiffFile[]` helpers. Kept in one place so a rule never
 * has to guess whether a view can answer a question.
 */

import type { DiffFile, RepoView } from "./types.js";

/** Every file the view knows, with its patch and added lines, in view order. */
export async function diffFiles(view: RepoView): Promise<DiffFile[]> {
  const files: DiffFile[] = [];

  for (const info of await view.files()) {
    const additions = await view.added(info.path);
    const file: DiffFile = { path: info.path, status: info.status, additions };
    const patch = await view.patch(info.path);
    if (patch) file.patch = patch;
    files.push(file);
  }

  return files;
}

/** Only the files this change touched. A filesystem scan returns its whole tree, and a diff pass
 *  never sees unchanged code, so the two agree on "changed". */
export async function changedFiles(view: RepoView): Promise<DiffFile[]> {
  const files = await diffFiles(view);
  return files.filter((file) => view.isChanged(file.path) || file.additions.length > 0);
}

/**
 * A read-only view over `DiffFile[]` — what the Action and the Worker already hold after reading a
 * pull request. `read()` answers `null`: a diff pass has no whole-file access, and pretending
 * otherwise would let a rule believe it saw code it never received.
 */
export function viewFromDiffFiles(files: readonly DiffFile[]): RepoView {
  const byPath = new Map(files.map((file) => [file.path, file]));

  return {
    kind: "diff",
    async files() {
      return files.map((file) => ({ path: file.path, status: file.status }));
    },
    async read() {
      return null;
    },
    async added(path: string) {
      return byPath.get(path)?.additions ?? [];
    },
    isChanged(path: string) {
      return byPath.has(path);
    },
    async patch(path: string) {
      return byPath.get(path)?.patch ?? null;
    },
  };
}
