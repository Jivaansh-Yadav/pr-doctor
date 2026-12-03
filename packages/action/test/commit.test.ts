import { describe, expect, it } from "vitest";
import type { GhClient } from "@repo-doctor/github";
import { fakeGh } from "../../github/test/fake.js";
import { loadCommitConfig, resolveCommitDiff } from "../src/commit.js";

const before = "1".repeat(40);
const after = "2".repeat(40);
const parent = "3".repeat(40);

interface CompareFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

function file(name: string, patch = "@@ -0,0 +1 @@\n+const a = 1;\n"): CompareFile {
  return { filename: name, status: "added", additions: 1, deletions: 0, patch };
}

function commitDetail(sha: string, parents: string[], files: CompareFile[] = []): Record<string, unknown> {
  return {
    sha,
    commit: { message: `commit ${sha.slice(0, 4)}`, author: { name: "A", date: "2026-01-01T00:00:00Z" } },
    parents: parents.map((parent) => ({ sha: parent })),
    files,
  };
}

/** A client whose answers are keyed by route, so a test states only what it cares about. */
function client(answers: {
  compare?: (before: string, after: string) => unknown;
  commit?: (sha: string) => unknown;
  file?: (ref: string, path: string) => unknown;
}): GhClient {
  return fakeGh((route, params) => {
    if (route.includes("/compare/") && answers.compare) {
      const [from, to] = String(params?.basehead ?? "").split("...");
      return { data: answers.compare(from ?? "", to ?? "") };
    }
    if (route === "GET /repos/{owner}/{repo}/commits/{ref}" && answers.commit) {
      return { data: answers.commit(String(params?.ref ?? "")) };
    }
    if (route.includes("/contents/") && answers.file) {
      return { data: answers.file(String(params?.ref ?? ""), String(params?.path ?? "")) };
    }
    return { status: 404, data: {} };
  }) as unknown as GhClient;
}

describe("resolveCommitDiff", () => {
  it("compares before...after when the push reported both", async () => {
    const diff = await resolveCommitDiff(
      client({ compare: () => ({ files: [file("src/a.ts")], commits: [] }) }),
      { owner: "o", repo: "r", before, after, commits: [after] },
    );
    expect(diff.files).toHaveLength(1);
    expect(diff.base).toBe(before);
  });

  it("compares against the parent of the oldest commit for a new branch", async () => {
    const seen: string[] = [];
    const diff = await resolveCommitDiff(
      client({
        commit: (sha) => commitDetail(sha, [parent]),
        compare: (from, to) => {
          seen.push(`${from}...${to}`);
          return { files: [file("src/new.ts")], commits: [] };
        },
      }),
      { owner: "o", repo: "r", before: null, after, commits: [after] },
    );
    expect(seen).toEqual([`${parent}...${after}`]);
    expect(diff.parentOfOldest).toBe(parent);
    expect(diff.files).toHaveLength(1);
  });

  it("merges the commit patches when the branch starts at a root commit", async () => {
    const diff = await resolveCommitDiff(
      client({
        commit: (sha) => commitDetail(sha, [], [file(`src/${sha.slice(0, 1)}.ts`)]),
      }),
      { owner: "o", repo: "r", before: null, after, commits: [after, "4".repeat(40)] },
    );
    expect(diff.files.map((entry) => entry.path).sort()).toEqual(["src/2.ts", "src/4.ts"]);
    expect(diff.notes.join(" ")).toContain("root commit");
  });

  it("falls back to the commits when the compare comes back empty", async () => {
    const diff = await resolveCommitDiff(
      client({
        compare: () => ({ files: [], commits: [] }),
        commit: (sha) => commitDetail(sha, [parent], [file(`src/${sha.slice(0, 1)}.ts`)]),
      }),
      { owner: "o", repo: "r", before, after, commits: [after] },
    );
    expect(diff.files.map((entry) => entry.path)).toEqual(["src/2.ts"]);
    expect(diff.notes.join(" ")).toContain("used as the diff");
  });

  it("says so rather than reporting a clean push when there is nothing to read", async () => {
    const diff = await resolveCommitDiff(client({}), { owner: "o", repo: "r", before: null, after, commits: [] });
    expect(diff.files).toEqual([]);
    expect(diff.notes.join(" ")).toContain("No commits were reported");
  });
});

describe("loadCommitConfig", () => {
  it("reads the config from the commit before the push", async () => {
    const refs: string[] = [];
    const loaded = await loadCommitConfig(
      client({
        file: (ref) => {
          refs.push(ref);
          return {
            type: "file",
            encoding: "base64",
            content: Buffer.from("version: 2\npasses:\n  commit:\n    failOn: high\n").toString("base64"),
          };
        },
      }),
      { owner: "o", repo: "r", before, defaultBranch: "main" },
    );
    expect(refs.every((ref) => ref === before)).toBe(true);
    expect(loaded.config.passes.commit.failOn).toBe("high");
  });

  it("reads the default branch for a new branch, and says that it did", async () => {
    const refs: string[] = [];
    const loaded = await loadCommitConfig(
      client({
        file: (ref) => {
          refs.push(ref);
          return null;
        },
      }),
      { owner: "o", repo: "r", before: null, defaultBranch: "main" },
    );
    expect(new Set(refs)).toEqual(new Set(["main"]));
    expect(loaded.warnings.join(" ")).toContain("read from `main`");
  });

  it("uses the defaults when there is neither a previous commit nor a default branch", async () => {
    const loaded = await loadCommitConfig(client({}), { owner: "o", repo: "r", before: null, defaultBranch: null });
    expect(loaded.config.version).toBe(2);
    expect(loaded.warnings.join(" ")).toContain("default configuration");
  });
});
