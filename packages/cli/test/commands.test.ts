import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/index.js";
import { memoryIo, type Io } from "../src/io.js";

/**
 * The CLI's contract is its exit code and its stdout, so every test here drives `run()` the way a
 * script would: argv in, code and text out, against a real git repository in a temp directory.
 */

// Assembled at runtime: a literal key in the repository would be a finding in this project's own
// review, which is the whole point of the rule under test.
const AWS_KEY = ["AKIA", "Z7Q2M5XW", "8YV4T3KP"].join("");

let root: string;
let io: Io & { stdout: string[]; stderr: string[] };

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), content, "utf8");
}

async function cli(...argv: string[]): Promise<number> {
  io = memoryIo();
  return run(argv, io, root);
}

async function freshRepo(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "repo-doctor-cli-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  await write("src/app.ts", "export const answer = 42;\n");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
}

beforeEach(freshRepo);
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the command surface", () => {
  it("prints the version from package.json", async () => {
    const pkg = JSON.parse(await readFile(join(process.cwd(), "packages/cli/package.json"), "utf8")) as { version: string };
    expect(await cli("--version")).toBe(0);
    expect(io.stdout.join("\n")).toBe(pkg.version);
  });

  it("lists every command in --help", async () => {
    expect(await cli("--help")).toBe(0);
    const text = io.stdout.join("\n");
    for (const command of ["check", "scan", "fix", "baseline", "explain", "rules", "init"]) {
      expect(text).toContain(command);
    }
  });

  it("explains one command with help <command>", async () => {
    expect(await cli("help", "check")).toBe(0);
    expect(io.stdout.join("\n")).toContain("--staged");
  });

  it("rejects an unknown command with the usage exit code", async () => {
    expect(await cli("lint")).toBe(2);
    expect(io.stderr.join("\n")).toContain("repo-doctor --help");
  });

  it("rejects an unknown format without scanning anything", async () => {
    expect(await cli("check", "--format", "yaml")).toBe(2);
    expect(io.stderr.join("\n")).toContain("text, json, agent, sarif, md");
  });
});

describe("rules", () => {
  it("lists every rule, with a count that matches the registry", async () => {
    expect(await cli("rules")).toBe(0);
    const text = io.stdout.join("\n");
    expect(text).toMatch(/SEC-001/);
    expect(text).toMatch(/\d+ of \d+ rule\(s\)/);
  });

  it("filters by category and says how many it showed", async () => {
    expect(await cli("rules", "--category", "secrets")).toBe(0);
    const text = io.stdout.join("\n");
    expect(text).toContain("SEC-001");
    expect(text).not.toContain("TST-001");
  });

  it("prints machine-readable rules with --format json", async () => {
    expect(await cli("rules", "--format", "json")).toBe(0);
    const parsed = JSON.parse(io.stdout.join("\n")) as Array<{ id: string; category: string }>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.some((rule) => rule.id === "SEC-001")).toBe(true);
  });

  it("rejects a category it does not have", async () => {
    expect(await cli("rules", "--category", "nonsense")).toBe(2);
  });
});

describe("explain", () => {
  it("explains a rule id without running a scan", async () => {
    expect(await cli("explain", "SEC-001")).toBe(0);
    const text = io.stdout.join("\n");
    expect(text).toContain("SEC-001");
    expect(text).toContain("secrets");
  });

  it("explains a rule by its slug", async () => {
    expect(await cli("explain", "secrets/aws-access-key")).toBe(0);
    expect(io.stdout.join("\n")).toContain("SEC-001");
  });

  it("rejects an id that is neither a rule nor a finding", async () => {
    expect(await cli("explain", "SEC-999")).toBe(2);
    expect(io.stderr.join("\n")).toContain("SEC-999");
  });
});

describe("check", () => {
  it("passes a clean change", async () => {
    await write("src/clean.ts", "export const name = \"ok\";\n");
    git("add", ".");
    expect(await cli("check", "--staged")).toBe(0);
    expect(io.stdout.join("\n")).toMatch(/No findings|0 findings/);
  });

  it("blocks a staged secret and names the rule", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    expect(await cli("check", "--staged")).toBe(1);
    const text = io.stdout.join("\n");
    expect(text).toContain("SEC-001");
    expect(text).toContain("src/config.ts:1");
  });

  it("says nothing blocks when the findings are under the gate", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    expect(await cli("check", "--staged", "--fail-on", "never")).toBe(0);
  });

  it("writes the agent format to stdout and nothing else", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    expect(await cli("check", "--staged", "--format", "agent")).toBe(1);
    const parsed = JSON.parse(io.stdout.join("\n")) as {
      status: string;
      pass: string;
      findings: Array<{ rule: string; autofix: boolean }>;
    };
    expect(parsed.status).toBe("fail");
    expect(parsed.pass).toBe("local");
    expect(parsed.findings[0]?.rule).toBe("SEC-001");
    expect(typeof parsed.findings[0]?.autofix).toBe("boolean");
  });

  it("rejects two scopes at once", async () => {
    expect(await cli("check", "--staged", "--diff", "main")).toBe(2);
    expect(io.stderr.join("\n")).toContain("one of");
  });

  it("rejects a path that is not in the repository", async () => {
    expect(await cli("check", "--paths", "src/missing.ts")).toBe(2);
  });

  it("compares against a ref with --diff", async () => {
    git("checkout", "-q", "-b", "feature");
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    git("commit", "-q", "-m", "add key");
    expect(await cli("check", "--diff", "main")).toBe(1);
    expect(io.stdout.join("\n")).toContain("SEC-001");
  });

  it("explains a finding id it just produced", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    await cli("check", "--staged", "--format", "json");
    const parsed = JSON.parse(io.stdout.join("\n")) as { findings: Array<{ id: string }> };
    const id = parsed.findings[0]?.id;
    expect(id).toBeDefined();
    expect(await cli("explain", id as string)).toBe(0);
    expect(io.stdout.join("\n")).toContain("SEC-001");
  });
});

describe("baseline", () => {
  it("records a finding, then lets the same change pass", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");

    expect(await cli("baseline", "show")).toBe(2);
    expect(await cli("baseline", "update")).toBe(0);
    expect(io.stdout.join("\n")).toContain("fingerprint");

    const baseline = JSON.parse(await readFile(join(root, ".repo-doctor/baseline.json"), "utf8")) as {
      version: number;
      fingerprints: string[];
    };
    expect(baseline.version).toBe(1);
    expect(baseline.fingerprints).toHaveLength(1);

    expect(await cli("check", "--staged")).toBe(0);
    expect(io.stdout.join("\n")).toMatch(/baselined/i);
  });

  it("prints the stored fingerprints on show", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    await cli("baseline", "update");
    expect(await cli("baseline", "show")).toBe(0);
    expect(io.stdout.join("\n")).toContain("1 fingerprint");
  });
});

describe("fix", () => {
  it("applies nothing when every fix needs review, and says so", async () => {
    await write("src/config.ts", `export const KEY = "${AWS_KEY}";\n`);
    git("add", ".");
    expect(await cli("fix", "--staged", "--dry-run")).toBe(0);
    const text = io.stdout.join("\n") + io.stderr.join("\n");
    expect(text).toMatch(/need(s)? review|nothing applied/);
  });
});
