import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  describeConfig,
  isRuleOff,
  parseConfigObject,
  ruleOverride,
} from "../src/config.js";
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
    expect(run.tool.driver.name).toBe("repo-doctor");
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

describe("ignore.rules", () => {
  const analyzer: Analyzer = {
    name: "secrets",
    run: async () => ({
      findings: [
        finding({ id: await findingId("secrets/aws-access-key", "f.sql", "c") }),
        finding({ id: await findingId("supabase/policy-open", "f.sql", "a"), rule: "supabase/policy-open" }),
        finding({ id: await findingId("supabase/rls-missing", "f.sql", "b"), rule: "supabase/rls-missing" }),
      ],
      notes: [],
    }),
  };

  it("drops a whole family and says how many were suppressed", async () => {
    const config = defaultConfig();
    config.ignore.rules = ["supabase/*"];
    const result = await runAnalyzers(contextWith([fileWithLines("f.sql", ["a"])], { config }), [analyzer]);
    expect(result.findings.map((item) => item.rule)).toEqual(["secrets/aws-access-key"]);
    expect(result.notes.join("\n")).toContain("2 findings suppressed by `ignore.rules`");
  });

  it("supports a catch-all", async () => {
    const config = defaultConfig();
    config.ignore.rules = ["*"];
    const result = await runAnalyzers(contextWith([fileWithLines("f.sql", ["a"])], { config }), [analyzer]);
    expect(result.findings).toEqual([]);
  });

  it("stays quiet when nothing was suppressed", async () => {
    const config = defaultConfig();
    config.ignore.rules = ["ai/*"];
    const result = await runAnalyzers(contextWith([fileWithLines("f.sql", ["a"])], { config }), [analyzer]);
    expect(result.notes).toEqual([]);
  });
});

describe("config version 2", () => {
  it("defaults to the vibecoder preset and an empty rule map", () => {
    const config = defaultConfig();
    expect(config.version).toBe(2);
    expect(config.preset).toBe("vibecoder");
    expect(config.rules).toEqual({});
    expect(config.passes.pr.failOn).toBe("critical");
    expect(config.ignore).toEqual({ paths: [], rules: [] });
  });

  it("parses a version 2 file with per-rule overrides", () => {
    const parsed = parseConfigObject({
      version: 2,
      preset: "strict",
      passes: { pr: { failOn: "high", minConfidence: "high", categories: ["secrets"] } },
      rules: { "WEB-024": "off", "AGT-016": { severity: "medium", options: { maxFiles: 40 } }, "SBA-*": "off" },
      ignore: { paths: ["docs/**"], rules: ["SEC-011"] },
    });
    expect(parsed.warnings).toEqual([]);
    expect(parsed.config.preset).toBe("strict");
    expect(parsed.config.passes.pr.failOn).toBe("high");
    expect(parsed.config.passes.pr.categories).toEqual(["secrets"]);
    expect(parsed.config.rules["WEB-024"]).toBe("off");
    expect(parsed.config.rules["AGT-016"]).toEqual({ severity: "medium", options: { maxFiles: 40 } });
    expect(parsed.config.ignore.rules).toEqual(["SEC-011"]);
  });

  it("keeps the vibecoder gate at critical but tightens strict to high", () => {
    expect(parseConfigObject({ version: 2 }).config.passes.pr.failOn).toBe("critical");
    expect(parseConfigObject({ version: 2, preset: "strict" }).config.passes.pr.failOn).toBe("high");
    // An explicit value wins over the preset.
    expect(parseConfigObject({ version: 2, preset: "strict", passes: { pr: { failOn: "critical" } } }).config.passes.pr.failOn).toBe("critical");
  });

  it("maps a version 1 file onto version 2 with one deprecation warning", () => {
    const parsed = parseConfigObject({
      version: 1,
      failOn: "high",
      ignorePaths: ["docs/**"],
      ignoreRules: ["secrets/high-entropy"],
      rules: {
        secrets: { enabled: false },
        supabaseRls: { publicTables: ["orders"] },
        dependencies: { minSeverity: "medium" },
        aiReview: { enabled: false, maxFiles: 3 },
      },
    });
    expect(parsed.deprecated).toBe(true);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain(".repo-doctor.yml");
    expect(parsed.config.passes.pr.failOn).toBe("high");
    expect(parsed.config.passes.commit.failOn).toBe("high");
    expect(parsed.config.ignore.paths).toEqual(["docs/**"]);
    expect(parsed.config.ignore.rules).toEqual(["secrets/high-entropy"]);
    expect(parsed.config.rules["SEC-*"]).toBe("off");
    expect(parsed.config.rules["SBA-001"]).toEqual({ options: { publicTables: ["orders"] } });
    expect(parsed.config.rules["DEP-001"]).toEqual({ severity: "medium" });
    expect(parsed.config.rules["AIR-001"]).toEqual({ options: { maxFiles: 3 } });
  });

  it("detects a version 1 file that never declared a version", () => {
    const parsed = parseConfigObject({ failOn: "never" });
    expect(parsed.deprecated).toBe(true);
    expect(parsed.config.passes.pr.failOn).toBe("never");
  });

  it("warns about unknown keys and bad values instead of throwing", () => {
    const parsed = parseConfigObject({ version: 2, failOn: "sometimes", rules: { "not a rule": "off" } });
    expect(parsed.warnings.join("\n")).toContain("failOn");
    expect(parsed.warnings.join("\n")).toContain("rules.not a rule");
  });

  it("resolves the most specific rule override", () => {
    const config = defaultConfig();
    config.rules["*"] = "off";
    config.rules["SEC-*"] = { severity: "low" };
    config.rules["SEC-001"] = "off";
    expect(ruleOverride(config, "SEC-001")).toBe("off");
    expect(ruleOverride(config, "SEC-002")).toEqual({ severity: "low" });
    expect(ruleOverride(config, "WEB-001")).toBe("off");
    expect(isRuleOff(config, "DEP-001")).toBe(true);
  });

  it("prints the effective config so a surprising run can be explained from the log", () => {
    const config = defaultConfig();
    config.ignore.paths = ["docs/**"];
    config.ignore.rules = ["SEC-011"];
    const text = describeConfig(config);
    expect(text).toContain("preset: vibecoder");
    expect(text).toContain("ignore.paths: [docs/**]");
    expect(text).toContain("ignore.rules: [SEC-011]");
    expect(text).toContain("failOn critical");
  });
});
