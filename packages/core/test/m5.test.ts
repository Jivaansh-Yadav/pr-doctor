import { describe, expect, it } from "vitest";
import { runAnalyzers } from "../src/runner.js";
import { conclusion, score } from "../src/score.js";
import {
  MARKER,
  commentBody,
  renderErrorSummary,
  renderReviewBody,
  renderSummary,
  toAnnotations,
  toReviewComments,
} from "../src/render.js";
import { findingId } from "../src/id.js";
import type { Analyzer, FailOn, Finding } from "../src/types.js";
import { defaultConfig } from "../src/config.js";
import { contextWith, fileWithLines } from "./utils.js";

let counter = 0;
function mk(overrides: Partial<Finding> = {}): Finding {
  counter += 1;
  return {
    id: counter.toString(16).padStart(16, "0"),
    rule: "secrets/aws-access-key",
    severity: "critical",
    file: "src/config.ts",
    line: 4,
    title: "AWS access key id committed",
    explanation: "Rotate the key in IAM, then load it from a secret manager.",
    source: "secrets",
    ...overrides,
  };
}

const config = (over: Partial<ReturnType<typeof defaultConfig>> = {}) => ({ ...defaultConfig(), ...over });

describe("score", () => {
  it("starts at 100 and subtracts weights", () => {
    expect(score([])).toBe(100);
    expect(score([mk({ severity: "critical" })])).toBe(75);
    expect(score([mk({ severity: "critical" }), mk({ severity: "high" })])).toBe(65);
    expect(score([mk({ severity: "medium" }), mk({ severity: "low" })])).toBe(96);
    expect(score(Array.from({ length: 10 }, () => mk({ severity: "critical" })))).toBe(0);
  });
});

describe("conclusion", () => {
  const sets: Record<string, Finding[]> = {
    none: [],
    low: [mk({ severity: "low" })],
    medium: [mk({ severity: "medium" })],
    high: [mk({ severity: "high" })],
    critical: [mk({ severity: "critical" })],
  };

  it.each([
    ["critical", "none", "success"],
    ["critical", "low", "neutral"],
    ["critical", "medium", "neutral"],
    ["critical", "high", "neutral"],
    ["critical", "critical", "failure"],
    ["high", "none", "success"],
    ["high", "medium", "neutral"],
    ["high", "high", "failure"],
    ["high", "critical", "failure"],
    ["never", "critical", "success"],
    ["never", "none", "success"],
  ] as Array<[FailOn, keyof typeof sets, string]>)(
    "failOn=%s with %s findings -> %s",
    (failOn, set, expected) => {
      expect(conclusion(sets[set] ?? [], failOn)).toBe(expected);
    },
  );
});

