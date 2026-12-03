/**
 * VER — the pack that runs the repository's own commands.
 *
 * These tests are about the pipeline rather than any one rule: which command runs, in what order,
 * what a failure stops, and what the report says about it. Every case here uses a fake shell, so
 * nothing in this file runs anything.
 */

import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  memoryView,
  parseConfig,
  runRules,
  type Config,
  type ExecClient,
  type ExecResult,
  type Finding,
} from "@repo-doctor/core";
import { RULES } from "../src/registry.js";
import { VERIFY_ORDER, firstError, redact, verifyReport } from "../src/ver/verify.js";

const MANIFEST = JSON.stringify({
  name: "demo",
  scripts: { lint: "eslint .", typecheck: "tsc --noEmit", test: "vitest run", build: "tsc -b" },
});

/** A shell that answers from a table and remembers what it was asked, in order. */
function fakeShell(table: Record<string, Partial<ExecResult>> = {}): ExecClient & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async run(cmd: string) {
      calls.push(cmd);
      const entry = table[cmd];
      return { code: 0, stdout: "", stderr: "", ...entry };
    },
  };
}

function viewWith(files: Record<string, string | null>) {
  return memoryView(
    Object.entries(files).map(([path, content]) => ({
      path,
      ...(content === null ? {} : { content }),
    })),
  );
}

const repo = () =>
  viewWith({ "package.json": MANIFEST, "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });

function configOf(yaml: readonly string[]): Config {
  return parseConfig(["version: 2", ...yaml, ""].join("\n")).config;
}

async function review(
  ids: readonly string[],
  config: Config,
  exec: ExecClient,
  view = repo(),
): Promise<{ findings: Finding[]; notes: string[] }> {
  return runRules({ pass: "pr", view, config, rules: RULES, only: ids, clients: { exec } });
}

describe("the pipeline", () => {
  it("installs first and then runs the scripts the manifest declares", async () => {
    const shell = fakeShell();
    await review(["VER-004"], defaultConfig(), shell);
    expect(shell.calls).toEqual([
      "pnpm install --frozen-lockfile",
      "pnpm lint",
      "pnpm typecheck",
      "pnpm test",
      "pnpm build",
    ]);
    expect(VERIFY_ORDER).toEqual(["install", "lint", "typecheck", "test", "build"]);
  });

  it("runs nothing for a script the repository does not have", async () => {
    const view = viewWith({
      "package.json": JSON.stringify({ name: "demo", scripts: { build: "tsc -b" } }),
      "pnpm-lock.yaml": "",
    });
    const shell = fakeShell();
    await review(["VER-004"], defaultConfig(), shell, view);
    expect(shell.calls).toEqual(["pnpm install --frozen-lockfile", "pnpm build"]);
  });

  it("lets an override choose the command", async () => {
    const config = configOf(["verify:", "  commands:", "    build: make dist", ""]);
    const shell = fakeShell();
    await review(["VER-004"], config, shell);
    expect(shell.calls).toContain("make dist");
    expect(shell.calls).not.toContain("pnpm build");
  });

  it("lets an empty override switch one step off without switching the pack off", async () => {
    const config = configOf(["verify:", "  commands:", "    lint: ''", ""]);
    const shell = fakeShell();
    await review(["VER-002"], config, shell);
    expect(shell.calls).not.toContain("pnpm lint");
    expect(shell.calls).toContain("pnpm typecheck");
  });

  it("stops at the first failure instead of reporting the same cause five times", async () => {
    const shell = fakeShell({ "pnpm lint": { code: 1, stdout: "error: 1 problem" } });
    const { findings } = await review(["VER-002", "VER-003", "VER-005"], defaultConfig(), shell);
    expect(shell.calls).toEqual(["pnpm install --frozen-lockfile", "pnpm lint"]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.ruleId).toBe("VER-002");
  });

  it("runs the pipeline once however many rules ask for it", async () => {
    const shell = fakeShell();
    const { findings } = await review(
      ["VER-001", "VER-002", "VER-003", "VER-004", "VER-005"],
      defaultConfig(),
      shell,
    );
    expect(findings).toEqual([]);
    expect(shell.calls).toHaveLength(5);
  });

  it("is memoised on the view, so a second rule sees the same report", async () => {
    const shell = fakeShell();
    const ctx = {
      view: repo(),
      config: defaultConfig(),
      clients: { exec: shell },
      note: () => {},
      files: [],
      pass: "pr" as const,
    };
    const first = await verifyReport(ctx as never);
    const second = await verifyReport(ctx as never);
    expect(second).toBe(first);
    expect(shell.calls).toHaveLength(5);
  });

  it("skips itself, with a note, when the pass has no shell", async () => {
    const { findings, notes } = await runRules({
      pass: "pr",
      view: repo(),
      config: defaultConfig(),
      rules: RULES,
      only: ["VER-004"],
      clients: {},
    });
    expect(findings).toEqual([]);
    expect(notes.join(" ")).toContain("no shell");
  });

  it("says nothing when there is nothing to run", async () => {
    const shell = fakeShell();
    const view = viewWith({ "main.go": "package main\n" });
    const { findings, notes } = await review(["VER-004"], defaultConfig(), shell, view);
    expect(findings).toEqual([]);
    expect(shell.calls).toEqual([]);
    expect(notes.join(" ")).toContain("declares no package manager");
  });
});

/** Assembled from parts: a test about redaction must not leave the token it redacts behind. */
const FAKE_TOKEN = ["ghp", "0123456789abcdefghij"].join("_");
const FAKE_OPENAI_KEY = ["sk", "0123456789abcdefghij"].join("-");

describe("what a failure says", () => {
  it("reports the failing step with the command and the first error", async () => {
    const shell = fakeShell({
      "pnpm build": { code: 2, stdout: "src/format.ts(3,1): error TS2304: Cannot find name 'x'." },
    });
    const { findings, notes } = await review(["VER-004"], defaultConfig(), shell);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: "VER-004",
      file: "package.json",
      line: 1,
      severity: "critical",
      confidence: "high",
      title: "pnpm build failed",
    });
    expect(findings[0]?.why).toContain("TS2304");
    // The steps that passed did run: the note is what makes a red check believable.
    expect(notes.join(" ")).toContain("passed before the failure");
  });

  it("names a timeout as a timeout", async () => {
    const shell = fakeShell({ "pnpm test": { code: 124 } });
    const { findings } = await review(["VER-005"], defaultConfig(), shell);
    expect(findings[0]?.title).toContain("timed out");
  });

  it("never repeats a credential it read out of the output", async () => {
    const shell = fakeShell({
      "pnpm test": { code: 1, stdout: `error: token ${FAKE_TOKEN} leaked` },
    });
    const { findings } = await review(["VER-005"], defaultConfig(), shell);
    expect(findings[0]?.why).not.toContain(FAKE_TOKEN);
    expect(findings[0]?.why).toContain("[redacted]");
  });
});

