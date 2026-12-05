import { describe, expect, it } from "vitest";
import type { Finding, ReportReview, RepositoryReport } from "../src/api.js";
import { assessmentOf, buildPortfolio, buildReport, isFullScan, portfolioActions, riskOf } from "../src/model.js";
import { MOCK_REPOSITORIES, MOCK_NOW, mockReport } from "../src/mock.js";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

function finding(over: Partial<Finding> = {}): Finding {
  return { id: "fp1", rule: "SEC-001", severity: "high", path: "src/config.ts", line: 12, title: "Secret in code", ...over };
}

function review(over: Partial<ReportReview> = {}): ReportReview {
  return {
    pullNumber: 12,
    headSha: "head0001",
    commitSha: "commit01",
    pass: "pr",
    ref: "refs/pull/12/head",
    agentAuthored: false,
    score: 96,
    conclusion: "neutral",
    counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    createdAt: new Date(NOW - 2 * 86_400_000).toISOString(),
    findings: [],
    ...over,
  };
}

function report(reviews: ReportReview[]): RepositoryReport {
  return {
    repository: { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false },
    reviews,
    generatedAt: new Date(NOW).toISOString(),
  };
}

describe("isFullScan", () => {
  it("counts only the passes that read the whole repository", () => {
    expect(isFullScan(review({ pass: "scheduled" }))).toBe(true);
    expect(isFullScan(review({ pass: "manual" }))).toBe(true);
    expect(isFullScan(review({ pass: "local" }))).toBe(true);
    expect(isFullScan(review({ pass: "pr" }))).toBe(false);
    expect(isFullScan(review({ pass: "commit" }))).toBe(false);
  });
});

