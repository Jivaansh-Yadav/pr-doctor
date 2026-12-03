import { describe, expect, it } from "vitest";
import { defaultConfig, describeConfig, parseConfigObject } from "../src/config.js";
import { runAnalyzers } from "../src/runner.js";
import { toSarif, toSarifUri } from "../src/sarif.js";
import { findingId } from "../src/id.js";
import { analyzeSecrets } from "../src/analyzers/secrets.js";
import type { Analyzer, Finding } from "../src/types.js";
import { contextWith, fileWithLines } from "./utils.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "0123456789abcdef",
    rule: "secrets/aws-access-key",
    severity: "critical",
    file: "src/config.ts",
    line: 12,
    title: "AWS access key committed",
    explanation: "Load it from a secret manager. Masked match: AKIA... (20 characters).",
    source: "secrets",
    ...overrides,
  };
}

describe("toSarifUri", () => {
  it("keeps slashes and encodes everything a URI would misread", () => {
    expect(toSarifUri("src/config.ts")).toBe("src/config.ts");
    expect(toSarifUri("./src/a b.ts")).toBe("src/a%20b.ts");
    expect(toSarifUri("src/weird#name?.ts")).toBe("src/weird%23name%3F.ts");
    expect(toSarifUri("apps\\web\\index.ts")).toBe("apps/web/index.ts");
  });

  it("does not double-encode a path that is already safe", () => {
    expect(toSarifUri("supabase/migrations/0001_init.sql")).toBe("supabase/migrations/0001_init.sql");
  });
});

describe("toSarif", () => {
  it("produces a 2.1.0 log with one result per finding", () => {
    const log = toSarif([finding()], { version: "0.3.0" });
    expect(log.$schema).toContain("sarif-2.1.0");
    expect(log.version).toBe("2.1.0");
    expect(log.runs).toHaveLength(1);

    const run = log.runs[0]!;
    expect(run.tool.driver.name).toBe("PR Doctor");
    expect(run.tool.driver.version).toBe("0.3.0");
    expect(run.results).toHaveLength(1);

    const result = run.results[0]!;
    expect(result.ruleId).toBe("secrets/aws-access-key");
    expect(result.level).toBe("error");
    expect(result.message.text).toContain("AWS access key committed");
    expect(result.locations[0]!.physicalLocation.artifactLocation.uri).toBe("src/config.ts");
    expect(result.locations[0]!.physicalLocation.region).toEqual({ startLine: 12, endLine: 12 });
    expect(result.partialFingerprints.prDoctorFindingId).toBe("0123456789abcdef");
    expect(result.properties.severity).toBe("critical");
  });

  it("maps severity onto SARIF levels", () => {
    const log = toSarif([
      finding({ id: "a", severity: "critical" }),
      finding({ id: "b", severity: "high", rule: "supabase/policy-open" }),
      finding({ id: "c", severity: "medium", rule: "supabase/public-bucket" }),
      finding({ id: "d", severity: "low", rule: "secrets/high-entropy" }),
    ]);
    const levels = log.runs[0]!.results.map((result) => `${result.ruleId}:${result.level}`);
    expect(levels).toEqual([
      "secrets/aws-access-key:error",
      "supabase/policy-open:error",
      "supabase/public-bucket:warning",
      "secrets/high-entropy:note",
    ]);
  });

  it("links every result to its rule and emits each rule once", () => {
    const log = toSarif([
      finding({ id: "a" }),
      finding({ id: "b", line: 20 }),
      finding({ id: "c", rule: "deps/osv", severity: "high", source: "deps" }),
    ]);
    const run = log.runs[0]!;
    expect(run.tool.driver.rules.map((rule) => rule.id)).toEqual(["deps/osv", "secrets/aws-access-key"]);
    expect(run.tool.driver.rules[1]!.shortDescription.text).toBe("AWS access key committed");
    expect(run.tool.driver.rules[1]!.helpUri).toBe(
      "https://github.com/Jivaansh-Yadav/pr-doctor/blob/main/docs/Rules.md",
    );

    for (const result of run.results) {
      expect(run.tool.driver.rules[result.ruleIndex]!.id).toBe(result.ruleId);
    }
  });

  it("gives a rule that fires at several severities its worst level", () => {
    const log = toSarif([
      finding({ id: "a", rule: "deps/osv", severity: "critical", source: "deps" }),
      finding({ id: "b", rule: "deps/osv", severity: "low", source: "deps" }),
    ]);
    const rule = log.runs[0]!.tool.driver.rules.find((candidate) => candidate.id === "deps/osv");
    expect(rule?.defaultConfiguration.level).toBe("error");
  });

  it("returns an empty result set rather than a broken document", () => {
    const log = toSarif([]);
    expect(log.runs[0]!.results).toEqual([]);
    expect(log.runs[0]!.tool.driver.rules).toEqual([]);
  });

  it("never carries the unmasked secret", async () => {
    // Assembled so this file does not itself look like a leaked key to the rule under test.
    const secret = ["AKIA", "3J7QK2M5XWZ8YV4T"].join("");
    const ctx = contextWith([fileWithLines("src/config.ts", [`const awsKey = "${secret}";`])]);
    const findings = await analyzeSecrets(ctx);
    expect(findings).toHaveLength(1);

    const log = toSarif(findings);
    expect(JSON.stringify(log)).not.toContain(secret);
    expect(log.runs[0]!.results[0]!.message.text).toContain("Masked match");
  });

  it("is deterministic: same findings, same JSON", () => {
    const first = JSON.stringify(toSarif([finding({ id: "b", line: 20 }), finding({ id: "a" })]));
    const second = JSON.stringify(toSarif([finding({ id: "a" }), finding({ id: "b", line: 20 })]));
    expect(first).toBe(second);
  });
});

