import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "@repo-doctor/core";
import { run } from "../src/index.js";
import { memoryIo, type Io } from "../src/io.js";
import {
  AGENTS_END,
  AGENTS_START,
  CONFIG_PATH,
  HOOK_PATH,
  WORKFLOW_PATH,
  agentsBlock,
  configTemplate,
  hookTemplate,
  mergeAgentsBlock,
  workflowTemplate,
} from "../src/init/scaffold.js";

let root: string;
let io: Io & { stdout: string[]; stderr: string[] };

async function cli(...argv: string[]): Promise<number> {
  io = memoryIo();
  return run(argv, io, root);
}

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), content, "utf8");
}

async function exists(path: string): Promise<boolean> {
  return access(join(root, path)).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "repo-doctor-init-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  await write("src/app.ts", "export const answer = 42;\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("templates", () => {
  it.each(["vibecoder", "strict", "minimal"] as const)("writes a %s config that parses", (preset) => {
    const parsed = parseConfig(configTemplate(preset));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.config.version).toBe(2);
    expect(parsed.config.preset).toBe(preset);
  });

  it("starts a workflow on push, pull_request, schedule and workflow_dispatch", () => {
    const workflow = workflowTemplate();
    for (const event of ["push", "pull_request", "schedule", "workflow_dispatch"]) {
      expect(workflow).toContain(event);
    }
    // `pass: auto` is what makes one workflow correct for all four.
    expect(workflow).toContain("pass: auto");
  });

  it("writes a hook that checks the staged change and can be skipped", () => {
    const hook = hookTemplate();
    expect(hook).toContain("repo-doctor check --staged");
    expect(hook).toContain("REPO_DOCTOR_SKIP");
    // A machine without the tool must be able to commit: the hook is a guard, not a dependency.
    expect(hook).toContain("command -v");
    expect(hook).toContain("exit 0");
  });
});

describe("the AGENTS.md block", () => {
  it("creates the block when there is no file", () => {
    const merged = mergeAgentsBlock(null);
    expect(merged.kind).toBe("created");
    expect(merged.text.startsWith(AGENTS_START)).toBe(true);
    expect(merged.text.trimEnd().endsWith(AGENTS_END)).toBe(true);
  });

  it("appends to a file that has no block, keeping what was there", () => {
    const merged = mergeAgentsBlock("# My agents\n\nBe careful.\n");
    expect(merged.kind).toBe("updated");
    expect(merged.text.startsWith("# My agents\n\nBe careful.\n")).toBe(true);
    expect(merged.text).toContain(AGENTS_START);
  });

  it("replaces only the block when it is already there", () => {
    const existing = `# Mine\n\n${AGENTS_START}\nstale\n${AGENTS_END}\n\n## After\n`;
    const merged = mergeAgentsBlock(existing);
    expect(merged.kind).toBe("updated");
    expect(merged.text).toContain("# Mine");
    expect(merged.text).toContain("## After");
    expect(merged.text).not.toContain("stale");
  });

  it("is unchanged on a second run, which is what makes init idempotent", () => {
    const once = mergeAgentsBlock(agentsBlock());
    expect(once.kind).toBe("unchanged");
    expect(once.text).toBe(agentsBlock());
  });

  it("refuses to guess when only one marker is present", () => {
    const merged = mergeAgentsBlock(`# Mine\n\n${AGENTS_START}\nno end marker\n`);
    expect(merged.kind).toBe("conflict");
    if (merged.kind === "conflict") expect(merged.reason).toContain("marker");
  });
});

describe("init", () => {
  it("writes the four files and points git at the hooks directory", async () => {
    expect(await cli("init")).toBe(0);
    expect(await exists(CONFIG_PATH)).toBe(true);
    expect(await exists(WORKFLOW_PATH)).toBe(true);
    expect(await exists(HOOK_PATH)).toBe(true);
    expect(await exists("AGENTS.md")).toBe(true);
    expect(execFileSync("git", ["config", "core.hooksPath"], { cwd: root, encoding: "utf8" }).trim()).toBe(".githooks");
  });

  it("is idempotent: a second run changes nothing and says so", async () => {
    await cli("init");
    const first = await readFile(join(root, CONFIG_PATH), "utf8");
    expect(await cli("init")).toBe(0);
    expect(io.stdout.join("\n")).toContain("unchanged");
    expect(await readFile(join(root, CONFIG_PATH), "utf8")).toBe(first);
  });

  it("keeps a file it did not write, unless --force", async () => {
    await write(CONFIG_PATH, "version: 2\npreset: strict\npasses:\n  commit:\n    failOn: high\n");
    expect(await cli("init")).toBe(0);
    expect(io.stdout.join("\n")).toContain("skipped");
    expect(await readFile(join(root, CONFIG_PATH), "utf8")).toContain("failOn: high");
    expect(await cli("init", "--force")).toBe(0);
    expect(await readFile(join(root, CONFIG_PATH), "utf8")).toContain("preset: vibecoder");
  });

  it("honours --preset and the --no-* switches", async () => {
    expect(await cli("init", "--preset", "minimal", "--no-workflow", "--no-hook", "--no-agents-md")).toBe(0);
    expect(await readFile(join(root, CONFIG_PATH), "utf8")).toContain("preset: minimal");
    expect(await exists(WORKFLOW_PATH)).toBe(false);
    expect(await exists(HOOK_PATH)).toBe(false);
    expect(await exists("AGENTS.md")).toBe(false);
  });

  it("writes no hook in a directory that is not a git repository", async () => {
    const plain = await mkdtemp(join(tmpdir(), "repo-doctor-plain-"));
    try {
      io = memoryIo();
      expect(await run(["init"], io, plain)).toBe(0);
      expect(io.stdout.join("\n")).toContain("not a git repository");
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it("reports the settings an old .prdoctor.yml holds", async () => {
    await write(".prdoctor.yml", "failOn: high\nrules:\n  secrets:\n    enabled: false\nignorePaths:\n  - examples/**\n");
    expect(await cli("init")).toBe(0);
    const text = io.stdout.join("\n");
    expect(text).toContain(".prdoctor.yml");
    expect(text).toContain("failOn was `high`");
    expect(text).toContain("examples/**");
  });
});

describe("init --migrate", () => {
  const legacy = [
    "failOn: high",
    "ignorePaths:",
    "  - examples/**",
    "ignoreRules:",
    "  - SEC-002",
    "rules:",
    "  secrets:",
    "    enabled: true",
  ].join("\n");

  it("copies the old settings into a version 2 file that parses back to the same config", async () => {
    await write(".prdoctor.yml", legacy);
    expect(await cli("init", "--migrate")).toBe(0);

    const migrated = await readFile(join(root, CONFIG_PATH), "utf8");
    const parsed = parseConfig(migrated);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.config.version).toBe(2);
    expect(parsed.config.passes.commit.failOn).toBe("high");
    expect(parsed.config.ignore.paths).toContain("examples/**");
    expect(parsed.config.ignore.rules).toContain("SEC-002");
    expect(io.stdout.join("\n")).toContain("delete `.prdoctor.yml`");
    // The old file is left alone: deleting a file the user wrote is not init's call.
    expect(await exists(".prdoctor.yml")).toBe(true);
  });

  it("says so when there is nothing to migrate", async () => {
    expect(await cli("init", "--migrate")).toBe(2);
    expect(io.stderr.join("\n")).toContain("nothing to migrate");
  });
});