describe("buildReport", () => {
  it("scores the repository from the last full scan, not from a clean pull request", () => {
    const model = buildReport(
      report([
        review({ pass: "pr", score: 100, findings: [], createdAt: new Date(NOW - 3_600_000).toISOString() }),
        review({
          pass: "scheduled",
          pullNumber: null,
          score: 62,
          commitSha: "scan0001",
          createdAt: new Date(NOW - 86_400_000).toISOString(),
          findings: [
            finding({ id: "a", rule: "SEC-002", severity: "critical", path: "src/keys.ts", line: 9 }),
            finding({ id: "b", rule: "CIC-005", severity: "high", path: ".github/workflows/pr.yml", line: 21 }),
          ],
        }),
      ]),
      NOW,
    );

    expect(model.score).toBe(62);
    expect(model.grade).toBe("C");
    expect(model.verdict).toBe("critical");
    expect(model.openFindings).toBe(2);
    expect(model.counts.critical).toBe(1);
    expect(model.headline).toContain("62/100");
  });

  it("links every open finding to the exact commit and line that carries it", () => {
    const model = buildReport(
      report([
        review({
          pass: "scheduled",
          pullNumber: null,
          commitSha: "abc1234567",
          findings: [finding({ path: "src/a b.ts", line: 42 })],
          createdAt: new Date(NOW - 3_600_000).toISOString(),
        }),
      ]),
      NOW,
    );

    const entry = model.ledger[0];
    expect(entry?.fileUrl).toBe("https://github.com/acme/api/blob/abc1234567/src/a%20b.ts#L42");
    expect(entry?.commitUrl).toBe("https://github.com/acme/api/commit/abc1234567");
    expect(entry?.ageDays).toBe(0);
  });

  it("sends each scored pass back to the pull request or commit it read", () => {
    const model = buildReport(
      report([
        review({
          pass: "pr",
          pullNumber: 217,
          commitSha: "c0ffee1",
          createdAt: new Date(NOW - 3_600_000).toISOString(),
        }),
        review({
          pass: "scheduled",
          pullNumber: null,
          commitSha: "c0ffee2",
          createdAt: new Date(NOW - 7_200_000).toISOString(),
        }),
      ]),
      NOW,
    );

    const [fromPullRequest, fromScan] = model.commits;
    expect(fromPullRequest?.pullUrl).toBe("https://github.com/acme/api/pull/217");
    expect(fromPullRequest?.url).toBe("https://github.com/acme/api/commit/c0ffee1");
    // A pass that read the repository has no pull request: its commit is the only link.
    expect(fromScan?.pullUrl).toBeNull();
    expect(fromScan?.url).toBe("https://github.com/acme/api/commit/c0ffee2");
  });

  it("writes prescriptions from the rule's own documentation, worst first", () => {
    const model = buildReport(
      report([
        review({
          pass: "scheduled",
          findings: [
            finding({ id: "a", rule: "SEC-002", severity: "critical", path: "a.ts", line: 1 }),
            finding({ id: "b", rule: "CIC-005", severity: "high", path: "b.yml", line: 2 }),
            finding({ id: "c", rule: "CIC-005", severity: "high", path: "c.yml", line: 3 }),
          ],
          createdAt: new Date(NOW - 3_600_000).toISOString(),
        }),
      ]),
      NOW,
    );

    expect(model.prescriptions.map((item) => item.rule)).toEqual(["SEC-002", "CIC-005"]);
    expect(model.prescriptions[1]?.count).toBe(2);
    expect(model.prescriptions[1]?.fix.length).toBeGreaterThan(10);
    expect(model.prescriptions[0]?.priority).toBe("now");
  });

  it("groups panels by category and flags the weakest one", () => {
    const model = buildReport(
      report([
        review({
          pass: "scheduled",
          findings: [
            finding({ id: "a", rule: "SEC-002", severity: "critical", path: "a.ts", line: 1 }),
            finding({ id: "b", rule: "DOC-003", severity: "medium", path: "Dockerfile", line: 2 }),
          ],
          createdAt: new Date(NOW - 3_600_000).toISOString(),
        }),
      ]),
      NOW,
    );

    const secrets = model.panels.find((panel) => panel.category === "secrets");
    const containers = model.panels.find((panel) => panel.category === "containers");
    expect(secrets?.status).toBe("critical");
    expect(secrets?.score).toBe(75);
    expect(containers?.status).toBe("watch");
    expect(model.diagnosis[0]?.tone).toBe("bad");
  });

  it("counts findings that later scans closed", () => {
    const model = buildReport(
      report([
        review({
          pass: "scheduled",
          commitSha: "scan2",
          findings: [finding({ id: "kept", rule: "SEC-001" })],
          createdAt: new Date(NOW - 3_600_000).toISOString(),
        }),
        review({
          pass: "scheduled",
          commitSha: "scan1",
          findings: [finding({ id: "kept", rule: "SEC-001" }), finding({ id: "gone", rule: "DOC-002" })],
          createdAt: new Date(NOW - 8 * 86_400_000).toISOString(),
        }),
      ]),
      NOW,
    );

    expect(model.stats.findingsClosed).toBe(1);
    expect(model.stats.fullScans).toBe(2);
  });

  it("says so when there is no full scan to read", () => {
    const model = buildReport(
      report([review({ pass: "pr", pullNumber: 7, score: 88, findings: [finding({ id: "x" })] })]),
      NOW,
    );

    expect(model.scanIsFull).toBe(false);
    expect(model.diagnosis.some((line) => line.text.includes("covers that diff"))).toBe(true);
  });
});

