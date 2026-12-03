import { describe, expect, it } from "vitest";
import {
  badgeFor,
  HEALTH_MARKER,
  parseHealthSnapshot,
  renderBadge,
  renderHealthReport,
  snapshotOf,
} from "../src/health.js";
import type { Finding, Severity } from "../src/types.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: overrides.id ?? overrides.ruleId ?? "0123456789abcdef",
    ruleId: "SEC-001",
    category: "secrets",
    severity: "critical",
    confidence: "high",
    file: "src/config.ts",
    line: 12,
    title: "Hard-coded AWS key",
    why: "Anyone with the repo can use it.",
    fixHint: "Move it to a GitHub secret.",
    pass: "scheduled",
    ...overrides,
  };
}

const at = new Date("2026-12-03T03:00:00.000Z");

function snapshot(findings: Finding[] = [finding()], score = 72) {
  return snapshotOf({ score, conclusion: "neutral", findings, headSha: "f".repeat(40), at });
}

describe("snapshotOf", () => {
  it("counts by severity and category", () => {
    const value = snapshot([
      finding({ id: "a", category: "secrets", severity: "critical" }),
      finding({ id: "b", category: "secrets", severity: "low" }),
      finding({ id: "c", category: "dependencies", severity: "high" }),
    ]);

    expect(value.total).toBe(3);
    expect(value.bySeverity).toEqual({ critical: 1, high: 1, medium: 0, low: 1, info: 0 });
    expect(value.byCategory).toEqual({ secrets: 2, dependencies: 1 });
  });

  it("keeps one id per finding, so a duplicate does not read as a new finding", () => {
    const value = snapshot([finding({ id: "same" }), finding({ id: "same" })]);
    expect(value.ids).toEqual(["same"]);
  });

  it("caps the ids it remembers", () => {
    const many = Array.from({ length: 640 }, (_, index) =>
      finding({ id: index.toString(16).padStart(16, "0") }),
    );
    expect(snapshot(many).ids).toHaveLength(500);
  });
});

describe("parseHealthSnapshot", () => {
  it("reads back what the renderer wrote", () => {
    const original = snapshot();
    const { body } = renderHealthReport({
      snapshot: original,
      findings: [finding()],
      previous: null,
      notes: [],
    });

    expect(parseHealthSnapshot(body)).toEqual(original);
  });

  it("survives nested objects in the marker", () => {
    const { body } = renderHealthReport({
      snapshot: snapshot(),
      findings: [],
      previous: null,
      notes: [],
    });

    // bySeverity and byCategory are objects inside the marker's JSON: a parser that closes on the
    // first "}" reads a truncated fragment and reports a wrong trend.
    expect(parseHealthSnapshot(body)?.bySeverity.critical).toBe(1);
  });

  it("returns null for anything it cannot trust", () => {
    const good = renderHealthReport({
      snapshot: snapshot(),
      findings: [],
      previous: null,
      notes: [],
    }).body;
    const markerLine = good.split("\n").find((line) => line.includes(HEALTH_MARKER)) ?? "";
    const json = markerLine.slice(markerLine.indexOf("{"), markerLine.indexOf(" -->"));

    expect(parseHealthSnapshot("")).toBeNull();
    expect(parseHealthSnapshot("no marker here")).toBeNull();
    expect(parseHealthSnapshot(`${HEALTH_MARKER} not json -->`)).toBeNull();
    expect(parseHealthSnapshot(`${HEALTH_MARKER} ${json.slice(0, -4)} -->`)).toBeNull();
    expect(
      parseHealthSnapshot(`${HEALTH_MARKER} ${JSON.stringify({ version: 99, score: 1 })} -->`),
    ).toBeNull();
    expect(
      parseHealthSnapshot(
        `${HEALTH_MARKER} ${JSON.stringify({ version: 1, score: "high", ids: [], at: "x" })} -->`,
      ),
    ).toBeNull();
    expect(
      parseHealthSnapshot(
        `${HEALTH_MARKER} ${JSON.stringify({ version: 1, score: 1, ids: [1], at: "2026-01-01" })} -->`,
      ),
    ).toBeNull();
    expect(
      parseHealthSnapshot(
        `${HEALTH_MARKER} ${JSON.stringify({ version: 1, score: 1, ids: [], at: "nonsense" })} -->`,
      ),
    ).toBeNull();
  });
});

