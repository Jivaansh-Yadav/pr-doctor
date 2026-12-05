/**
 * The rename invariant: the product used to be called something else, and nothing outside the
 * history may still call it that. Branding drifts back one paragraph at a time - a page title, a
 * demo script, a comment - so the check is mechanical rather than editorial.
 */

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Assembled from parts, so this file passes its own check. */
const OLD_NAME = ["PR", "Doctor"].join(" ");

/** The repository slug the product shipped under before the rename. */
const OLD_SLUG = ["Jivaansh-Yadav/", "pr-", "doctor"].join("");

/** Files that may keep the old name because they record history instead of describing the product. */
const HISTORY = new Set(["CHANGELOG.md", "BUILD_GUIDE_V2.md", "AGENTS.md"]);

const SKIP = new Set(["node_modules", ".git", "dist", ".wiki", "coverage", ".next", ".turbo"]);

const EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".md",
  ".json",
  ".yml",
  ".yaml",
  ".sql",
  ".toml",
  ".html",
  ".css",
];

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, out);
    else if (EXTENSIONS.some((extension) => entry.name.endsWith(extension))) out.push(path);
  }
  return out;
}

describe("naming", () => {
  it("calls the product one thing everywhere a user can read it", async () => {
    const offenders: string[] = [];
    for (const file of await walk(ROOT)) {
      const name = relative(ROOT, file).split("\\").join("/");
      if (HISTORY.has(name)) continue;
      if ((await readFile(file, "utf8")).includes(OLD_NAME)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });

  it("links to the repository by its current name", async () => {
    // Every rule link, Action snippet and clone command is a URL a reader clicks, and a stale slug
    // survives on a GitHub redirect until the day the old name is taken by someone else.
    const offenders: string[] = [];
    for (const file of await walk(ROOT)) {
      const name = relative(ROOT, file).split("\\").join("/");
      // DECISIONS records the rename, so it keeps the old slug on purpose.
      if (name === "DECISIONS.md") continue;
      if ((await readFile(file, "utf8")).includes(OLD_SLUG)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });

  it("scopes the CLI package without changing the binary a user types", async () => {
    const manifest = JSON.parse(
      await readFile(join(ROOT, "packages/cli/package.json"), "utf8"),
    ) as {
      name: string;
      bin: Record<string, string>;
    };
    // The unscoped name belongs to an unrelated package on npm, so publishing must be scoped.
    expect(manifest.name).toBe("@repo-doctor/cli");
    expect(Object.keys(manifest.bin)).toEqual(["repo-doctor"]);
  });
});
