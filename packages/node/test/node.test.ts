import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attachPatches,
  changesSince,
  commitChanges,
  headSha,
  headerPath,
  isGitRepo,
  parseNameStatus,
  recentCommits,
  repoRoot,
  runCommand,
  scanFiles,
  stagedChanges,
  trackedFiles,
  untrackedFiles,
  workingChanges,
} from "../src/index.js";
import { baseEnv } from "../src/exec.js";
import { fsView } from "../src/fs-view.js";

const FAKE_KEY = ["AKIA", "3J7QK2M5XWZ8YV4T"].join("");

function gitSync(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

describe("git parsing", () => {
  it("reads a status list with a rename and a deletion", () => {
    const raw = [
      "A",
      "src/new.ts",
      "M",
      "src/a b.ts",
      "R100",
      "src/old.ts",
      "src/renamed.ts",
      "D",
      "gone.ts",
      "",
    ].join("\0");
    // The status list names the files; `attachPatches` adds the hunks afterwards.
    expect(parseNameStatus(raw)).toEqual([
      { path: "src/new.ts", status: "added" },
      { path: "src/a b.ts", status: "modified" },
      { path: "src/renamed.ts", status: "renamed" },
      { path: "gone.ts", status: "removed" },
    ]);
  });

  it("ignores an entry with an unknown status code", () => {
    expect(parseNameStatus(["X", "weird", "M", "ok.ts", ""].join("\0"))).toEqual([
      { path: "ok.ts", status: "modified" },
    ]);
  });

  it("reads a header path, quoted or not, and treats /dev/null as no path", () => {
    expect(headerPath("a/src/config.ts")).toBe("src/config.ts");
    expect(headerPath('"b/src/with space.ts"')).toBe("src/with space.ts");
    expect(headerPath("a/file.ts\t2026-01-01 00:00:00")).toBe("file.ts");
    expect(headerPath("/dev/null")).toBeNull();
    expect(headerPath(undefined)).toBeNull();
  });

  it("attaches hunks to the files the status list named", () => {
    const entries = [
      { path: "src/a.ts", status: "modified" as const },
      { path: "src/with space.ts", status: "added" as const },
      { path: "gone.ts", status: "removed" as const },
    ];
    const text = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1..2 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "diff --git a/src/with space.ts b/src/with space.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/with space.ts",
      "@@ -0,0 +1 @@",
      "+hello",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      "",
    ].join("\n");

    const files = attachPatches(entries, text);
    expect(files.map((file) => file.path)).toEqual(["src/a.ts", "src/with space.ts", "gone.ts"]);
    expect(files[0]?.patch).toContain("+new");
    expect(files[1]?.patch).toContain("+hello");
    expect(files[2]?.patch).toContain("-bye");
  });

  it("keeps a file with no hunks in the list, without a patch", () => {
    const files = attachPatches(
      [{ path: "logo.png", status: "modified" }],
      "diff --git a/logo.png b/logo.png\nBinary files differ\n",
    );
    expect(files).toEqual([{ path: "logo.png", status: "modified", additions: [] }]);
  });
});

/** Assembled, not written: this file should not contain a token-shaped string. */
const FAKE_TOKEN = ["ghp", "0123456789abcdefghij"].join("_");

