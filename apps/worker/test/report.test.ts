import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import { listRepositories, reportFor, REPORT_LIMIT, summarizeRepository } from "../src/api.js";
import { memoryStore, type RepositoryRecord, type StoredReview } from "../src/store.js";
import type { Env } from "../src/env.js";

const REPO: RepositoryRecord = {
  id: 1,
  owner: "acme",
  name: "api",
  fullName: "acme/api",
  installationId: 7,
  isPrivate: false,
  isPublic: true,
};

const PRIVATE: RepositoryRecord = { ...REPO, id: 2, name: "billing", fullName: "acme/billing", isPrivate: true, isPublic: false };

function review(over: Partial<StoredReview> = {}): StoredReview {
  const createdAt = over.createdAt ?? "2026-11-01T10:00:00.000Z";
  return {
    repositoryId: 1,
    installationId: 7,
    owner: "acme",
    repo: "api",
    pullNumber: 12,
    headSha: "head0001",
    commitSha: "commit0001",
    pass: "pr",
    ref: "refs/pull/12/head",
    agentAuthored: false,
    score: 88,
    conclusion: "neutral",
    counts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    findings: [{ id: "fp1", rule: "SEC-001", severity: "high", path: "src/config.ts", line: 4, title: "Secret in code" }],
    createdAt,
    ...over,
  };
}

describe("listRepositories", () => {
  it("attaches the latest review to each repository in store order", () => {
    const older = review({ createdAt: "2026-10-01T10:00:00.000Z", score: 70 });
    const newer = review({ createdAt: "2026-10-02T10:00:00.000Z", score: 95, pullNumber: null, pass: "commit" });
    const rows = listRepositories([REPO, PRIVATE], new Map([[1, newer], [2, older]]));

    expect(rows.map((row) => row.fullName)).toEqual(["acme/api", "acme/billing"]);
    expect(rows[0]?.latest).toMatchObject({ score: 95, pass: "commit", pullNumber: null, findings: 1 });
    expect(rows[1]?.latest).toMatchObject({ score: 70, pass: "pr" });
  });

  it("keeps a repository with no reviews rather than dropping it", () => {
    const rows = listRepositories([REPO], new Map());
    expect(rows).toEqual([
      { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false, latest: null, latestScan: null },
    ]);
  });
});

describe("summarizeRepository", () => {
  it("keeps the newest review as latest and reads the trend oldest first", () => {
    const summary = summarizeRepository(REPO, [
      review({ createdAt: "2026-11-03T10:00:00.000Z", score: 80 }),
      review({ createdAt: "2026-11-01T10:00:00.000Z", score: 91 }),
    ]);

    expect(summary.latest?.score).toBe(80);
    expect(summary.trend.map((point) => point.score)).toEqual([91, 80]);
    expect(summary.totals.findings).toBe(2);
  });

  it("sorts rule counts by frequency and breaks ties by id", () => {
    const summary = summarizeRepository(REPO, [
      review({
        findings: [
          { id: "a", rule: "SEC-002", severity: "high", path: "a", line: 1, title: "a" },
          { id: "b", rule: "SEC-001", severity: "high", path: "b", line: 1, title: "b" },
          { id: "c", rule: "SEC-001", severity: "high", path: "c", line: 1, title: "c" },
        ],
      }),
    ]);

    expect(summary.topRules).toEqual([
      { rule: "SEC-001", count: 2 },
      { rule: "SEC-002", count: 1 },
    ]);
  });
});

describe("reportFor", () => {
  it("carries the commit and the pass through, so every finding can be linked to its commit", () => {
    const report = reportFor(REPO, [review({ commitSha: "abc123", pass: "commit", pullNumber: null })], "2026-12-05T00:00:00.000Z");
    expect(report.reviews[0]).toMatchObject({ commitSha: "abc123", pass: "commit", pullNumber: null });
    expect(report.reviews[0]?.findings[0]?.path).toBe("src/config.ts");
    expect(report.generatedAt).toBe("2026-12-05T00:00:00.000Z");
  });

  it("never returns more than the limit", () => {
    const many = Array.from({ length: REPORT_LIMIT + 10 }, (_, index) =>
      review({ createdAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString() }),
    );
    expect(reportFor(REPO, many, "2026-12-05T00:00:00.000Z").reviews).toHaveLength(REPORT_LIMIT);
  });
});

describe("public API", () => {
  async function seeded() {
    const store = memoryStore();
    await store.upsertRepository(REPO);
    await store.upsertRepository(PRIVATE);
    await store.saveReview(review({ createdAt: "2026-11-01T10:00:00.000Z", score: 74 }));
    await store.saveReview(review({ createdAt: "2026-11-04T10:00:00.000Z", score: 92, commitSha: "newest01" }));
    const env = { DASHBOARD_ORIGIN: "*" } as Env;
    const app = createApp({ getStore: () => store });
    return { app, env };
  }

  it("lists only public repositories with their latest score", async () => {
    const { app, env } = await seeded();
    const response = await app.fetch(new Request("http://worker.test/api/public/repos"), env);
    const body = (await response.json()) as { repositories: Array<{ fullName: string; latest: { score: number } | null }> };

    expect(response.status).toBe(200);
    expect(body.repositories.map((row) => row.fullName)).toEqual(["acme/api"]);
    expect(body.repositories[0]?.latest?.score).toBe(92);
  });

  it("returns the report for a public repository", async () => {
    const { app, env } = await seeded();
    const response = await app.fetch(new Request("http://worker.test/api/public/repos/acme/api/report"), env);
    const body = (await response.json()) as { reviews: Array<{ commitSha: string; findings: unknown[] }> };

    expect(response.status).toBe(200);
    expect(body.reviews.map((row) => row.commitSha)).toEqual(["newest01", "commit0001"]);
    expect(body.reviews[0]?.findings).toHaveLength(1);
  });

  it("hides private and unknown repositories behind the same 404", async () => {
    const { app, env } = await seeded();
    for (const path of ["/api/public/repos/acme/billing/report", "/api/public/repos/acme/missing/report"]) {
      const response = await app.fetch(new Request(`http://worker.test${path}`), env);
      expect(response.status).toBe(404);
    }
  });

  it("rejects names that are not repository names", async () => {
    const { app, env } = await seeded();
    const response = await app.fetch(new Request("http://worker.test/api/public/repos/acme/..%2Fsecrets/report"), env);
    expect(response.status).toBe(404);
  });
});