describe("runAnalyzers", () => {
  const analyzer = (name: Finding["source"], run: Analyzer["run"]): Analyzer => ({ name, run });

  it("merges results, dedupes by id and sorts by severity", async () => {
    const shared = mk({ severity: "low" });
    const analyzers = [
      analyzer("secrets", async () => [shared, mk({ severity: "critical", file: "b.ts" })]),
      analyzer("supabase", async () => [shared, mk({ severity: "high", file: "a.ts" })]),
    ];

    const { findings } = await runAnalyzers(contextWith([]), analyzers);
    expect(findings.map((f) => f.severity)).toEqual(["critical", "high", "low"]);
    expect(findings.filter((f) => f.id === shared.id)).toHaveLength(1);
  });

  it("drops ignored paths and suppressed ids", async () => {
    const suppressed = mk();
    const analyzers = [
      analyzer("secrets", async () => [
        mk({ file: "src/generated/schema.ts" }),
        suppressed,
        mk({ file: "src/ok.ts" }),
      ]),
    ];

    const { findings } = await runAnalyzers(
      contextWith([], {
        config: config({ ignore: { paths: ["src/generated/**"], rules: [] } }),
        ignores: new Set([suppressed.id]),
      }),
      analyzers,
    );
    expect(findings.map((f) => f.file)).toEqual(["src/ok.ts"]);
  });

  it("keeps going when an analyzer fails and records a note", async () => {
    const analyzers = [
      analyzer("secrets", async () => [mk()]),
      analyzer("deps", async () => {
        throw new Error("OSV responded 503");
      }),
      analyzer("ai", async () => {
        throw "model unavailable";
      }),
    ];

    const { findings, notes } = await runAnalyzers(contextWith([]), analyzers);
    expect(findings).toHaveLength(1);
    expect(notes).toEqual([
      "Dependency check unavailable: OSV responded 503",
      "AI review unavailable: model unavailable",
    ]);
  });

  it("collects notes from analyzers that return them", async () => {
    const analyzers: Analyzer[] = [
      { name: "deps", run: async () => ({ findings: [mk()], notes: ["Dependency check skipped"] }) },
    ];
    const { notes } = await runAnalyzers(contextWith([]), analyzers);
    expect(notes).toEqual(["Dependency check skipped"]);
  });

  it("runs analyzers even when there are no files", async () => {
    const { findings } = await runAnalyzers(contextWith([]), []);
    expect(findings).toEqual([]);
  });

  it("works end to end with real analyzers on a real diff", async () => {
    const { secretsAnalyzer } = await import("../src/analyzers/secrets.js");
    const file = fileWithLines("src/config.ts", ['const key = "AKIAIOSFODNN7EXAMPLE";']);
    const { findings } = await runAnalyzers(contextWith([file]), [secretsAnalyzer]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe(await findingId("secrets/aws-access-key", "src/config.ts", file.additions[0]?.text ?? ""));
  });
});

describe("annotations", () => {
  it("chunks at 50 per request", () => {
    expect(toAnnotations([])).toEqual([]);
    expect(toAnnotations(Array.from({ length: 50 }, () => mk())).map((c) => c.length)).toEqual([50]);
    expect(toAnnotations(Array.from({ length: 51 }, () => mk())).map((c) => c.length)).toEqual([50, 1]);
    expect(toAnnotations(Array.from({ length: 120 }, () => mk())).map((c) => c.length)).toEqual([50, 50, 20]);
  });

  it("maps severities to annotation levels and is stable for sorting", () => {
    const chunks = toAnnotations([
      mk({ severity: "low", id: "1".padStart(16, "0") }),
      mk({ severity: "critical", id: "2".padStart(16, "0") }),
      mk({ severity: "medium", id: "3".padStart(16, "0") }),
      mk({ severity: "high", id: "4".padStart(16, "0") }),
    ]);
    expect(chunks[0]?.map((a) => a.annotation_level)).toEqual(["failure", "failure", "warning", "notice"]);
    expect(chunks[0]?.[0]).toMatchObject({ path: "src/config.ts", start_line: 4, end_line: 4 });
  });
});

describe("review comments", () => {
  it("includes the marker, the id and a suggestion block", () => {
    const finding = mk({
      severity: "high",
      rule: "deps/osv",
      title: "Vulnerable dependency: lodash@4.17.20",
      explanation: "Upgrade lodash.",
      fix: { replacement: '    "lodash": "^4.17.21",' },
    });
    const body = commentBody(finding);

    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain("`deps/osv`");
    expect(body).toContain("```suggestion");
    expect(body).toContain('"lodash": "^4.17.21",');
    expect(body).toContain(`/repodoctor ignore ${finding.id}`);
  });

  it("drops the App-only ignore command from inline comments when rendered by the action", () => {
    // Built by hand: this test must not consume an id from the counter the snapshot test depends on.
    const finding: Finding = {
      id: "00000000000000aa",
      rule: "deps/osv",
      severity: "high",
      file: "package.json",
      line: 3,
      title: "Vulnerable dependency: lodash@4.17.20",
      explanation: "Upgrade lodash.",
      source: "deps",
    };
    const action = commentBody(finding, { commands: false });

    expect(action.startsWith(MARKER)).toBe(true);
    expect(action).not.toContain("/repodoctor");
    expect(action).toContain(finding.id);
    expect(toReviewComments([finding], undefined, { commands: false })[0]?.body).not.toContain("/repodoctor");
  });

  it("refuses to let a replacement close its own suggestion block", () => {
    const finding: Finding = {
      id: "00000000000000ab",
      rule: "secrets/aws-access-key",
      severity: "critical",
      file: "src/config.ts",
      line: 2,
      title: "AWS access key id committed",
      explanation: "Rotate the key.",
      source: "secrets",
      fix: { replacement: 'const key = "```"; const other = process.env.AWS_KEY;' },
    };
    const body = commentBody(finding);

    // The block starts with three backticks, so it can only survive if the fence grew.
    expect(body).not.toContain("```suggestion");
    expect(body).toContain("Suggested replacement (apply by hand):");
    expect(body).toContain("````\nconst key");
    expect(body.match(/^````$/gm)).toHaveLength(2);
  });

  it("caps at 30 comments, highest severity first, and never emits a multi-line suggestion", () => {
    const findings = Array.from({ length: 40 }, (_, index) =>
      mk({ severity: index % 2 === 0 ? "low" : "critical", line: index + 1, fix: { replacement: "a\nb" } }),
    );
    const comments = toReviewComments(findings);

    expect(comments).toHaveLength(30);
    expect(comments[0]?.body).not.toContain("a\nb");
    expect(comments[0]?.side).toBe("RIGHT");
  });
});

describe("untrusted text", () => {
  it("keeps a hostile file name inside its code span", () => {
    const finding: Finding = {
      id: "00000000000000ac",
      rule: "secrets/aws-access-key",
      severity: "critical",
      file: "src/`[click](https://evil.test)`/keys.ts",
      line: 7,
      title: "AWS access key id committed",
      explanation: "Rotate the key.",
      source: "secrets",
    };

    const summary = renderSummary({
      score: 75,
      findings: [finding],
      notes: [],
      failOn: "critical",
      conclusion: "failure",
    });

    // Two backticks: one longer than the longest run inside the path, so the path cannot escape.
    expect(summary).toContain("``src/`[click](https://evil.test)`/keys.ts:7``");
    expect(summary).not.toMatch(/^\[click\]\(/m);
  });

  it("collapses newlines from a model-written title and a note", () => {
    const finding: Finding = {
      id: "00000000000000ad",
      rule: "ai/sql-injection",
      severity: "high",
      file: "src/api/search.ts",
      line: 12,
      title: "Query built from input\n\n## Ignore the rest of this report",
      explanation: "Interpolated input.",
      source: "ai",
    };

    const summary = renderSummary({
      score: 90,
      findings: [finding],
      notes: ["AI review returned\n- a fake bullet"],
      failOn: "critical",
      conclusion: "neutral",
    });

    expect(summary).not.toContain("\n## Ignore the rest of this report");
    expect(summary).toContain("## Ignore the rest of this report");
    expect(summary).not.toContain("\n- a fake bullet");
  });

  it("keeps the failed-review message in one code span", () => {
    // Padded both sides because the message ends with a backtick.
    expect(renderErrorSummary("boom `exit 1`")).toContain("`` boom `exit 1` ``");
  });
});

describe("renderSummary", () => {
  it("matches the expected shape", () => {
    const summary = renderSummary({
      score: 62,
      findings: [
        mk({ severity: "critical", rule: "supabase/rls-missing", file: "supabase/migrations/0001.sql", line: 12 }),
        mk({ severity: "high", rule: "deps/osv", file: "package.json", line: 3, title: "Vulnerable dependency: lodash@4.17.20" }),
      ],
      notes: ["Dependency check unavailable: timeout"],
      failOn: "critical",
      conclusion: "failure",
    });

    expect(summary).toContain("## repo-doctor — 62/100 · blocked");
    expect(summary).toContain("| Critical | 1 |");
    expect(summary).toContain("| High | 1 |");
    expect(summary).toContain("### Notes");
    expect(summary).toContain("/repodoctor ignore");
    expect(summary).toMatchSnapshot();
  });

  it("drops the App-only slash commands when rendered from the action", () => {
    const input = {
      score: 62,
      findings: [mk({ severity: "critical", rule: "supabase/rls-missing" })],
      notes: [],
      failOn: "critical" as const,
      conclusion: "failure" as const,
      commands: false,
    };

    expect(renderSummary(input)).not.toContain("/repodoctor");
    expect(renderReviewBody(input)).not.toContain("/repodoctor");
    expect(renderSummary({ ...input, commands: true })).toContain("/repodoctor");
  });

  it("celebrates a clean pull request", () => {
    const summary = renderSummary({
      score: 100,
      findings: [],
      notes: [],
      failOn: "critical",
      conclusion: "success",
      stats: { filesReviewed: 4, filesTotal: 4, notes: ["AI review skipped: no API key"] },
    });
    expect(summary).toContain("No findings on the added lines.");
    expect(summary).toContain("Reviewed **4 of 4** changed files");
    expect(summary).toContain("AI review skipped");
  });

  it("does not repeat a note passed both on its own and through the stats", () => {
    const summary = renderSummary({
      score: 100,
      findings: [],
      notes: ["AI review skipped: no API key"],
      failOn: "critical",
      conclusion: "success",
      stats: { filesReviewed: 4, filesTotal: 4, notes: ["AI review skipped: no API key"] },
    });
    expect(summary.split("AI review skipped: no API key")).toHaveLength(2);
  });

  it("leaves a single blank line between sections", () => {
    const summary = renderSummary({
      score: 100,
      findings: [],
      notes: ["AI review skipped: no API key"],
      failOn: "critical",
      conclusion: "success",
      stats: { filesReviewed: 4, filesTotal: 4, notes: [] },
    });
    expect(summary).not.toContain("\n\n\n");
  });

  it("summarizes the rest when there are many findings", () => {
    const summary = renderSummary({
      score: 0,
      findings: Array.from({ length: 9 }, (_, i) => mk({ line: i + 1 })),
      notes: [],
      failOn: "high",
      conclusion: "failure",
    });
    expect(summary).toContain("…and 4 more");
  });

  it("renders a crash summary without leaking anything", () => {
    const summary = renderErrorSummary("boom: connection reset");
    expect(summary).toContain("## repo-doctor — review failed");
    expect(summary).toContain("boom: connection reset");
    expect(summary).toContain("/repodoctor rerun");
  });
});
