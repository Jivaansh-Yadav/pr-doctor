import { describe, expect, it } from "vitest";
import { createSupabaseStore } from "../src/supabase-store.js";
import { memoryStore } from "../src/store.js";
import type { StoredReview } from "../src/store.js";

interface Captured {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function fakeFetch(responder: (url: string, init: RequestInit) => { status?: number; body?: unknown } = () => ({ body: [] })) {
  const calls: Captured[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    const result = responder(url, init);
    const status = result.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (result.body === undefined ? "" : JSON.stringify(result.body)),
    } as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const review: StoredReview = {
  repositoryId: 42,
  installationId: 7,
  owner: "acme",
  repo: "api",
  pullNumber: 12,
  headSha: "abc123def456",
  pass: "pr",
  ref: "refs/pull/12/head",
  commitSha: "abc123def456",
  agentAuthored: false,
  score: 87,
  conclusion: "neutral",
  counts: { critical: 0, high: 1, medium: 2, low: 0, info: 0 },
  findings: [
    { id: "0123456789abcdef", rule: "secrets/aws-access-key", severity: "high", path: "src/config.ts", line: 3, title: "AWS access key committed" },
  ],
  createdAt: "2026-01-02T03:04:05.000Z",
};

describe("supabase store", () => {
  it("upserts a review on (repository, pass, sha)", async () => {
    const { calls, fetchImpl } = fakeFetch(() => ({ status: 201 }));
    const store = createSupabaseStore({ url: "https://db.example", key: "service-key", fetchImpl });

    await store.saveReview(review);
    await store.saveReview(review);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://db.example/rest/v1/reviews?on_conflict=repository_id,pass,commit_sha,pull_number");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers.prefer).toContain("resolution=merge-duplicates");
    expect(calls[0]?.headers.authorization).toBe("Bearer service-key");
    expect(calls[0]?.body).toMatchObject({ repository_id: 42, score: 87, conclusion: "neutral" });
  });

  it("stores metadata only, never source text", async () => {
    const { calls, fetchImpl } = fakeFetch(() => ({ status: 201 }));
    const store = createSupabaseStore({ url: "https://db.example", key: "k", fetchImpl });
    await store.saveReview(review);

    const payload = JSON.stringify(calls[0]?.body);
    expect(payload).not.toContain("lineText");
    expect(payload).not.toContain("patch");
    expect(payload).not.toContain("diff");
    expect(payload).not.toContain("const awsKey");
    const findings = (calls[0]?.body as { findings: Array<Record<string, unknown>> }).findings;
    expect(Object.keys(findings[0] ?? {}).sort()).toEqual(["id", "line", "path", "rule", "severity", "title"]);
  });

  it("reads the latest review for a pull request", async () => {
    const { calls, fetchImpl } = fakeFetch(() => ({
      body: [
        {
          repository_id: 42,
          installation_id: 7,
          owner: "acme",
          repo: "api",
          pull_number: 12,
          head_sha: "abc123def456",
          score: 87,
          conclusion: "neutral",
          counts: { high: 1 },
          findings: review.findings,
          created_at: "2026-01-02T03:04:05.000Z",
        },
      ],
    }));
    const store = createSupabaseStore({ url: "https://db.example", key: "k", fetchImpl });

    const latest = await store.getLatestReview(42, 12);
    expect(calls[0]?.url).toContain("repository_id=eq.42");
    expect(calls[0]?.url).toContain("pull_number=eq.12");
    expect(calls[0]?.url).toContain("order=created_at.desc");
    expect(latest).toMatchObject({ score: 87, counts: { critical: 0, high: 1, medium: 0, low: 0 } });
    expect(latest?.findings[0]?.rule).toBe("secrets/aws-access-key");
  });

  it("returns null when there is no review yet", async () => {
    const { fetchImpl } = fakeFetch(() => ({ body: [] }));
    const store = createSupabaseStore({ url: "https://db.example", key: "k", fetchImpl });
    expect(await store.getLatestReview(42)).toBeNull();
  });

  it("reads and writes ignores", async () => {
    const { calls, fetchImpl } = fakeFetch((url) =>
      url.includes("/ignores?") && !url.includes("on_conflict") ? { body: [{ finding_id: "aaaa" }] } : { status: 201 },
    );
    const store = createSupabaseStore({ url: "https://db.example", key: "k", fetchImpl });

    expect(await store.listIgnores(42)).toEqual(["aaaa"]);
    await store.addIgnore(42, "bbbb", "octocat");
    expect(calls[1]?.url).toContain("ignores?on_conflict=repository_id,finding_id");
    expect(calls[1]?.body).toEqual({ repository_id: 42, finding_id: "bbbb", actor: "octocat" });
  });

  it("finds a repository by full name and lists the public ones", async () => {
    const row = {
      id: 42,
      owner: "acme",
      name: "api",
      full_name: "acme/api",
      installation_id: 7,
      is_private: false,
      is_public: true,
    };
    const { calls, fetchImpl } = fakeFetch(() => ({ body: [row] }));
    const store = createSupabaseStore({ url: "https://db.example", key: "k", fetchImpl });

    expect(await store.findRepository("Acme/API")).toMatchObject({ id: 42, fullName: "acme/api", isPublic: true });
    expect(calls[0]?.url).toContain("full_name=eq.Acme%2FAPI");
    expect(await store.listPublicRepositories()).toHaveLength(1);
  });

  it("surfaces a REST error with the status and body", async () => {
    const { fetchImpl } = fakeFetch(() => ({ status: 409, body: { message: "duplicate key" } }));
    const store = createSupabaseStore({ url: "https://db.example", key: "k", fetchImpl });
    await expect(store.saveReview(review)).rejects.toThrow(/409/);
  });
});

describe("memory store", () => {
  it("is idempotent per commit", async () => {
    const store = memoryStore();
    await store.saveReview(review);
    await store.saveReview({ ...review, score: 90 });
    const reviews = await store.listReviews(42, 10);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.score).toBe(90);
  });

  it("orders by newest first and filters by pull request", async () => {
    const store = memoryStore();
    await store.saveReview({ ...review, pullNumber: 1, headSha: "sha1", createdAt: "2026-01-01T00:00:00.000Z" });
    await store.saveReview({ ...review, pullNumber: 2, headSha: "sha2", createdAt: "2026-01-03T00:00:00.000Z" });

    expect((await store.listReviews(42, 10)).map((r) => r.pullNumber)).toEqual([2, 1]);
    expect((await store.getLatestReview(42, 1))?.headSha).toBe("sha1");
    expect((await store.getLatestReview(42))?.pullNumber).toBe(2);
  });

  it("dedupes ignores and only lists public repositories", async () => {
    const store = memoryStore();
    await store.addIgnore(42, "abc", "a");
    await store.addIgnore(42, "abc", "b");
    expect(await store.listIgnores(42)).toEqual(["abc"]);

    await store.upsertRepository({ id: 1, owner: "a", name: "b", fullName: "a/b", installationId: 1, isPrivate: false, isPublic: false });
    await store.upsertRepository({ id: 2, owner: "c", name: "d", fullName: "c/d", installationId: 1, isPrivate: false, isPublic: true });
    expect((await store.listPublicRepositories()).map((r) => r.fullName)).toEqual(["c/d"]);
  });
});
