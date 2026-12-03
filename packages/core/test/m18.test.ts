import { describe, expect, it } from "vitest";
import {
  applyBaseline,
  baselineFrom,
  parseBaseline,
  parseBaselineOrNull,
  serializeBaseline,
  unusedBaselineEntries,
} from "../src/baseline.js";
import { defaultConfig } from "../src/config.js";
import { keepsLowConfidence, runPass } from "../src/engine.js";
import {
  IgnoreIndex,
  MAX_IGNORES_PER_CHANGE,
  collectIgnores,
  directiveProblem,
  parseIgnoreLine,
} from "../src/ignores.js";
import { selectRules } from "../src/run.js";
import { memoryView } from "../src/view-memory.js";
import type { DraftFinding, Rule } from "../src/types.js";

function stubRule(
  id: string,
  overrides: Partial<Rule> = {},
  detect: Rule["detect"] = () => [draft({ lineText: id })],
): Rule {
  return {
    id,
    slug: overrides.slug ?? `test/${id.toLowerCase()}`,
    title: `${id} title`,
    category: "secrets",
    severity: "high",
    confidence: "high",
    passes: ["commit", "pr", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 1,
    docs: { catches: "a fixture", fix: "fix it" },
    ...overrides,
    detect,
  };
}

function draft(overrides: Partial<DraftFinding> = {}): DraftFinding {
  return {
    ruleId: "SEC-001",
    category: "secrets",
    severity: "critical",
    confidence: "high",
    file: "src/config.ts",
    line: 2,
    title: "AWS access key id committed",
    why: "why",
    fixHint: "fix it",
    ...overrides,
  };
}

const view = memoryView([
  { path: "src/config.ts", patch: "@@ -1,1 +1,2 @@\n const a = 1;\n+const key = \"value\";" },
]);

describe("pass selection matrix", () => {
  const fast = stubRule("SEC-001", { cost: "fast" });
  const medium = stubRule("SBA-001", { cost: "medium", category: "supabase" });
  const slow = stubRule("DEP-001", { cost: "slow", category: "dependencies" });
  const prOnly = stubRule("AIR-001", { passes: ["pr", "manual"], category: "agent-safety" });
  const rules = [fast, medium, slow, prOnly];
  const config = defaultConfig();

  it("commit takes fast rules only, and only the categories it covers", () => {
    const selected = selectRules(rules, { pass: "commit", config }).map((rule) => rule.id);
    expect(selected).toEqual(["SEC-001"]);
  });

  it("pr takes everything declared for it", () => {
    const selected = selectRules(rules, { pass: "pr", config }).map((rule) => rule.id);
    expect(selected).toEqual(["SEC-001", "SBA-001", "DEP-001", "AIR-001"]);
  });

  it("scheduled takes every cost, so a slow rule runs somewhere", () => {
    const selected = selectRules(rules, { pass: "scheduled", config }).map((rule) => rule.id);
    expect(selected).toEqual(["SEC-001", "SBA-001", "DEP-001"]);
  });

  it("local is fast-only, because a pre-commit hook has seconds", () => {
    const selected = selectRules(rules, { pass: "local", config }).map((rule) => rule.id);
    expect(selected).toEqual(["SEC-001"]);
  });

  it("a rule switched off in config is not selected", () => {
    const strict = defaultConfig();
    strict.rules = { "SEC-001": "off" };
    const selected = selectRules(rules, { pass: "pr", config: strict }).map((rule) => rule.id);
    expect(selected).not.toContain("SEC-001");
  });

  it("one engine call produces a different rule set per pass", async () => {
    const run = async (pass: "commit" | "scheduled") =>
      (await runPass({ pass, view, config, rules, ignores: new IgnoreIndex() })).ran;

    expect(await run("commit")).toEqual(["SEC-001"]);
    expect(await run("scheduled")).toEqual(["SEC-001", "SBA-001", "DEP-001"]);
  });
});

describe("inline ignores", () => {
  it("parses the four comment styles", () => {
    for (const line of [
      "// repo-doctor-ignore SEC-011: generated fixture, not a real credential",
      "# repo-doctor-ignore SEC-011: generated fixture, not a real credential",
      "-- repo-doctor-ignore SEC-011: generated fixture, not a real credential",
      "  <!-- repo-doctor-ignore SEC-011: generated fixture, not a real credential -->",
    ]) {
      const parsed = parseIgnoreLine(line);
      expect(parsed?.rules).toEqual(["SEC-011"]);
      expect(parsed?.reason).toBe("generated fixture, not a real credential");
    }
  });

  it("refuses a marker that is not in a comment", () => {
    expect(parseIgnoreLine('const marker = "repo-doctor-ignore SEC-011: reason";')).toBeNull();
    expect(parseIgnoreLine(`export const IGNORE_MARKER = "repo-doctor-ignore";`)).toBeNull();
    expect(parseIgnoreLine("const s = '// repo-doctor-ignore';")).toBeNull();
    expect(parseIgnoreLine("repo-doctor-ignoreEnabled messages")).toBeNull();
  });

  it("reads several rules, a family glob and no rule at all", () => {
    expect(parseIgnoreLine("// repo-doctor-ignore SEC-011,SBA-002: two at once")?.rules).toEqual([
      "SEC-011",
      "SBA-002",
    ]);
    expect(parseIgnoreLine("// repo-doctor-ignore SEC-*: the whole family is noisy here")?.rules).toEqual([
      "SEC-*",
    ]);
    expect(parseIgnoreLine("// repo-doctor-ignore: everything here is generated")?.rules).toEqual([]);
  });

  it("never throws on the lines a rule would report", () => {
    for (const line of ["", "//", "// repo-doctor-ignore", "// repo-doctor-ignore :", "<!-- -->"]) {
      expect(() => parseIgnoreLine(line)).not.toThrow();
    }
  });

  it("suppresses the finding on its line and the line below, and nothing else", () => {
    const directives = [
      { file: "a.ts", line: 4, rules: ["SEC-011"], reason: "generated fixture, not a credential", raw: "" },
      { file: "b.ts", line: 9, rules: ["SEC-*"], reason: "the whole family is noisy here", raw: "" },
    ];
    const index = new IgnoreIndex(directives);

    expect(index.covers({ file: "a.ts", line: 4, ruleId: "SEC-011" })).toBe(true);
    expect(index.covers({ file: "a.ts", line: 5, ruleId: "SEC-011" })).toBe(true);
    expect(index.covers({ file: "a.ts", line: 6, ruleId: "SEC-011" })).toBe(false);
    expect(index.covers({ file: "a.ts", line: 4, ruleId: "SEC-004" })).toBe(false);
    expect(index.covers({ file: "b.ts", line: 10, ruleId: "SEC-004" })).toBe(true);
    // The legacy slug is accepted while it is still printed.
    expect(index.covers({ file: "a.ts", line: 4, ruleId: "SEC-011", legacyId: "secrets/high-entropy" })).toBe(true);
    expect(index.covers({ file: "c.ts", line: 4, ruleId: "SEC-011" })).toBe(false);
  });

  it("drops the suppressed finding and says how many it hid", async () => {
    const rule = stubRule("SEC-001", { slug: "secrets/aws-access-key" });
    const directives = [
      {
        file: "src/config.ts",
        line: 1,
        rules: ["SEC-001"],
        reason: "placeholder in a tutorial, not a live key",
        raw: "",
      },
    ];
    const result = await runPass({
      pass: "pr",
      view,
      config: defaultConfig(),
      rules: [rule],
      ignores: new IgnoreIndex(directives),
    });

    expect(result.findings).toEqual([]);
    expect(result.notes.join("\n")).toContain("1 finding suppressed by `repo-doctor-ignore`");
  });

  it("audits the directive itself", () => {
    const problem = (line: string) => {
      const parsed = parseIgnoreLine(line);
      return parsed
        ? directiveProblem({ file: "a.ts", line: 1, raw: line, ...parsed })
        : "not a directive";
    };

    expect(problem("// repo-doctor-ignore SEC-011: generated fixture, not a real credential")).toBeUndefined();
    expect(problem("// repo-doctor-ignore SEC-011")).toBe("has no reason");
    expect(problem("// repo-doctor-ignore SEC-011: nah")).toBe("has a reason too short to explain anything");
    expect(problem("// repo-doctor-ignore: everything here is generated")).toBe("names no rule");
    expect(MAX_IGNORES_PER_CHANGE).toBe(3);
  });

  it("finds a directive on an unchanged line above the finding", async () => {
    // The line above an added line is usually unchanged context, which no diff "added lines" list
    // carries: the hunk does, and that is what the collector reads first.
    // Assembled, like every credential-shaped string in this repository: the tool reads this file.
    const fakeKey = ["AKIA", "3J7QK2M5XWZ8YV4T"].join("");
    const contextView = memoryView([
      {
        path: "src/config.ts",
        patch: `@@ -1,2 +1,3 @@\n const a = 1;\n // repo-doctor-ignore SEC-001: placeholder in a tutorial\n+const key = "${fakeKey}";`,
      },
    ]);
    const rule = stubRule("SEC-001", {}, () => [draft({ line: 3, lineText: "context case" })]);

    const index = await collectIgnores(contextView);
    expect(index.directives.map((directive) => directive.line)).toEqual([2]);

    const result = await runPass({ pass: "pr", view: contextView, config: defaultConfig(), rules: [rule], ignores: index });
    expect(result.findings).toEqual([]);
  });

  it("does not stretch a directive to a finding two lines below", async () => {
    const contextView = memoryView([
      {
        path: "src/config.ts",
        patch:
          "@@ -1,3 +1,4 @@\n // repo-doctor-ignore SEC-001: placeholder in a tutorial\n const a = 1;\n const b = 2;\n+const key = 3;",
      },
    ]);
    const rule = stubRule("SEC-001", {}, () => [draft({ line: 4, lineText: "far case" })]);

    const result = await runPass({
      pass: "pr",
      view: contextView,
      config: defaultConfig(),
      rules: [rule],
      ignores: await collectIgnores(contextView),
    });
    expect(result.findings).toHaveLength(1);
  });

  it("collects directives from full file content when the view can read", async () => {
    const index = await collectIgnores(
      memoryView([
        {
          path: "src/config.ts",
          content: "// repo-doctor-ignore SEC-001: placeholder in a tutorial\nconst key = \"AKIA…\";\n",
        },
      ]),
    );
    expect(index.directives).toHaveLength(1);
    expect(index.directives[0]?.line).toBe(1);
  });
});

describe("baseline", () => {
  it("round-trips through its own file format", () => {
    const baseline = baselineFrom(
      [
        { id: "b2" },
        { id: "a1" },
        { id: "a1" },
      ].map((entry) => ({ id: entry.id })) as never,
      "2026-12-03T00:00:00.000Z",
    );
    expect(baseline.fingerprints).toEqual(["a1", "b2"]);

    const text = serializeBaseline(baseline);
    expect(text.endsWith("\n")).toBe(true);
    expect(parseBaseline(text)).toEqual(baseline);
  });

  it("refuses a file it cannot trust instead of reporting a clean run", () => {
    expect(() => parseBaseline("not json")).toThrow("not valid JSON");
    expect(() => parseBaseline("{}")).toThrow("baseline version undefined is not supported");
    expect(() => parseBaseline('{"version":1,"createdAt":"x","fingerprints":"nope"}')).toThrow(
      "fingerprints must be an array of strings",
    );
    expect(parseBaselineOrNull(null)).toBeNull();
    expect(parseBaselineOrNull("   ")).toBeNull();
  });

  it("marks known findings and keeps them out of the conclusion", async () => {
    const rule = stubRule("SEC-001");
    const first = await runPass({ pass: "pr", view, config: defaultConfig(), rules: [rule], ignores: new IgnoreIndex() });
    const baseline = baselineFrom(first.findings, "2026-12-03T00:00:00.000Z");

    const second = await runPass({
      pass: "pr",
      view,
      config: defaultConfig(),
      rules: [rule],
      baseline,
      ignores: new IgnoreIndex(),
    });

    expect(second.fresh).toEqual([]);
    expect(second.baselined).toHaveLength(1);
    expect(second.baselined[0]?.baselined).toBe(true);
    expect(second.findings).toHaveLength(1);
    expect(second.conclusion).toBe("success");
    expect(second.score).toBe(100);
    expect(second.notes.join("\n")).toContain("1 known finding suppressed by `.repo-doctor/baseline.json`");
  });

  it("reports entries that no longer match anything", async () => {
    const result = await runPass({ pass: "pr", view, config: defaultConfig(), rules: [stubRule("SEC-001")], ignores: new IgnoreIndex() });
    const stale = baselineFrom(result.findings, "2026-12-03T00:00:00.000Z");
    stale.fingerprints.push("gone");

    const split = applyBaseline(result.findings, stale);
    expect(split.baselined).toHaveLength(1);
    expect(unusedBaselineEntries(stale, result.findings)).toEqual(["gone"]);
  });
});

describe("agent profile", () => {
  it("raises agent-sensitive rules by one level for an agent-authored change", async () => {
    const rule = stubRule("AGT-001", { category: "agent-safety", agentSensitive: true }, () => [
      draft({ severity: "high", lineText: "agent change" }),
    ]);
    const config = defaultConfig();
    config.agents.profile = "strict";

    const human = await runPass({ pass: "pr", view, config, rules: [rule], ignores: new IgnoreIndex() });
    const agent = await runPass({
      pass: "pr",
      view,
      config,
      rules: [rule],
      agentAuthored: true,
      ignores: new IgnoreIndex(),
    });

    expect(human.findings[0]?.severity).toBe("high");
    expect(agent.findings[0]?.severity).toBe("critical");
  });

  it("reports low-confidence findings without letting them decide the gate", async () => {
    const rule = stubRule("AGT-001", { category: "agent-safety", agentSensitive: true }, () => [
      draft({ severity: "critical", confidence: "low", lineText: "maybe" }),
    ]);
    const config = defaultConfig();
    config.agents.profile = "strict";

    const human = await runPass({ pass: "pr", view, config, rules: [rule], ignores: new IgnoreIndex() });
    // Default `pr` floor is medium: a low-confidence finding is not reported at all.
    expect(human.findings).toEqual([]);

    const agent = await runPass({
      pass: "pr",
      view,
      config,
      rules: [rule],
      agentAuthored: true,
      ignores: new IgnoreIndex(),
    });
    expect(agent.findings).toHaveLength(1);
    expect(agent.reportOnly).toHaveLength(1);
    expect(agent.conclusion).toBe("success");
    expect(agent.notes.join("\n")).toContain("excluded from the conclusion");
  });

  it("leaves a human-authored change alone even under strict", () => {
    expect(keepsLowConfidence(defaultConfig(), "pr", false)).toBe(false);
    expect(keepsLowConfidence(defaultConfig(), "pr", true)).toBe(true);
    expect(keepsLowConfidence(defaultConfig(), "scheduled", true)).toBe(false);
  });
});

describe("timeouts", () => {
  it("abandons a rule that never answers and keeps the rest", async () => {
    const slow = stubRule("SEC-001", {}, () => new Promise<DraftFinding[]>(() => {}));
    const quick = stubRule("SBA-001", { category: "supabase" }, () => [draft({ lineText: "quick" })]);

    const result = await runPass({
      pass: "pr",
      view,
      config: defaultConfig(),
      rules: [slow, quick],
      ruleTimeoutMs: 20,
      ignores: new IgnoreIndex(),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.ran).toEqual(["SBA-001"]);
    expect(result.notes.join("\n")).toContain("SEC-001 did not run: SEC-001 timed out after");
  });
});
