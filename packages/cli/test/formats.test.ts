import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Finding, PassResult } from "@repo-doctor/core";
import { renderReport, toAgentReport, type Report } from "../src/formats.js";

/** The `agent` shape from BUILD_GUIDE_V2 M21, written as a schema so a drift breaks a test. */
const agentReportSchema = z
  .object({
    status: z.enum(["pass", "warn", "fail"]),
    pass: z.string(),
    score: z.number().min(0).max(100),
    summary: z.string().min(1),
    findings: z.array(
      z
        .object({
          id: z.string(),
          rule: z.string(),
          severity: z.enum(["critical", "high", "medium", "low", "info"]),
          file: z.string(),
          line: z.number().int().positive(),
          why: z.string(),
          fix: z.string(),
          autofix: z.boolean(),
          baselined: z.literal(true).optional(),
        })
        .strict(),
    ),
    next: z.string().min(1),
  })
  .strict();

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "a".repeat(16),
    ruleId: "SEC-001",
    title: "AWS access key in source",
    severity: "critical",
    confidence: "high",
    file: "src/config.ts",
    line: 4,
    why: "The value matches an AWS access key prefix and has the length of a real key.",
    fixHint: "Move the key to an environment variable and rotate it.",
    tags: [],
    ...overrides,
  } as Finding;
}

function result(findings: Finding[], overrides: Partial<PassResult> = {}): PassResult {
  return {
    pass: "local",
    findings,
    fresh: findings,
    baselined: [],
    reportOnly: [],
    conclusion: findings.some((f) => f.severity === "critical") ? "failure" : "success",
    score: findings.length === 0 ? 100 : 62,
    notes: [],
    stats: { filesReviewed: 2, filesTotal: 3, notes: [] },
    durationMs: 12,
    ...overrides,
  } as PassResult;
}

function reportOf(findings: Finding[], overrides: Partial<Report> = {}): Report {
  return {
    result: result(findings),
    pass: "local",
    gate: "critical",
    notes: ["`.repo-doctor.yml` was read from the working tree."],
    configSource: ".repo-doctor.yml",
    agentAuthored: false,
    version: "0.3.0",
    ...overrides,
  };
}

/** Code points, not literals: a test file should not carry control characters of its own. */
const ESC = String.fromCharCode(27);
const ANSI = `${ESC}[`;
const stripAnsi = (text: string): string => text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");

describe("agent format", () => {
  it("matches the documented shape, with nothing extra", () => {
    const parsed = agentReportSchema.safeParse(toAgentReport(reportOf([finding()])));
    expect(parsed.success).toBe(true);
  });

  it("reports a blocking finding as fail and says what to do next", () => {
    const agent = toAgentReport(reportOf([finding()]));
    expect(agent.status).toBe("fail");
    expect(String(agent.next)).toContain("--format agent");
    expect(String(agent.summary)).toContain("Fix the critical-or-above findings");
  });

  it("reports a finding under the gate as warn, not fail", () => {
    const agent = toAgentReport(reportOf([finding({ severity: "low", ruleId: "STY-001" })]));
    expect(agent.status).toBe("warn");
    expect(String(agent.next)).toContain("Nothing blocks");
  });

  it("reports a clean pass with nothing to fix", () => {
    const agent = toAgentReport(reportOf([]));
    expect(agent).toMatchObject({
      status: "pass",
      score: 100,
      findings: [],
      summary: "No findings.",
    });
  });

  it("marks a baselined finding so an agent does not try to fix it again", () => {
    const base = finding({ baselined: true, severity: "critical" } as Partial<Finding>);
    const agent = toAgentReport(reportOf([base]));
    expect((agent.findings as Array<Record<string, unknown>>)[0]?.baselined).toBe(true);
  });

  it("carries the autofix flag only when the fix is safe to apply", () => {
    const safe = finding({
      fix: { safety: "safe", edits: [{ file: "a", line: 1, replacement: "b" }] },
    } as Partial<Finding>);
    const review = finding({
      fix: { safety: "review", edits: [{ file: "a", line: 1, replacement: "b" }] },
    } as Partial<Finding>);
    const [first] = toAgentReport(reportOf([safe])).findings as Array<{ autofix: boolean }>;
    const [second] = toAgentReport(reportOf([review])).findings as Array<{ autofix: boolean }>;
    expect(first?.autofix).toBe(true);
    expect(second?.autofix).toBe(false);
  });

  it("is valid JSON with no ANSI escapes, because the reader is a model", () => {
    const text = renderReport(reportOf([finding()]), "agent", false);
    expect(text).not.toContain(ANSI);
    expect(() => JSON.parse(text)).not.toThrow();
  });
});

describe("other formats", () => {
  it("text names the rule, the location and the fix", () => {
    const text = renderReport(reportOf([finding()]), "text", false);
    expect(text).toContain("SEC-001");
    expect(text).toContain("src/config.ts:4");
    expect(text).toContain("Fix:");
  });

  it("adds colour only when colour is on", () => {
    const plain = renderReport(reportOf([finding()]), "text", false);
    const coloured = renderReport(reportOf([finding()]), "text", true);
    expect(plain).not.toContain(ANSI);
    expect(coloured).toContain(ANSI);
    expect(stripAnsi(coloured)).toBe(plain);
  });

  it("json carries the finding, the gate and the config source", () => {
    const parsed = JSON.parse(renderReport(reportOf([finding()]), "json", false)) as Record<
      string,
      unknown
    >;
    expect(parsed).toMatchObject({
      tool: "repo-doctor",
      version: "0.3.0",
      status: "fail",
      pass: "local",
      gate: "critical",
    });
    expect(JSON.stringify(parsed)).toContain("SEC-001");
  });

  it("sarif is 2.1.0 with one rule and one result", () => {
    const sarif = JSON.parse(renderReport(reportOf([finding()]), "sarif", false)) as {
      version: string;
      runs: Array<{ results: unknown[]; tool: { driver: { rules: unknown[] } } }>;
    };
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]?.results).toHaveLength(1);
    expect(sarif.runs[0]?.tool.driver.rules).toHaveLength(1);
  });

  it("md is a table a job summary can render, with the notes folded away", () => {
    const md = renderReport(reportOf([finding()]), "md", false);
    expect(md).toContain("| Severity | Location | Rule | Finding |");
    expect(md).toContain("SEC-001");
    expect(md).toContain("<details>");
  });

  it("says plainly when there is nothing to report", () => {
    const md = renderReport(reportOf([]), "md", false);
    expect(md).toContain("No findings.");
    expect(renderReport(reportOf([]), "text", false)).toContain("No findings");
  });
});
