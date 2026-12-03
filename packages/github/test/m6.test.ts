import { describe, expect, it } from "vitest";
import { getFileAtRef, getPullRequest, getRepository, listPullFiles, MAX_PULL_FILES } from "../src/pulls.js";
import { completeCheck, publishCheck, startCheck } from "../src/checks.js";
import { postIssueComment, publishReview } from "../src/reviews.js";
import { getPermission, hasWriteAccess } from "../src/permissions.js";
import { retryDelayMs, withRetry } from "../src/retry.js";
import { GITHUB_REQUEST_TIMEOUT_MS, withTimeout } from "../src/auth.js";
import { parsePatch } from "@repo-doctor/core";
import type { ReviewComment } from "@repo-doctor/core";
import { callsTo, fakeGh } from "./fake.js";

const ref = { owner: "acme", repo: "api", pullNumber: 7 };

function pullFiles(count: number, withPatch = true) {
  return Array.from({ length: count }, (_, index) => ({
    filename: `src/file-${index}.ts`,
    status: "modified",
    patch: withPatch ? `@@ -1 +1,2 @@\n a\n+b${index}` : undefined,
  }));
}

describe("listPullFiles", () => {
  it("paginates until a short page", async () => {
    const client = fakeGh((_route, params) => {
      const page = Number(params?.page ?? 1);
      return { data: page === 1 ? pullFiles(100) : pullFiles(2) };
    });

    const { files, notes } = await listPullFiles(client, ref);
    expect(files).toHaveLength(102);
    expect(files[0]?.path).toBe("src/file-0.ts");
    expect(notes).toEqual([]);
    expect(client.calls.map((call) => call.params?.page)).toEqual([1, 2]);
  });

  it("skips files without a patch and says how many", async () => {
    const client = fakeGh(() => ({
      data: [
        { filename: "logo.png", status: "added" },
        { filename: "src/a.ts", status: "modified", patch: "@@ -1 +1,2 @@\n a\n+b" },
      ],
    }));

    const { files, notes } = await listPullFiles(client, ref);
    expect(files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(notes[0]).toContain("1 file skipped");
  });

  it("caps at 300 files", async () => {
    const client = fakeGh(() => ({ data: pullFiles(100) }));
    const { files, notes } = await listPullFiles(client, ref);
    expect(files).toHaveLength(MAX_PULL_FILES);
    expect(notes[0]).toContain("first 300");
  });

  it("survives a malformed payload", async () => {
    const client = fakeGh(() => ({ data: "not-an-array" }));
    const { files } = await listPullFiles(client, ref);
    expect(files).toEqual([]);
  });
});

describe("getFileAtRef", () => {
  it("returns null for a 404", async () => {
    const client = fakeGh(() => ({ status: 404 }));
    expect(await getFileAtRef(client, { owner: "a", repo: "b", path: ".prdoctor.yml", ref: "main" })).toBeNull();
  });

  it("decodes base64 file content", async () => {
    const content = Buffer.from("failOn: high\n", "utf8").toString("base64");
    const client = fakeGh(() => ({ data: { type: "file", encoding: "base64", content: `${content.slice(0, 4)}\n${content.slice(4)}` } }));
    expect(await getFileAtRef(client, { owner: "a", repo: "b", path: ".prdoctor.yml", ref: "main" })).toBe("failOn: high\n");
    expect(client.calls[0]?.params).toMatchObject({ path: ".prdoctor.yml", ref: "main" });
  });

  it("returns null for directories and non-base64 payloads", async () => {
    const dir = fakeGh(() => ({ data: { type: "dir" } }));
    const other = fakeGh(() => ({ data: { type: "file", encoding: "none" } }));
    expect(await getFileAtRef(dir, { owner: "a", repo: "b", path: "src", ref: "main" })).toBeNull();
    expect(await getFileAtRef(other, { owner: "a", repo: "b", path: "src", ref: "main" })).toBeNull();
  });
});

describe("PR metadata", () => {
  it("reads the head sha, base ref and draft flag", async () => {
    const client = fakeGh(() => ({
      data: {
        head: { sha: "abc123" },
        base: { ref: "main" },
        draft: true,
        title: "Add login",
        user: { login: "octocat" },
      },
    }));
    expect(await getPullRequest(client, ref)).toEqual({
      headSha: "abc123",
      baseRef: "main",
      isDraft: true,
      title: "Add login",
      author: "octocat",
    });
  });

  it("returns null for an unexpected payload", async () => {
    expect(await getPullRequest(fakeGh(() => ({ data: {} })), ref)).toBeNull();
  });

  it("reads the repository id", async () => {
    const client = fakeGh(() => ({ data: { id: 42, full_name: "acme/api" } }));
    expect(await getRepository(client, { owner: "acme", repo: "api" })).toEqual({ id: 42, fullName: "acme/api" });
  });
});

describe("checks", () => {
  const annotation = (n: number) => ({
    path: "src/a.ts",
    start_line: n,
    end_line: n,
    annotation_level: "failure" as const,
    title: `Finding ${n}`,
    message: "message",
  });

  it("creates an in-progress check without a conclusion", async () => {
    const client = fakeGh(() => ({ data: { id: 99 } }));
    expect(await startCheck(client, { ...ref, headSha: "sha" })).toBe(99);
    expect(client.calls[0]?.route).toBe("POST /repos/{owner}/{repo}/check-runs");
    expect(client.calls[0]?.params).toMatchObject({
      status: "in_progress",
      head_sha: "sha",
      name: "repo-doctor / pr",
      output: { title: "Reviewing this pull request" },
    });
    expect(client.calls[0]?.params).not.toHaveProperty("conclusion");
  });

  it("chunks annotations: 50 on create, the rest by PATCH", async () => {
    const client = fakeGh((route) =>
      route.startsWith("POST") ? { data: { id: 1234 } } : { data: {} },
    );
    const annotations = [Array.from({ length: 50 }, (_, i) => annotation(i + 1)), [annotation(51)]];

    const id = await publishCheck(client, {
      ...ref,
      headSha: "sha",
      conclusion: "failure",
      title: "repo-doctor found 51 issues",
      summary: "summary",
      annotations,
    });

    expect(id).toBe(1234);
    expect(client.calls).toHaveLength(2);
    const created = client.calls[0]?.params?.output as { annotations: unknown[] };
    expect(created.annotations).toHaveLength(50);
    expect(client.calls[1]?.route).toBe("PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}");
    expect(client.calls[1]?.params).toMatchObject({ check_run_id: 1234 });
    expect((client.calls[1]?.params?.output as { annotations: unknown[] }).annotations).toHaveLength(1);
  });

  it("creates a check with no annotations when there are no findings", async () => {
    const client = fakeGh(() => ({ data: { id: 5 } }));
    await publishCheck(client, { ...ref, headSha: "sha", conclusion: "success", title: "ok", summary: "ok", annotations: [] });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]?.params).toMatchObject({ conclusion: "success" });
  });

  it("completes an existing check", async () => {
    const client = fakeGh();
    await completeCheck(client, {
      ...ref,
      checkRunId: 7,
      conclusion: "neutral",
      title: "Review failed",
      summary: "boom",
    });
    expect(client.calls[0]?.params).toMatchObject({
      check_run_id: 7,
      status: "completed",
      conclusion: "neutral",
    });
  });
});