describe("renderHealthReport", () => {
  const strong = snapshot([finding({ id: "kept" })], 90);
  const later = snapshot(
    [finding({ id: "kept" }), finding({ id: "added", ruleId: "DEP-001", severity: "medium" })],
    84,
  );

  it("introduces the first scan without inventing a trend", () => {
    const report = renderHealthReport({
      snapshot: strong,
      findings: [finding()],
      previous: null,
      notes: [],
    });
    expect(report.title).toContain("Repo health: 90/100");
    expect(report.title).toContain("no prior scan");
    expect(report.body).toContain("no prior scan");
    expect(report.body).not.toContain("Fixed since last scan");
  });

  it("compares with the previous scan: a down arrow, new and fixed counts", () => {
    const previous = { ...strong, score: 90, ids: ["kept", "gone"] };
    const report = renderHealthReport({
      snapshot: later,
      findings: [finding({ id: "kept" }), finding({ id: "added" })],
      previous,
      notes: ["2 files skipped"],
    });

    expect(report.title).toContain("▼ -6");
    expect(report.body).toContain("| 1 | 1 |");
    expect(report.body).toContain("2 files skipped");
    expect(report.body).toContain("2 findings in the repository.");
  });

  it("marks each finding as new or known", () => {
    const report = renderHealthReport({
      snapshot: later,
      findings: [finding({ id: "added", title: "Unpinned dependency" }), finding({ id: "kept" })],
      previous: { ...strong, ids: ["kept"] },
      notes: [],
    });

    const line = report.body.split("\n").find((row) => row.includes("Unpinned dependency")) ?? "";
    expect(line).toContain("| new |");
  });

  it("says so when there is nothing to fix", () => {
    const empty = snapshot([], 100);
    const report = renderHealthReport({ snapshot: empty, findings: [], previous: null, notes: [] });
    expect(report.body).toContain("No findings. Nothing to fix this week.");
  });

  it("links the run and refuses to end the marker early", () => {
    const report = renderHealthReport({
      snapshot: strong,
      findings: [],
      previous: null,
      notes: [],
      runUrl: "https://github.com/acme/api/actions/runs/1",
    });
    expect(report.body).toContain("https://github.com/acme/api/actions/runs/1");
    expect(report.body.trimEnd().endsWith("-->")).toBe(true);
    expect(parseHealthSnapshot(report.body)).toEqual(strong);
  });

  it("keeps the title short enough for an issue", () => {
    const report = renderHealthReport({
      snapshot: strong,
      findings: [],
      previous: null,
      notes: [],
    });
    expect(report.title.length).toBeLessThanOrEqual(240);
  });
});

describe("badge", () => {
  it("colours the badge by score band", () => {
    const bands: Array<[number, string]> = [
      [100, "brightgreen"],
      [90, "brightgreen"],
      [89, "green"],
      [79, "yellowgreen"],
      [69, "yellow"],
      [59, "orange"],
      [39, "red"],
    ];
    for (const [score, color] of bands) expect(badgeFor(score).color).toBe(color);
  });

  it("rounds the message and keeps shields.io's schema", () => {
    expect(badgeFor(86.6)).toEqual({
      schemaVersion: 1,
      label: "repo-doctor",
      message: "87/100",
      color: "green",
    });
  });

  it("writes a newline-terminated file", () => {
    expect(renderBadge(12).endsWith("}\n")).toBe(true);
    expect(JSON.parse(renderBadge(12))).toMatchObject({ message: "12/100" });
  });
});

describe("severity ordering in the report", () => {
  it("puts critical findings first", () => {
    const severities: Severity[] = ["low", "critical", "info"];
    const findings = severities.map((severity, index) =>
      finding({ id: `id-${index}`, severity, title: `${severity} title` }),
    );
    const report = renderHealthReport({
      snapshot: snapshot(findings),
      findings,
      previous: null,
      notes: [],
    });

    const order = ["critical title", "low title", "info title"].map((title) =>
      report.body.indexOf(title),
    );
    expect(order[0]).toBeLessThan(order[1] ?? 0);
    expect(order[1]).toBeLessThan(order[2] ?? 0);
  });
});

describe("baseline interplay", () => {
  it("names a baselined finding as such on the first scan instead of calling it new", () => {
    const baseline = finding({ id: "known", title: "Known issue", baselined: true });
    const report = renderHealthReport({
      snapshot: snapshot([baseline]),
      findings: [baseline],
      previous: null,
      notes: [],
    });

    const row = report.body.split("\n").find((line) => line.includes("Known issue")) ?? "";
    expect(row).toContain("| baselined |");
  });

  it("does not count a baselined finding as new on the next scan", () => {
    const baseline = finding({ id: "known", title: "Known issue", baselined: true });
    const report = renderHealthReport({
      snapshot: snapshot([baseline]),
      findings: [baseline],
      previous: {
        ...snapshot([baseline]),
        ids: ["known"],
      },
      notes: [],
    });

    const row = report.body.split("\n").find((line) => line.includes("Known issue")) ?? "";
    expect(row).toContain("| known |");
    expect(report.body).toContain("| 0 | 0 |");
  });
});
