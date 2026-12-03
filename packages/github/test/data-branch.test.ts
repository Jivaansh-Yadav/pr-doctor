import { describe, expect, it } from "vitest";
import { writeFileToBranch } from "../src/data-branch.js";
import { callsTo, fakeGh } from "./fake.js";

const args = {
  owner: "acme",
  repo: "api",
  branch: "repo-doctor-data",
  path: "repo-doctor-badge.json",
  content: '{"schemaVersion":1}\n',
  message: "chore: update the badge",
};

const HEAD = "a".repeat(40);
const TREE = "b".repeat(40);
const BLOB = "c".repeat(40);
const COMMIT = "d".repeat(40);

/** A fake tree holding `sha` at `path`. */
function treeWith(sha: string) {
  return { data: { tree: [{ path: args.path, sha, type: "blob" }] } };
}

describe("writeFileToBranch", () => {
  it("creates an orphan branch, its first commit and the ref", async () => {
    const client = fakeGh((route, params) => {
      if (route.startsWith("GET") && route.includes("/git/ref/")) return { status: 404, data: {} };
      if (route.includes("/git/blobs")) return { data: { sha: BLOB } };
      if (route.includes("/git/trees")) return { data: { sha: TREE } };
      if (route.includes("/git/commits")) return { data: { sha: COMMIT } };
      if (route.startsWith("POST") && route.endsWith("/git/refs"))
        return { data: { ref: params?.ref } };
      return { data: {} };
    });

    const result = await writeFileToBranch(client, args);
    expect(result).toEqual({ changed: true, commitSha: COMMIT });

    const commit = callsTo(client, "POST /repos/{owner}/{repo}/git/commits")[0];
    expect(commit?.params?.parents).toEqual([]);

    const tree = callsTo(client, "POST /repos/{owner}/{repo}/git/trees")[0];
    expect(tree?.params?.base_tree).toBeUndefined();

    const ref = callsTo(client, "POST /repos/{owner}/{repo}/git/refs")[0];
    expect(ref?.params).toMatchObject({
      ref: "refs/heads/repo-doctor-data",
      sha: COMMIT,
    });
    expect(callsTo(client, "PATCH")).toHaveLength(0);
  });

  it("adds a commit on top of the existing branch", async () => {
    const client = fakeGh((route) => {
      if (route.includes("/git/ref/")) return { data: { object: { sha: HEAD } } };
      if (route.includes("/git/commits/{commit_sha}") && route.startsWith("GET")) {
        return { data: { tree: { sha: TREE } } };
      }
      if (route.includes("/git/trees/{tree_sha}")) return treeWith("a-different-blob");
      if (route.includes("/git/blobs")) return { data: { sha: BLOB } };
      if (route.includes("/git/trees")) return { data: { sha: "e".repeat(40) } };
      if (route.includes("/git/commits")) return { data: { sha: COMMIT } };
      return { data: {} };
    });

    const result = await writeFileToBranch(client, args);
    expect(result.changed).toBe(true);

    const commit = callsTo(client, "POST /repos/{owner}/{repo}/git/commits")[0];
    expect(commit?.params?.parents).toEqual([HEAD]);

    const patch = callsTo(client, "PATCH /repos/{owner}/{repo}/git/refs/{ref}")[0];
    expect(patch?.params).toMatchObject({ ref: "heads/repo-doctor-data", sha: COMMIT });
  });

  it("makes no commit when the file already holds this exact content", async () => {
    const client = fakeGh((route) => {
      if (route.includes("/git/ref/")) return { data: { object: { sha: HEAD } } };
      if (route.includes("/git/commits/{commit_sha}") && route.startsWith("GET")) {
        return { data: { tree: { sha: TREE } } };
      }
      if (route.includes("/git/trees/{tree_sha}")) return treeWith(BLOB);
      if (route.includes("/git/blobs")) return { data: { sha: BLOB } };
      return { data: {} };
    });

    const result = await writeFileToBranch(client, args);
    expect(result).toEqual({ changed: false, commitSha: HEAD });
    expect(callsTo(client, "POST")).toHaveLength(1); // the blob probe only
  });

  it("refuses to guess when the ref payload is unreadable", async () => {
    const client = fakeGh((route) =>
      route.includes("/git/ref/") ? { data: { nonsense: true } } : { data: {} },
    );

    // Treating an unreadable ref as "no branch" would try to create one that exists and bury the
    // real error under a 422, so this throws and the caller turns it into a note.
    await expect(writeFileToBranch(client, args)).rejects.toThrow(/ref could not be read/);
  });
});