describe("publishReview", () => {
  const comment = (line: number): ReviewComment => ({
    path: "src/a.ts",
    line,
    side: "RIGHT",
    body: "<!-- pr-doctor -->\n**CRITICAL** · `secrets/aws-access-key`\n\nRotate it.",
  });

  const files = [parsePatch("src/a.ts", "modified", "@@ -1 +1,3 @@\n a\n+b\n+c")];

  it("cleans up stale comments and reviews before posting", async () => {
    const client = fakeGh((route) => {
      if (route.startsWith("GET /repos/{owner}/{repo}/pulls/{pull_number}/comments")) {
        return {
          data: [
            { id: 1, body: "<!-- pr-doctor --> old" },
            { id: 2, body: "a human comment" },
          ],
        };
      }
      if (route.includes("/reviews")) {
        return {
          data: [
            { id: 10, body: "<!-- pr-doctor --> old review", state: "COMMENTED" },
            { id: 11, body: "human review", state: "APPROVED" },
            { id: 12, body: "<!-- pr-doctor --> dismissed", state: "DISMISSED" },
          ],
        };
      }
      return { data: {} };
    });

    const result = await publishReview(client, { ...ref, commitId: "sha", body: "summary", comments: [comment(2)], files });

    const deletions = callsTo(client, "/pulls/comments/");
    expect(deletions.map((call) => call.params?.comment_id)).toEqual([1]);
    const superseded = client.calls.filter((call) => call.route === "PUT /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}");
    expect(superseded.map((call) => call.params?.review_id)).toEqual([10]);
    expect(String(superseded[0]?.params?.body)).toContain("superseded");
    expect(result.posted).toBe(1);
    expect(result.notes).toEqual([]);
  });

  it("finds its own old comments past the first page", async () => {
    const page = (index: number) =>
      Array.from({ length: 100 }, (_, offset) => ({
        id: index * 100 + offset,
        body: index === 1 && offset === 7 ? "<!-- pr-doctor --> old" : "human comment",
      }));

    const client = fakeGh((route, params) => {
      if (route.startsWith("GET /repos/{owner}/{repo}/pulls/{pull_number}/comments")) {
        const pageNumber = Number(params?.page ?? 1);
        return { data: pageNumber <= 2 ? page(pageNumber) : [] };
      }
      return { data: [] };
    });

    await publishReview(client, { ...ref, commitId: "sha", body: "summary", comments: [comment(2)], files });

    const deletions = callsTo(client, "/pulls/comments/");
    expect(deletions.map((call) => call.params?.comment_id)).toEqual([107]);
  });

  it("folds comments that cannot be anchored to the diff into the body", async () => {
    const client = fakeGh(() => ({ data: {} }));
    const result = await publishReview(client, {
      ...ref,
      commitId: "sha",
      body: "summary",
      comments: [comment(2), comment(99)],
      files,
    });

    const post = client.calls.find((call) => call.route === "POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews");
    const params = post?.params as { comments: ReviewComment[]; body: string };
    expect(params.comments).toHaveLength(1);
    expect(params.body).toContain("could not be placed inline");
    expect(params.body).toContain("src/a.ts:99");
    expect(result.foldedIntoBody).toBe(1);
  });

  it("retries without inline comments when GitHub rejects them with 422", async () => {
    const client = fakeGh((route, _params, _index) => {
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/comments") return { data: [] };
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews") return { data: [] };
      if (route === "POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews") return { status: 422 };
      return { data: {} };
    });

    const result = await publishReview(client, { ...ref, commitId: "sha", body: "summary", comments: [comment(2)], files });
    const posts = client.calls.filter((call) => call.route === "POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews");
    expect(posts).toHaveLength(2);
    expect((posts[1]?.params as { comments: unknown[] }).comments).toEqual([]);
    expect(result.notes[0]).toContain("could not be anchored");
  });

  it("keeps going when stale cleanup fails", async () => {
    const client = fakeGh((route) => {
      if (route.startsWith("GET /repos/{owner}/{repo}/pulls/{pull_number}/comments")) return { status: 500 };
      return { data: {} };
    });
    const result = await publishReview(client, { ...ref, commitId: "sha", body: "summary", comments: [], files });
    expect(result.notes[0]).toContain("Could not read earlier reviews");
  });

  it("does not stack an identical passing review on top of an earlier one", async () => {
    const client = fakeGh((route) => {
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/comments") return { data: [] };
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews") {
        return { data: [{ id: 20, body: "<!-- pr-doctor -->\n## repo-doctor — 100/100 · passed", state: "COMMENTED" }] };
      }
      return { data: {} };
    });

    const result = await publishReview(client, { ...ref, commitId: "sha", body: "summary", comments: [], files });

    expect(client.calls.filter((call) => call.route.startsWith("POST "))).toEqual([]);
    expect(client.calls.filter((call) => call.route.startsWith("PUT "))).toEqual([]);
    expect(result.posted).toBe(0);
    expect(result.notes[0]).toContain("earlier passing review");
  });

  it("still posts when the earlier review had inline comments to clear", async () => {
    const client = fakeGh((route) => {
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/comments") {
        return { data: [{ id: 7, body: "<!-- pr-doctor --> fixed finding" }] };
      }
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews") {
        return { data: [{ id: 21, body: "<!-- pr-doctor --> old", state: "COMMENTED" }] };
      }
      return { data: {} };
    });

    const result = await publishReview(client, { ...ref, commitId: "sha", body: "summary", comments: [], files });

    expect(
      client.calls
        .filter((call) => call.route === "PUT /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}")
        .map((call) => call.params?.review_id),
    ).toEqual([21]);
    expect(client.calls.filter((call) => call.route.startsWith("POST "))).toHaveLength(1);
    expect(result.posted).toBe(0);
  });

  it("posts a plain issue comment for slash commands", async () => {
    const client = fakeGh(() => ({ status: 201 }));
    expect(await postIssueComment(client, { ...ref, body: "hello" })).toBe(true);
    expect(client.calls[0]?.route).toBe("POST /repos/{owner}/{repo}/issues/{issue_number}/comments");
  });
});