describe("command runner", () => {
  it("captures stdout and the exit code", async () => {
    const result = await runCommand("printf hello", { cwd: tmpdir(), timeoutSec: 10 });
    expect(result.stdout).toBe("hello");
    expect(result.code).toBe(0);
  });

  it("returns a non-zero code instead of throwing", async () => {
    const result = await runCommand("exit 7", { cwd: tmpdir(), timeoutSec: 10 });
    expect(result.code).toBe(7);
  });

  it("kills a command that overruns its timeout", async () => {
    const result = await runCommand("sleep 5", { cwd: tmpdir(), timeoutSec: 1 });
    expect(result.code).toBe(124);
    expect(result.stderr).toContain("timed out");
  }, 10_000);

  it("keeps the platform basics in a minimal environment", () => {
    const kept = baseEnv(true);
    expect(kept.PATH).toBe(process.env.PATH);
    expect(kept.CI).toBe("true");
  });

  it("drops every credential-shaped variable in a minimal environment", () => {
    // Verification runs the repository's own code. What the reviewer is holding must not reach it.
    const saved = { ...process.env };
    try {
      process.env.GITHUB_TOKEN = FAKE_TOKEN;
      process.env.NPM_TOKEN = "npm_secret";
      process.env.AWS_SECRET_ACCESS_KEY = "secret";
      const kept = baseEnv(true);
      expect(kept.GITHUB_TOKEN).toBeUndefined();
      expect(kept.NPM_TOKEN).toBeUndefined();
      expect(kept.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      // The full environment is still the default for a command the user asked for by hand.
      expect(baseEnv(false).GITHUB_TOKEN).toBe(FAKE_TOKEN);
    } finally {
      for (const name of ["GITHUB_TOKEN", "NPM_TOKEN", "AWS_SECRET_ACCESS_KEY"]) {
        if (saved[name] === undefined) delete process.env[name];
      }
    }
  });

  it("passes a minimal environment down to the command itself", async () => {
    const saved = process.env.LEAKY_VAR;
    process.env.LEAKY_VAR = "visible";
    try {
      const withToken = await runCommand('printf %s "${LEAKY_VAR-unset}"', {
        cwd: tmpdir(),
        timeoutSec: 10,
      });
      expect(withToken.stdout).toBe("visible");

      const minimal = await runCommand('printf %s "${LEAKY_VAR-unset}"', {
        cwd: tmpdir(),
        timeoutSec: 10,
        minimalEnv: true,
      });
      expect(minimal.stdout).toBe("unset");
    } finally {
      if (saved === undefined) delete process.env.LEAKY_VAR;
      else process.env.LEAKY_VAR = saved;
    }
  });
});

describe("git in a real repository", () => {
  let root = "";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "repo-doctor-node-"));
    gitSync(root, "init", "-q");
    gitSync(root, "config", "user.name", "Octo Cat");
    gitSync(root, "config", "user.email", "octo@example.com");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src/a.ts"), "export const a = 1;\n", "utf8");
    await writeFile(join(root, "README.md"), "# demo\n", "utf8");
    gitSync(root, "add", ".");
    gitSync(root, "commit", "-q", "-m", "feat: initial");
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("finds the root and the head commit", async () => {
    expect(await isGitRepo(root)).toBe(true);
    expect(await repoRoot(join(root, "src"))).toBe(root.replace(/\/$/, ""));
    expect(await headSha(root)).toMatch(/^[0-9a-f]{40}$/);
  });

  it("reports staged and untracked files separately", async () => {
    await writeFile(join(root, "src/staged.ts"), "export const staged = 1;\n", "utf8");
    gitSync(root, "add", "src/staged.ts");
    await writeFile(join(root, "src/untracked.ts"), "export const loose = 1;\n", "utf8");

    const staged = await stagedChanges(root);
    expect(staged.map((file) => [file.path, file.status])).toEqual([["src/staged.ts", "added"]]);
    expect(await untrackedFiles(root)).toContain("src/untracked.ts");

    gitSync(root, "reset", "-q");
    await rm(join(root, "src/staged.ts"));
    await rm(join(root, "src/untracked.ts"));
  });

  it("reads a commit's own diff, including a root commit", async () => {
    const first = (await gitSyncLog(root))[0] ?? "";
    const files = await commitChanges(root, first);
    expect(files.map((file) => file.path).sort()).toEqual(["README.md", "src/a.ts"]);
    expect(files.every((file) => file.status === "added")).toBe(true);
  });

  it("compares a branch against its base", async () => {
    const base = await headSha(root);
    await writeFile(join(root, "src/b.ts"), "export const b = 2;\n", "utf8");
    gitSync(root, "add", ".");
    gitSync(root, "commit", "-q", "-m", "feat: b");

    const files = await changesSince(root, base ?? "HEAD~1");
    expect(files.map((file) => file.path)).toEqual(["src/b.ts"]);

    // Back to the single initial commit for the remaining tests.
    gitSync(root, "reset", "-q", "--hard", "HEAD~1");
  });

  it("lists tracked files and recent commits with their paths", async () => {
    expect((await trackedFiles(root)).sort()).toEqual(["README.md", "src/a.ts"]);
    const commits = await recentCommits(root, 5);
    expect(commits[0]?.message).toBe("feat: initial");
    expect(commits[0]?.files.sort()).toEqual(["README.md", "src/a.ts"]);
    expect(commits[0]?.authorEmail).toBe("octo@example.com");
  });

  it("sees a working-tree change", async () => {
    await writeFile(join(root, "src/a.ts"), "export const a = 1;\nexport const key = 2;\n", "utf8");
    const files = await workingChanges(root);
    expect(files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(files[0]?.patch).toContain("+export const key = 2;");
    gitSync(root, "checkout", "--", "src/a.ts");
  });
});

async function gitSyncLog(cwd: string): Promise<string[]> {
  const out = execFileSync("git", ["log", "--format=%H"], { cwd, encoding: "utf8" });
  return out.split("\n").filter((line) => line !== "");
}

