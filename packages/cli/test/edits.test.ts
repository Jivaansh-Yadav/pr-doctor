import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyEdits } from "../src/commands/fix.js";
import { fsView } from "@repo-doctor/node";
import { resolveChanges, scopeFromFlags } from "../src/files.js";
import { memoryIo, type RunContext } from "../src/io.js";

describe("applyEdits", () => {
  const text = ["one", "two", "three", "four"].join("\n");

  it("replaces every listed line", () => {
    const out = applyEdits(text, [
      { line: 2, replacement: "TWO" },
      { line: 4, replacement: "FOUR" },
    ]);
    expect(out.text).toBe(["one", "TWO", "three", "FOUR"].join("\n"));
    expect(out.applied).toHaveLength(2);
  });

  it("applies bottom-up so an earlier edit cannot move a later line", () => {
    // Replacing line 1 with three lines would push everything down if applied first.
    const out = applyEdits(text, [
      { line: 1, replacement: "a\nb\nc" },
      { line: 3, replacement: "THREE" },
    ]);
    expect(out.text.split("\n")).toEqual(["a", "b", "c", "two", "THREE", "four"]);
  });

  it("skips a line that no longer exists instead of throwing", () => {
    const out = applyEdits(text, [{ line: 99, replacement: "x" }]);
    expect(out.text).toBe(text);
    expect(out.applied).toHaveLength(0);
    expect(out.skipped).toHaveLength(1);
  });

  it("keeps a trailing newline it was given", () => {
    const out = applyEdits("one\ntwo\n", [{ line: 1, replacement: "ONE" }]);
    expect(out.text).toBe("ONE\ntwo\n");
  });
});

let root: string;
let ctx: RunContext;

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "repo-doctor-files-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  ctx = { cwd: root, io: memoryIo() };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("resolveChanges", () => {
  it("reads the staged change and turns it into added lines", async () => {
    await writeFile(join(root, "a.ts"), "const a = 1;\nconst b = 2;\n");
    git("add", ".");
    const staged = await resolveChanges(ctx, root, { kind: "staged" });
    expect(staged.label).toBe("staged changes");
    expect(staged.files).toHaveLength(1);

    // The change list carries the patch; the view is what turns it into lines a rule can read.
    const view = await fsView({ root, files: staged.files, allowExec: false });
    const lines = await view.view.added("a.ts");
    expect(lines.map((line) => line.text)).toEqual(["const a = 1;", "const b = 2;"]);
    expect(staged.files[0]?.status).toBe("added");
  });

  it("reads a path list, and says so when a path is missing", async () => {
    await writeFile(join(root, "a.ts"), "const a = 1;\n");
    const paths = await resolveChanges(ctx, root, { kind: "paths", paths: ["a.ts"] });
    expect(paths.files[0]?.path).toBe("a.ts");

    await expect(resolveChanges(ctx, root, { kind: "paths", paths: ["nope.ts"] })).rejects.toThrow(/nope\.ts/);
  });

  it("compares against a ref", async () => {
    await writeFile(join(root, "a.ts"), "const a = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "one");
    await writeFile(join(root, "a.ts"), "const a = 1;\nconst b = 2;\n");
    git("add", ".");
    git("commit", "-q", "-m", "two");

    const diff = await resolveChanges(ctx, root, { kind: "diff", base: "HEAD~1" });
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]?.patch).toContain("+const b = 2;");
  });

  it("works in a repository with no commits yet", async () => {
    await writeFile(join(root, "a.ts"), "const a = 1;\n");
    git("add", ".");
    const staged = await resolveChanges(ctx, root, { kind: "staged" });
    expect(staged.files).toHaveLength(1);
  });
});

describe("scopeFromFlags", () => {
  it("defaults to the working tree", () => {
    expect(scopeFromFlags({ staged: false, diff: undefined, paths: [] })).toEqual({ kind: "worktree" });
  });

  it("reads --staged and --diff and --paths", () => {
    expect(scopeFromFlags({ staged: true, diff: undefined, paths: [] })).toEqual({ kind: "staged" });
    expect(scopeFromFlags({ staged: false, diff: "main", paths: [] })).toEqual({ kind: "diff", base: "main" });
    expect(scopeFromFlags({ staged: false, diff: undefined, paths: ["a.ts"] })).toEqual({
      kind: "paths",
      paths: ["a.ts"],
    });
  });

  it("refuses two scopes at once", () => {
    expect(() => scopeFromFlags({ staged: true, diff: "main", paths: [] })).toThrow(/one of/);
    expect(() => scopeFromFlags({ staged: true, diff: undefined, paths: ["a.ts"] })).toThrow(/one of/);
  });
});
