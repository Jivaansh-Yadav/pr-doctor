import { describe, expect, it } from "vitest";
import {
  HEALTH_MARKER,
  parseHealthSnapshot,
  renderHealthReport,
  snapshotOf,
  type Finding,
  type PassResult,
} from "@repo-doctor/core";
import { fakeGh } from "../../github/test/fake.js";
import { publishHealth, visibleReport } from "../src/health.js";

function finding(id: string): Finding {
  return {
    id,
    ruleId: "SEC-001",
    category: "secrets",
    severity: "high",
    confidence: "high",
    file: "src/app.ts",
    line: 4,
    title: `Finding ${id}`,
    why: "Because.",
    fixHint: "Fix it.",
    pass: "scheduled",
  };
}

function result(findings: Finding[], score = 80): PassResult {
  return {
    pass: "scheduled",
    findings,
    fresh: findings,
    baselined: [],
    reportOnly: [],
    score,
    conclusion: "neutral",
    notes: [],
    ran: ["SEC-001"],
    stats: { filesReviewed: 12, filesTotal: 12, notes: [] },
    ignores: [],
  };
}

const base = {
  owner: "acme",
  repo: "api",
  headSha: "a".repeat(40),
  notes: [],
  openIssue: true,
  badge: true,
  now: new Date("2026-12-03T03:00:00.000Z"),
};

/** A repository with one report issue already present, and a writable contents API. */
function repo(options: { private?: boolean; body?: string; failIssue?: boolean } = {}) {
  const commits: Array<{ route: string; params?: Record<string, unknown> }> = [];
  const client = fakeGh((route, params) => {
    if (route === "GET /repos/{owner}/{repo}")
      return { data: { private: options.private ?? false } };
    if (route === "GET /repos/{owner}/{repo}/issues") {
      return {
        data:
          options.body === undefined
            ? []
            : [{ number: 5, title: "Repo health: 80/100", body: options.body, state: "open" }],
      };
    }
    if (route.startsWith("POST /repos/{owner}/{repo}/issues")) {
      return options.failIssue === true ? { status: 403, data: {} } : { data: { number: 5 } };
    }
    if (route.startsWith("PATCH")) return { data: { number: 5 } };
    if (route.includes("/git/ref/")) return { status: 404, data: {} };
    if (route.includes("/git/blobs")) return { data: { sha: "b".repeat(40) } };
    if (route.includes("/git/trees")) return { data: { sha: "c".repeat(40) } };
    if (route.includes("/git/commits")) return { data: { sha: "d".repeat(40) } };
    commits.push({ route, params });
    return { data: {} };
  });
  return { client, calls: client.calls };
}

describe("visibleReport", () => {
  it("drops the marker line and nothing else", () => {
    const body = renderHealthReport({
      snapshot: snapshotOf({
        score: 80,
        conclusion: "neutral",
        findings: [],
        headSha: "a".repeat(40),
        at: new Date("2026-12-03T03:00:00.000Z"),
      }),
      findings: [],
      previous: null,
      notes: [],
    }).body;

    const visible = visibleReport(body);
    expect(visible).not.toContain(HEALTH_MARKER);
    expect(visible).toContain("Repo health: 80/100");
    expect(parseHealthSnapshot(body)).not.toBeNull();
  });
});

describe("publishHealth", () => {
  it("opens the report when the repository has none, and publishes the badge", async () => {
    const { client, calls } = repo();
    const notes = await publishHealth({ client, ...base, result: result([finding("a")]) });

    expect(notes).toEqual([]);
    const created = calls.find((call) => call.route === "POST /repos/{owner}/{repo}/issues");
    expect(created?.params?.labels).toEqual(["repo-doctor"]);
    expect(String(created?.params?.title)).toContain("Repo health: 80/100");
    expect(String(created?.params?.title)).toContain("no prior scan");

    const ref = calls.find((call) => call.route === "POST /repos/{owner}/{repo}/git/refs");
    expect(ref?.params?.ref).toBe("refs/heads/repo-doctor-data");
  });

  it("updates the same issue and reads the previous score back for the trend", async () => {
    const previousBody = renderHealthReport({
      snapshot: snapshotOf({
        score: 64,
        conclusion: "neutral",
        findings: [finding("old")],
        headSha: "9".repeat(40),
        at: new Date("2026-11-26T03:00:00.000Z"),
      }),
      findings: [finding("old")],
      previous: null,
      notes: [],
    }).body;

    const { client, calls } = repo({ body: previousBody });
    await publishHealth({
      client,
      ...base,
      result: result([finding("old"), finding("new")], 71),
    });

    expect(calls.filter((call) => call.route === "POST /repos/{owner}/{repo}/issues")).toHaveLength(
      0,
    );
    const patch = calls.find((call) => call.route.startsWith("PATCH"));
    expect(String(patch?.params?.body)).toContain("▲ +7");
    expect(String(patch?.params?.body)).toContain("| 1 | 0 |");
  });

  it("turns a missing issues permission into a note instead of a failure", async () => {
    const { client } = repo({ failIssue: true });
    const notes = await publishHealth({ client, ...base, result: result([finding("a")]) });

    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("issues: write");
  });

  it("skips the badge for a private repository and says why", async () => {
    const { client, calls } = repo({ private: true });
    const notes = await publishHealth({ client, ...base, result: result([finding("a")]) });

    expect(calls.some((call) => call.route.includes("/git/"))).toBe(false);
    expect(notes.join(" ")).toContain("only published for public repositories");
  });

  it("does nothing when the configuration disables both outputs", async () => {
    const { client, calls } = repo();
    const notes = await publishHealth({
      client,
      ...base,
      openIssue: false,
      badge: false,
      result: result([finding("a")]),
    });

    expect(notes).toEqual([]);
    expect(calls.filter((call) => call.route !== "GET /repos/{owner}/{repo}/issues")).toEqual([]);
  });

  it("stays quiet when the pass never ran", async () => {
    const { client, calls } = repo();
    const notes = await publishHealth({
      client,
      ...base,
      result: { ...result([]), ran: [] },
    });

    expect(notes).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("still reports when the issue list cannot be read", async () => {
    const client = fakeGh((route) => {
      if (route === "GET /repos/{owner}/{repo}/issues") return { status: 500, data: null };
      if (route === "GET /repos/{owner}/{repo}") return { data: { private: true } };
      return { data: { number: 1 } };
    });

    const notes = await publishHealth({ client, ...base, result: result([finding("a")]) });
    // No previous snapshot means no trend, and the report says "no prior scan" rather than "first
    // scan": the Action cannot tell a new repository from a failed listing.
    expect(notes.join(" ")).toContain("only published for public repositories");
  });
});