describe("ignoreRules", () => {
  it("defaults to an empty list", () => {
    expect(defaultConfig().ignoreRules).toEqual([]);
  });

  it("parses a list of rule ids and globs", () => {
    const parsed = parseConfigObject({ ignoreRules: ["secrets/high-entropy", "ai/*"] });
    expect(parsed.config.ignoreRules).toEqual(["secrets/high-entropy", "ai/*"]);
    expect(parsed.warnings).toEqual([]);
  });

  it("warns instead of throwing when the value is not a list of strings", () => {
    const parsed = parseConfigObject({ ignoreRules: "secrets/high-entropy" });
    expect(parsed.config.ignoreRules).toEqual([]);
    expect(parsed.warnings.join("\n")).toContain("ignoreRules");
  });

  it("drops matching findings and says how many it dropped", async () => {
    const analyzer: Analyzer = {
      name: "secrets",
      run: async () => [
        finding({ id: await findingId("secrets/high-entropy", "src/a.ts", "x"), rule: "secrets/high-entropy" }),
        finding({ id: await findingId("secrets/aws-access-key", "src/a.ts", "y") }),
      ],
    };
    const ctx = contextWith([fileWithLines("src/a.ts", ["x"])], {
      config: { ...defaultConfig(), ignoreRules: ["secrets/high-entropy"] },
    });

    const { findings, notes } = await runAnalyzers(ctx, [analyzer]);
    expect(findings.map((item) => item.rule)).toEqual(["secrets/aws-access-key"]);
    expect(notes).toEqual(["1 finding suppressed by `ignoreRules` in `.prdoctor.yml`."]);
  });

  it("accepts a wildcard per group, and a bare * for everything", async () => {
    const analyzer: Analyzer = {
      name: "supabase",
      run: async () => [
        finding({ id: await findingId("supabase/policy-open", "f.sql", "a"), rule: "supabase/policy-open" }),
        finding({ id: await findingId("supabase/rls-missing", "f.sql", "b"), rule: "supabase/rls-missing" }),
        finding({ id: await findingId("secrets/aws-access-key", "f.sql", "c") }),
      ],
    };

    const groupCtx = contextWith([fileWithLines("f.sql", ["a"])], {
      config: { ...defaultConfig(), ignoreRules: ["supabase/*"] },
    });
    expect((await runAnalyzers(groupCtx, [analyzer])).findings.map((item) => item.rule)).toEqual([
      "secrets/aws-access-key",
    ]);

    const allCtx = contextWith([fileWithLines("f.sql", ["a"])], {
      config: { ...defaultConfig(), ignoreRules: ["*"] },
    });
    expect((await runAnalyzers(allCtx, [analyzer])).findings).toEqual([]);
  });

  it("stays quiet when nothing was suppressed", async () => {
    const analyzer: Analyzer = { name: "secrets", run: async () => [finding()] };
    const ctx = contextWith([fileWithLines("src/a.ts", ["x"])], {
      config: { ...defaultConfig(), ignoreRules: ["supabase/*"] },
    });
    expect((await runAnalyzers(ctx, [analyzer])).notes).toEqual([]);
  });
});

describe("describeConfig", () => {
  it("prints the ignore lists so a surprising run can be explained from the log", () => {
    const text = describeConfig({
      ...defaultConfig(),
      ignorePaths: ["docs/**"],
      ignoreRules: ["secrets/high-entropy"],
    });
    expect(text).toContain("ignoreRules: [secrets/high-entropy]");
    expect(text).toContain("ignorePaths: [docs/**]");
  });
});