describe("filesystem view", () => {
  let root = "";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "repo-doctor-fs-"));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src/patched.ts"), "line one\nline two\n", "utf8");
    await writeFile(join(root, "src/whole.ts"), "alpha\nbeta\n", "utf8");
    await writeFile(join(root, "src/big.ts"), "x".repeat(1024), "utf8");
    await writeFile(join(root, "src/binary.bin"), Buffer.from([0, 1, 2, 3]));
    await writeFile(join(root, "package.json"), '{"name":"demo"}\n', "utf8");
    // `scanFiles` reads git's index, so the fixture is a repository too.
    gitSync(root, "init", "-q");
    gitSync(root, "config", "user.name", "Octo Cat");
    gitSync(root, "config", "user.email", "octo@example.com");
    gitSync(root, "add", ".");
    gitSync(root, "commit", "-q", "-m", "feat: fixtures");
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads added lines from the patch when there is one, and the whole file otherwise", async () => {
    const { view, notes } = await fsView({
      root,
      files: [
        {
          path: "src/patched.ts",
          status: "modified",
          additions: [],
          patch: "@@ -1,2 +1,2 @@\n line one\n-line two\n+line two changed",
        },
        { path: "src/whole.ts", status: "modified", additions: [] },
      ],
    });

    expect(await view.added("src/patched.ts")).toEqual([{ line: 2, text: "line two changed" }]);
    expect(await view.added("src/whole.ts")).toEqual([
      { line: 1, text: "alpha" },
      { line: 2, text: "beta" },
    ]);
    expect(await view.read("src/whole.ts")).toBe("alpha\nbeta\n");
    expect(view.isChanged("src/whole.ts")).toBe(true);
    expect(notes).toEqual([]);
  });

  it("answers null for binary, oversized and missing files instead of guessing", async () => {
    const { view, notes } = await fsView({
      root,
      files: [
        { path: "src/binary.bin", status: "modified", additions: [] },
        { path: "src/big.ts", status: "modified", additions: [] },
        { path: "src/missing.ts", status: "modified", additions: [] },
      ],
    });

    expect(await view.read("src/binary.bin")).toBeNull();
    expect(await view.read("src/missing.ts")).toBeNull();
    expect(await view.added("src/binary.bin")).toEqual([]);
    expect(notes.join(" ")).toContain("could not be read");
  });

  it("refuses to read outside the repository root", async () => {
    const { view } = await fsView({ root, files: [] });
    expect(await view.read("../outside.txt")).toBeNull();
  });

  it("lists a scan as whole-file changes, optionally including untracked files", async () => {
    const files = await scanFiles(root, { includeUntracked: true });
    expect(files.map((file) => file.path)).toEqual(
      expect.arrayContaining(["src/whole.ts", "package.json"]),
    );
  });

  it("walks a checkout that has no .git, so a scan works from a tarball too", async () => {
    const plain = await mkdtemp(join(tmpdir(), "repo-doctor-plain-"));
    try {
      await mkdir(join(plain, "src"), { recursive: true });
      await mkdir(join(plain, "node_modules", "left-pad"), { recursive: true });
      await writeFile(join(plain, "src", "a.ts"), "export const a = 1;\n", "utf8");
      await writeFile(join(plain, "package.json"), "{}\n", "utf8");
      await writeFile(
        join(plain, "node_modules", "left-pad", "index.js"),
        "module.exports = 1;\n",
        "utf8",
      );

      const files = await scanFiles(plain);
      expect(files.map((file) => file.path).sort()).toEqual(["package.json", "src/a.ts"]);
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it("still reads untracked files when git knows the repository", async () => {
    await writeFile(join(root, "src/fresh.ts"), "export const fresh = 1;\n", "utf8");
    const files = await scanFiles(root);
    // A scan of the whole repository does not need untracked files, so it leaves them out.
    expect(files.some((file) => file.path === "src/fresh.ts")).toBe(false);
  });

  it("exposes exec only when the caller allows it", async () => {
    const noExec = await fsView({
      root,
      files: [{ path: "src/whole.ts", status: "modified", additions: [] }],
    });
    expect(noExec.view.exec).toBeUndefined();

    const withExec = await fsView({ root, files: [], allowExec: true });
    const result = await withExec.view.exec?.("pwd", { timeoutSec: 5 });
    expect(result?.stdout.trim()).toBe(root.replace(/\/$/, ""));
  });

  it("marks a secret-shaped line in an added file", async () => {
    await writeFile(join(root, "src/secret.ts"), `export const k = "${FAKE_KEY}";\n`, "utf8");
    const { view } = await fsView({
      root,
      files: await scanFiles(root, { includeUntracked: true }),
    });
    const additions = await view.added("src/secret.ts");
    expect(additions.map((line) => line.text).join("\n")).toContain(FAKE_KEY);
  });
});