describe("buildPortfolio", () => {
  const items = [
    {
      owner: "acme",
      name: "api",
      fullName: "acme/api",
      isPrivate: false,
      latest: {
        pullNumber: 3,
        headSha: "h",
        commitSha: "c",
        pass: "scheduled" as const,
        score: 58,
        conclusion: "failure" as const,
        counts: { critical: 2, high: 1, medium: 0, low: 0, info: 0 },
        findings: 3,
        createdAt: new Date(NOW - 86_400_000).toISOString(),
      },
    },
    {
      owner: "acme",
      name: "docs",
      fullName: "acme/docs",
      isPrivate: false,
      latest: {
        pullNumber: null,
        headSha: "h",
        commitSha: "c",
        pass: "scheduled" as const,
        score: 97,
        conclusion: "neutral" as const,
        counts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
        findings: 1,
        createdAt: new Date(NOW - 3_600_000).toISOString(),
      },
    },
    { owner: "acme", name: "new", fullName: "acme/new", isPrivate: true, latest: null },
  ];

  it("summarises the estate and sorts the riskiest repository first", () => {
    const portfolio = buildPortfolio(items, NOW);

    expect(portfolio.total).toBe(3);
    expect(portfolio.scanned).toBe(2);
    expect(portfolio.unscanned).toBe(1);
    expect(portfolio.counts.critical).toBe(2);
    expect(portfolio.openFindings).toBe(4);
    expect(portfolio.watchlist[0]?.fullName).toBe("acme/api");
    expect(portfolio.watchlist[2]?.fullName).toBe("acme/new");
    expect(portfolio.distribution.find((band) => band.label === "At risk")?.count).toBe(1);
    expect(portfolio.headline).toContain("3 repositories");
  });

  it("gives an unscanned repository no risk and no average", () => {
    const unscanned = items.find((item) => item.fullName === "acme/new");
    expect(unscanned).toBeDefined();
    expect(riskOf(unscanned!)).toBe(0);
    expect(buildPortfolio([unscanned!], NOW).averageScore).toBe(0);
  });

  it("rolls several reports into one action list without repeating a rule", () => {
    const one = buildReport(
      report([review({ pass: "scheduled", findings: [finding({ id: "a", rule: "CIC-005" })], createdAt: new Date(NOW).toISOString() })]),
      NOW,
    );
    const two = buildReport(
      {
        repository: { owner: "acme", name: "web", fullName: "acme/web", isPrivate: false },
        reviews: [review({ pass: "scheduled", findings: [finding({ id: "b", rule: "CIC-005" })], createdAt: new Date(NOW).toISOString() })],
        generatedAt: new Date(NOW).toISOString(),
      },
      NOW,
    );

    const actions = portfolioActions([one, two]);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.count).toBe(2);
    expect(actions[0]?.repositories).toEqual(["acme/api", "acme/web"]);
  });
});

describe("sample data", () => {
  it("is deterministic: the same repository produces the same report twice", () => {
    const first = mockReport("northwind/payments-api");
    const second = mockReport("northwind/payments-api");
    expect(first).toBe(second);
    expect(first.reviews.length).toBeGreaterThan(40);
  });

  it("covers every panel with real rule ids and a full scan", () => {
    const model = buildReport(mockReport("northwind/legacy-billing"), MOCK_NOW);
    expect(model.panels).toHaveLength(8);
    expect(model.scanIsFull).toBe(true);
    expect(model.ledger.length).toBeGreaterThan(3);
    expect(model.ledger.every((entry) => /^[A-Z]{3}-\d{3}$/.test(entry.rule))).toBe(true);
    expect(model.prescriptions.length).toBeGreaterThan(0);
  });

  it("keeps an unscanned repository in the list", () => {
    expect(MOCK_REPOSITORIES.find((item) => item.name === "labs-playground")?.latest).toBeNull();
  });

  it("never scores a review 100 when that review introduced a finding", () => {
    for (const item of MOCK_REPOSITORIES) {
      for (const review of mockReport(item.fullName).reviews) {
        if (review.findings.length > 0) expect(review.score).toBeLessThan(100);
      }
    }
  });

  it("gives the list and the report the same score for a repository", () => {
    for (const item of MOCK_REPOSITORIES) {
      const report = mockReport(item.fullName);
      if (report.reviews.length === 0) continue;
      expect(assessmentOf(item)?.score).toBe(buildReport(report, MOCK_NOW).score);
    }
  });
});
