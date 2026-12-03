import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GhClient } from "@repo-doctor/github";

/**
 * The Action's only reader is a check run, so these tests drive the real passes against a fake
 * GitHub and assert on what was published: the check name, the conclusion, the summary wording and
 * the exit state. `@actions/core` is replaced because it talks to the runner's files, not to a test.
 */

const coreState = {
  inputs: new Map<string, string>(),
  outputs: new Map<string, string>(),
  failed: null as string | null,
  warnings: [] as string[],
  info: [] as string[],
};

vi.mock("@actions/core", () => ({
  getInput: (name: string) => coreState.inputs.get(name) ?? "",
  setOutput: (name: string, value: string) => {
    coreState.outputs.set(name, value);
  },
  setFailed: (message: string) => {
    coreState.failed = message;
  },
  warning: (message: string) => {
    coreState.warnings.push(message);
  },
  info: (message: string) => {
    coreState.info.push(message);
  },
}));

const { fakeGh } = await import("../../github/test/fake.js");
const { runScanPass, loadScanConfig } = await import("../src/scan.js");
const { runCommitPass } = await import("../src/commit.js");
const { runPrPass } = await import("../src/pr.js");
const { applyInputs } = await import("../src/inputs.js");
const { loadConfig } = await import("@repo-doctor/core");
const { defaultConfig } = await import("@repo-doctor/core");

const AWS_KEY = ["AKIA", "Z7Q2M5XW", "8YV4T3KP"].join("");
const before = "1".repeat(40);
const after = "2".repeat(40);

let workspace: string;

function routes(client: Awaited<ReturnType<typeof fakeGh>>): string[] {
  return client.calls.map((call) => call.route);
}

function checkRun(client: Awaited<ReturnType<typeof fakeGh>>): Record<string, unknown> | undefined {
  return client.calls.find((call) => call.route.includes("check-runs"))?.params;
}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "repo-doctor-action-"));
  coreState.inputs.clear();
  coreState.outputs.clear();
  coreState.failed = null;
  coreState.warnings.length = 0;
  coreState.info.length = 0;
  process.env.GITHUB_WORKSPACE = workspace;
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe("the scan pass", () => {
  async function scan(client: GhClient, pass: "scheduled" | "manual" = "scheduled") {
    const loaded = await loadScanConfig(workspace);
    await runScanPass({
      client,
      owner: "o",
      repo: "r",
      workspace,
      pass,
      headSha: after,
      config: loaded.config,
      configWarnings: loaded.warnings,
      clients: {},
      baseline: loaded.baseline,
    });
  }

  it("reads the whole checkout and publishes a scan check", async () => {
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src/config.ts"), `export const KEY = "${AWS_KEY}";\n`);

    const client = fakeGh((route) => (route.includes("check-runs") ? { data: { id: 1 } } : undefined));
    await scan(client, "manual");

    const params = checkRun(client);
    expect(params?.name).toBe("repo-doctor / scan");
    expect(params?.head_sha).toBe(after);
    // The scheduled gate is `never` by default: a weekly scan reports, it does not block a release.
    expect(params?.conclusion).toBe("success");
    expect(Number(coreState.outputs.get("findings"))).toBeGreaterThan(0);
  });

  it("blocks when the scheduled pass has a gate, because a scan may be a release gate", async () => {
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src/config.ts"), `export const KEY = "${AWS_KEY}";\n`);
    await writeFile(join(workspace, ".repo-doctor.yml"), "version: 2\npasses:\n  scheduled:\n    failOn: critical\n");

    const client = fakeGh((route) => (route.includes("check-runs") ? { data: { id: 1 } } : undefined));
    await scan(client);

    expect(checkRun(client)?.conclusion).toBe("failure");
    expect(coreState.failed).toContain("repo-doctor blocked this run");
  });

  it("describes a scan as a scan, not as a diff", async () => {
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src/a.ts"), "export const a = 1;\n");

    const client = fakeGh((route) => (route.includes("check-runs") ? { data: { id: 1 } } : undefined));
    await scan(client);

    const output = checkRun(client)?.output as { summary: string } | undefined;
    expect(output?.summary).toContain("Analyzed the whole repository");
    expect(output?.summary).toContain("Scanned **1** files");
    expect(output?.summary).not.toContain("added lines");
  });

  it("writes the SARIF file and sets the outputs a workflow consumes", async () => {
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src/config.ts"), `export const KEY = "${AWS_KEY}";\n`);

    const client = fakeGh((route) => (route.includes("check-runs") ? { data: { id: 1 } } : undefined));
    coreState.inputs.set("sarif-file", "out/repo-doctor.sarif");
    await scan(client);

    expect(coreState.outputs.get("sarif")).toBe(join(workspace, "out/repo-doctor.sarif"));
    expect(coreState.outputs.get("pass")).toBe("scheduled");
    expect(Number(coreState.outputs.get("findings"))).toBeGreaterThan(0);
    const sarif = JSON.parse(await readFile(join(workspace, "out/repo-doctor.sarif"), "utf8")) as { runs: unknown[] };
    expect(sarif.runs).toHaveLength(1);
  });
});

