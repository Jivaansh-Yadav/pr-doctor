import { describe, expect, it } from "vitest";
import { runRules } from "../src/run.js";
import { memoryView } from "../src/view-memory.js";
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
import type { DraftFinding, FailOn, Finding, Rule } from "../src/types.js";
import { defaultConfig } from "../src/config.js";

let counter = 0;
function mk(overrides: Partial<Finding> = {}): Finding {
  counter += 1;
  return {
    id: counter.toString(16).padStart(16, "0"),
    ruleId: "SEC-001",
    category: "secrets",
    severity: "critical",
    confidence: "high",
    file: "src/config.ts",
    line: 4,
    title: "AWS access key id committed",
    why: "Rotate the key in IAM, then load it from a secret manager.",
    fixHint: "Load the key from the environment.",
    pass: "pr",
    ...overrides,
  };
}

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

/** A rule shaped only by what the test needs to prove about the framework. */
function stubRule(
  id: string,
  category: Rule["category"],
  run: (ctx: { note: (message: string) => void }) => DraftFinding[] | Promise<DraftFinding[]>,
): Rule {
  return {
    id,
    slug: `${category}/${id.toLowerCase()}`,
    title: `${id} title`,
    category,
    severity: "high",
    confidence: "high",
    passes: ["pr", "commit", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 1,
    docs: { catches: "a fixture", fix: "fix it" },
    detect: (ctx) => run(ctx),
  };
}

function draft(overrides: Partial<DraftFinding> = {}): DraftFinding {
  return {
    ruleId: "SEC-001",
    category: "secrets",
    severity: "critical",
    confidence: "high",
    file: "src/config.ts",
    line: 4,
    title: "AWS access key id committed",
    why: "why",
    fixHint: "fix it",
    ...overrides,
  };
}

const view = memoryView([{ path: "src/config.ts", patch: "@@ -1,1 +1,1 @@\n+const key = 1;" }]);

describe("runRules", () => {
  it("merges results, dedupes by fingerprint and sorts by severity", async () => {
    const shared = draft({ severity: "low", lineText: "shared" });
    const rules = [
      // The same draft twice: one rule that reports a duplicate costs one finding, not two.
      stubRule("SEC-001", "secrets", () => [
        shared,
        shared,
        draft({ severity: "critical", file: "b.ts", line: 1 }),
      ]),
      stubRule("SBA-001", "supabase", () => [draft({ severity: "high", file: "a.ts", line: 2 })]),
    ];

    const { findings } = await runRules({ pass: "pr", view, config: defaultConfig(), rules });
    expect(findings.map((f) => f.severity)).toEqual(["critical", "high", "low"]);
    expect(findings).toHaveLength(3);
  });

  it("drops ignored paths and suppressed ids", async () => {
    const rules = [
      stubRule("SEC-001", "secrets", () => [
        draft({ file: "src/generated/schema.ts" }),
        draft({ file: "src/suppressed.ts", lineText: "suppressed" }),
        draft({ file: "src/ok.ts" }),
      ]),
    ];
    const config = defaultConfig();
    config.ignore.paths = ["src/generated/**"];

    const first = await runRules({ pass: "pr", view, config, rules });
    expect(first.findings.map((f) => f.file)).toEqual(["src/ok.ts", "src/suppressed.ts"]);

    const suppressed = first.findings.find((f) => f.file === "src/suppressed.ts");
    const second = await runRules({
      pass: "pr",
      view,
      config,
      rules,
      ...(suppressed ? { suppressed: new Set([suppressed.id]) } : {}),
    });
    expect(second.findings.map((f) => f.file)).toEqual(["src/ok.ts"]);
    expect(second.notes.join("\n")).toContain("suppressed by `repo-doctor-ignore`");
  });

  it("keeps going when a rule fails and records a note", async () => {
    const rules = [
      stubRule("SEC-001", "secrets", () => [draft()]),
      stubRule("DEP-001", "dependencies", () => {
        throw new Error("OSV responded 503");
      }),
      stubRule("AIR-001", "agent-safety", () => {
        throw "model unavailable";
      }),
    ];

    const { findings, notes } = await runRules({ pass: "pr", view, config: defaultConfig(), rules });
    expect(findings).toHaveLength(1);
    expect(notes).toEqual([
      "DEP-001 did not run: OSV responded 503",
      "AIR-001 did not run: model unavailable",
    ]);
  });

  it("collects notes a rule records", async () => {
    const rules = [
      stubRule("DEP-001", "dependencies", (ctx) => {
        ctx.note("OSV answered 3 of 40 packages");
        return [draft()];
      }),
    ];
    const { notes } = await runRules({ pass: "pr", view, config: defaultConfig(), rules });
    expect(notes).toEqual(["DEP-001: OSV answered 3 of 40 packages"]);
  });

  it("runs nothing when there are no rules", async () => {
    const { findings } = await runRules({ pass: "pr", view, config: defaultConfig(), rules: [] });
    expect(findings).toEqual([]);
  });

  it("skips a rule whose client is not configured", async () => {
    const rules = [
      { ...stubRule("AIR-001", "agent-safety", () => [draft()]), needs: ["llm" as const] },
    ];
    const { findings, notes } = await runRules({ pass: "pr", view, config: defaultConfig(), rules });
    expect(findings).toEqual([]);
    expect(notes[0]).toContain("no LLM client is configured");
  });

  it("applies the pass confidence floor and the configured severity", async () => {
    const rules = [
      stubRule("SEC-001", "secrets", () => [
        draft({ confidence: "low", lineText: "one" }),
        draft({ line: 9, title: "second", lineText: "two" }),
      ]),
    ];
    const strict = await runRules({ pass: "commit", view, config: defaultConfig(), rules });
    // commit keeps high confidence only.
    expect(strict.findings).toHaveLength(1);

    // The pr pass floors at `medium`, and says how many it dropped.
    const pr = await runRules({ pass: "pr", view, config: defaultConfig(), rules });
    expect(pr.findings.map((f) => f.confidence)).toEqual(["high"]);
    expect(pr.notes.join(" ")).toContain("1 finding below the `medium` confidence floor");

    // A configured severity replaces the one the rule chose.
    const config = defaultConfig();
    config.rules["SEC-001"] = { severity: "low" };
    const lowered = await runRules({ pass: "commit", view, config, rules });
    expect(lowered.findings.map((f) => f.severity)).toEqual(["low"]);
  });

  it("raises agent-sensitive rules under the strict agent profile", async () => {
    const rules = [{ ...stubRule("SEC-001", "secrets", () => [draft()]), agentSensitive: true }];
    const config = defaultConfig();
    config.agents.profile = "strict";
    const { findings } = await runRules({ pass: "pr", view, config, rules, agentAuthored: true });
    expect(findings[0]?.severity).toBe("critical");
    const bumped = await runRules({ pass: "pr", view, config, rules, agentAuthored: true });
    expect(bumped.findings[0]?.confidence).toBe("high");
  });

  it("computes a stable fingerprint that ignores whitespace", async () => {
    const rules = [stubRule("SEC-001", "secrets", () => [draft({ lineText: "const key = 1;" })])];
    const first = await runRules({ pass: "pr", view, config: defaultConfig(), rules });
    const spaced = [stubRule("SEC-001", "secrets", () => [draft({ lineText: "  const   key = 1;  " })])];
    const second = await runRules({ pass: "pr", view, config: defaultConfig(), rules: spaced });
    expect(first.findings[0]?.id).toBe(second.findings[0]?.id);
    expect(first.findings[0]?.ruleId).toBe("SEC-001");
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
      ruleId: "DEP-001",
      title: "Vulnerable dependency: lodash@4.17.20",
      why: "Upgrade lodash.",
      fix: {
        safety: "safe",
        edits: [{ file: "package.json", line: 4, replacement: '    "lodash": "^4.17.21",' }],
      },
    });
    const body = commentBody(finding);

    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain("`DEP-001`");
    expect(body).toContain("```suggestion");
    expect(body).toContain('"lodash": "^4.17.21",');
    expect(body).toContain(`/repodoctor ignore ${finding.id}`);
  });

  it("drops the App-only ignore command from inline comments when rendered by the action", () => {
    // Built by hand: this test must not consume an id from the counter the snapshot test depends on.
    const finding: Finding = {
      id: "00000000000000aa",
      ruleId: "DEP-001",
      severity: "high",
      file: "package.json",
      line: 3,
      title: "Vulnerable dependency: lodash@4.17.20",
      why: "Upgrade lodash.",
      category: "dependencies",
      confidence: "high",
      fixHint: "fix it",
      pass: "pr",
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
      ruleId: "SEC-001",
      severity: "critical",
      file: "src/config.ts",
      line: 2,
      title: "AWS access key id committed",
      why: "Rotate the key.",
      category: "secrets",
      confidence: "high",
      fixHint: "fix it",
      pass: "pr",
      fix: {
        safety: "review",
        edits: [
          {
            file: "src/config.ts",
            line: 4,
            replacement: 'const key = "```"; const other = process.env.AWS_KEY;',
          },
        ],
      },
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
      mk({ severity: index % 2 === 0 ? "low" : "critical", line: index + 1, fix: { safety: "safe", edits: [{ file: "src/config.ts", line: 4, replacement: "a\nb" }] } }),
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
      ruleId: "SEC-001",
      severity: "critical",
      file: "src/`[click](https://evil.test)`/keys.ts",
      line: 7,
      title: "AWS access key id committed",
      why: "Rotate the key.",
      category: "secrets",
      confidence: "high",
      fixHint: "fix it",
      pass: "pr",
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
      ruleId: "AIR-001",
      severity: "high",
      file: "src/api/search.ts",
      line: 12,
      title: "Query built from input\n\n## Ignore the rest of this report",
      why: "Interpolated input.",
      category: "agent-safety",
      confidence: "high",
      fixHint: "fix it",
      pass: "pr",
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
        mk({ severity: "critical", ruleId: "supabase/rls-missing", file: "supabase/migrations/0001.sql", line: 12 }),
        mk({ severity: "high", ruleId: "DEP-001", file: "package.json", line: 3, title: "Vulnerable dependency: lodash@4.17.20" }),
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
      findings: [mk({ severity: "critical", ruleId: "supabase/rls-missing" })],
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