describe("firstError", () => {
  it("prefers a line that names an error and skips a stack frame", () => {
    const result: ExecResult = {
      code: 1,
      stderr: "at Object.<anonymous> (src/a.ts:3:1)\n  FAIL src/a.test.ts\n  AssertionError: nope",
      stdout: "",
    };
    expect(firstError(result)).toBe("FAIL src/a.test.ts");
  });

  it("falls back to the first line printed at all", () => {
    expect(firstError({ code: 1, stderr: "", stdout: "\n  something odd  \n" })).toBe(
      "something odd",
    );
  });

  it("is empty when the command printed nothing", () => {
    expect(firstError({ code: 1, stderr: "", stdout: "" })).toBe("");
  });
});

describe("redact", () => {
  it("masks the shapes a command prints when it fails", () => {
    expect(redact(FAKE_TOKEN)).toBe("[redacted]");
    expect(redact(FAKE_OPENAI_KEY)).toBe("[redacted]");
    expect(redact("Authorization: Bearer abcdefghijkl")).toBe("Authorization: Bearer [redacted]");
    expect(redact("NPM_TOKEN=abc123")).toBe("NPM_TOKEN=[redacted]");
  });

  it("leaves ordinary text alone", () => {
    expect(redact("2 tests failed in src/cart.test.ts")).toBe("2 tests failed in src/cart.test.ts");
  });
});