describe("permissions", () => {
  it.each([
    ["admin", true],
    ["maintain", true],
    ["write", true],
    ["read", false],
    ["triage", false],
    ["none", false],
  ])("permission %s -> allowed %s", async (permission, allowed) => {
    const client = fakeGh(() => ({ data: { permission } }));
    expect(await getPermission(client, { owner: "a", repo: "b", username: "u" })).toEqual({ allowed, permission });
  });

  it("treats a 404 as no access", async () => {
    const client = fakeGh(() => ({ status: 404 }));
    expect(await hasWriteAccess(client, { owner: "a", repo: "b", username: "u" })).toBe(false);
  });

  it("falls back to the boolean permission flags", async () => {
    const client = fakeGh(() => ({ data: { user: { permissions: { push: true, admin: false } } } }));
    expect(await hasWriteAccess(client, { owner: "a", repo: "b", username: "u" })).toBe(true);
  });

  it("never throws", async () => {
    const client = fakeGh(() => {
      throw new Error("network down");
    });
    expect(await hasWriteAccess(client, { owner: "a", repo: "b", username: "u" })).toBe(false);
  });
});

describe("retry", () => {
  it("waits for retry-after and retries a 403 rate limit", async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    const client = fakeGh(() => {
      attempts += 1;
      return attempts === 1 ? { status: 403, headers: { "retry-after": "2", "x-ratelimit-remaining": "0" } } : { data: { ok: true } };
    });

    const wrapped = withRetry(client, { sleep: async (ms) => void sleeps.push(ms) });
    const response = await wrapped.request("GET /x");
    expect(response.data).toEqual({ ok: true });
    expect(sleeps).toEqual([2000]);
    expect(attempts).toBe(2);
  });

  it("does not retry a plain permission 403", async () => {
    const client = fakeGh(() => ({ status: 403 }));
    const response = await withRetry(client, { sleep: async () => undefined }).request("GET /x");
    expect(response.status).toBe(403);
    expect(client.calls).toHaveLength(1);
  });

  it("gives up after maxRetries", async () => {
    const sleeps: number[] = [];
    const client = fakeGh(() => ({ status: 429, headers: { "retry-after": "0" } }));
    const response = await withRetry(client, {
      maxRetries: 2,
      sleep: async (ms) => void sleeps.push(ms),
    }).request("GET /x");
    expect(response.status).toBe(429);
    expect(client.calls).toHaveLength(3);
  });

  it("computes delays from the rate-limit reset header", () => {
    const now = 1_700_000_000_000;
    expect(retryDelayMs({ "x-ratelimit-reset": String(now / 1000 + 30) }, now)).toBe(30_000);
    expect(retryDelayMs({}, now)).toBe(1000);
    expect(retryDelayMs({ "retry-after": "oh-no" }, now)).toBe(1000);
  });
});

describe("request deadline", () => {
  it("attaches an abort signal so a hung GitHub call cannot hold the job open", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const fakeFetch = (async (_input: unknown, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    await withTimeout(fakeFetch, GITHUB_REQUEST_TIMEOUT_MS)("https://api.github.com/user");

    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.aborted).toBe(false);
  });

  it("keeps a caller's own signal", async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const fakeFetch = (async (_input: unknown, init?: RequestInit) => {
      received = init?.signal ?? undefined;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    await withTimeout(fakeFetch, 10)("https://api.github.com/user", { signal: controller.signal });
    expect(received).toBe(controller.signal);
  });
});
