/**
 * The repository must never contain a credential-shaped string outside the corpus that exists to
 * carry one.
 *
 * This already cost one GitHub secret-scanning alert: a Google API key literal sat in a test as a
 * fixture, GitHub flagged the commit, and the fix was to assemble the value from parts at runtime
 * (`FAKE_CREDENTIALS`). `pnpm scan:local` proves the same thing, but it runs on a schedule — this
 * runs on every `pnpm test`, so a literal cannot survive a push in the first place.
 *
 * The fixtures and benchmark cases are exempt: a rule that reports `sb_secret_…` needs a string that
 * looks like `sb_secret_…` to prove it still fires, and those files are the only place it belongs.
 */

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { looksLikePlaceholder } from "@repo-doctor/core";
import { describe, expect, it } from "vitest";
import { FAKE_CREDENTIALS } from "../src/fake-credentials.js";
import { SECRET_PATTERNS } from "../src/sec/table.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const SKIP = new Set(["node_modules", ".git", "dist", ".wiki", "coverage", ".turbo"]);

/** Directories whose whole purpose is to hold a credential-shaped sample. */
const CORPUS = ["bench/cases/", "packages/rules/fixtures/"];

const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".json", ".md", ".yml", ".yaml", ".sql", ".toml"];

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, out);
    else if (EXTENSIONS.some((extension) => entry.name.endsWith(extension))) out.push(path);
  }
  return out;
}

describe("credential literals", () => {
  it("ships no credential-shaped string outside the fixture corpus", async () => {
    const offenders: string[] = [];
    for (const file of await walk(ROOT)) {
      const name = relative(ROOT, file).split("\\").join("/");
      if (CORPUS.some((prefix) => name.startsWith(prefix))) continue;
      const text = await readFile(file, "utf8");

      for (const pattern of SECRET_PATTERNS) {
        // A fresh pattern per file: the table's own instances carry `g` and keep `lastIndex`.
        const re = new RegExp(pattern.re.source, `${pattern.re.flags.replace("g", "")}g`);
        for (const match of text.matchAll(re)) {
          const value = pattern.valueGroup === undefined ? match[0] : match[pattern.valueGroup];
          if (value === undefined) continue;
          // The same two filters the scan applies: a documented example is not a leak.
          if (pattern.accept && !pattern.accept(value)) continue;
          if (looksLikePlaceholder(value)) continue;
          offenders.push(`${name} (${pattern.id})`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps every assembled fake credential shaped so its rule still fires", () => {
    for (const [name, value] of Object.entries(FAKE_CREDENTIALS)) {
      const hit = SECRET_PATTERNS.some((pattern) => {
        const re = new RegExp(pattern.re.source, pattern.re.flags.replace("g", ""));
        if (!re.test(value)) return false;
        return !pattern.accept || pattern.accept(value);
      });
      expect(hit, `${name} is not matched by any secret pattern`).toBe(true);
    }
  });
});