describe("the commit pass", () => {
  it("publishes a check named for the commit pass, on the pushed sha", async () => {
    const client = fakeGh((route) => {
      if (route.includes("/compare/")) {
        return {
          data: {
            files: [{ filename: "src/config.ts", status: "added", additions: 1, deletions: 0, patch: `@@ -0,0 +1 @@\n+export const KEY = "${AWS_KEY}";\n` }],
            commits: [],
          },
        };
      }
      if (route === "GET /repos/{owner}/{repo}/commits/{ref}") {
        return {
          data: {
            sha: after,
            commit: { message: "feat: add key", author: { name: "A", date: "2026-01-01T00:00:00Z" } },
            parents: [{ sha: before }],
            files: [],
          },
        };
      }
      if (route.includes("check-runs")) return { data: { id: 1 } };
      return undefined;
    });

    const config = defaultConfig();
    await runCommitPass({
      client,
      owner: "o",
      repo: "r",
      event: {
        kind: "commit",
        before,
        after,
        ref: "refs/heads/main",
        branch: "main",
        created: false,
        forced: false,
        defaultBranch: "main",
        commits: [after],
      },
      config,
      configWarnings: [],
      clients: {},
    });

    const params = checkRun(client);
    expect(params?.name).toBe("repo-doctor / commit");
    expect(params?.head_sha).toBe(after);
    expect(params?.conclusion).toBe("failure");
    expect(coreState.outputs.get("pass")).toBe("commit");
  });

  it("passes when the diff is clean", async () => {
    const client = fakeGh((route) => {
      if (route.includes("/compare/")) {
        return {
          data: {
            files: [{ filename: "src/a.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+export const a = 1;\n" }],
            commits: [],
          },
        };
      }
      if (route === "GET /repos/{owner}/{repo}/commits/{ref}") {
        return {
          data: {
            sha: after,
            commit: { message: "feat: add a", author: { name: "A", date: "2026-01-01T00:00:00Z" } },
            parents: [{ sha: before }],
            files: [],
          },
        };
      }
      if (route.includes("check-runs")) return { data: { id: 1 } };
      return undefined;
    });

    await runCommitPass({
      client,
      owner: "o",
      repo: "r",
      event: {
        kind: "commit",
        before,
        after,
        ref: "refs/heads/main",
        branch: "main",
        created: false,
        forced: false,
        defaultBranch: "main",
        commits: [after],
      },
      config: defaultConfig(),
      configWarnings: [],
      clients: {},
    });

    expect(checkRun(client)?.conclusion).toBe("success");
    expect(coreState.failed).toBeNull();
  });
});

describe("the pull request pass", () => {
  it("posts a review and a check named for the pr pass", async () => {
    const client = fakeGh((route) => {
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}") {
        return { data: { number: 7, head: { sha: after }, base: { ref: "main" }, draft: false, title: "t", user: { login: "a" } } };
      }
      if (route.includes("/files")) {
        return {
          data: [
            { filename: "src/config.ts", status: "added", additions: 1, deletions: 0, patch: `@@ -0,0 +1 @@\n+export const KEY = "${AWS_KEY}";\n` },
          ],
        };
      }
      if (route.includes("/reviews") && route.startsWith("GET")) return { data: [] };
      if (route.includes("/reviews")) return { data: { id: 5 } };
      if (route.includes("/comments")) return { data: [] };
      if (route.includes("check-runs")) return { data: { id: 1 } };
      return undefined;
    });

    const parsed = await loadConfig(async () => null);
    const inputWarnings: string[] = [];
    const config = applyInputs(parsed.config, inputWarnings);

    await runPrPass({
      client,
      owner: "o",
      repo: "r",
      number: 7,
      pull: { headSha: after, baseRef: "main", isDraft: false, title: "t", author: "a" },
      config,
      configWarnings: inputWarnings,
      clients: {},
    });

    expect(routes(client).some((route) => route.includes("/reviews"))).toBe(true);
    expect(checkRun(client)?.name).toBe("repo-doctor / pr");
    expect(checkRun(client)?.head_sha).toBe(after);
    expect(coreState.failed).toContain("blocked this run");
  });
});

describe("applyInputs", () => {
  it("applies fail-on to both the pr and commit passes, whichever runs", () => {
    coreState.inputs.set("fail-on", "high");
    const warnings: string[] = [];
    const config = applyInputs(defaultConfig(), warnings);
    expect(config.passes.pr.failOn).toBe("high");
    expect(config.passes.commit.failOn).toBe("high");
    expect(warnings).toEqual([]);
  });

  it("turns the AI review and OSV off from inputs", () => {
    coreState.inputs.set("ai-review", "false");
    coreState.inputs.set("osv", "false");
    const config = applyInputs(defaultConfig(), []);
    expect(config.rules["AIR-001"]).toBe("off");
    expect(config.rules["DEP-*"]).toBe("off");
  });

  it("records a bad input as a note instead of failing the job", () => {
    coreState.inputs.set("fail-on", "sometimes");
    coreState.inputs.set("osv", "maybe");
    const warnings: string[] = [];
    applyInputs(defaultConfig(), warnings);
    expect(warnings.join(" ")).toContain("sometimes");
    expect(warnings.join(" ")).toContain("maybe");
  });
});
