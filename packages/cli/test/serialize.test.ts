import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig, type Config } from "@repo-doctor/core";
import { configToYaml } from "../src/init/serialize.js";

function roundTrip(config: Config): Config {
  const parsed = parseConfig(configToYaml(config));
  expect(parsed.warnings).toEqual([]);
  return parsed.config;
}

describe("configToYaml", () => {
  it("round-trips the default config unchanged", () => {
    expect(roundTrip(defaultConfig())).toEqual(defaultConfig());
  });

  it("round-trips a config with every optional section filled in", () => {
    const config: Config = {
      ...defaultConfig(),
      preset: "strict",
      passes: {
        commit: {
          categories: ["secrets", "test-integrity"],
          failOn: "high",
          minConfidence: "medium",
          perCommitChecks: true,
          criticalCommitComment: false,
          criticalIssue: true,
        },
        pr: { categories: "all", failOn: "high", minConfidence: "low" },
        scheduled: { categories: ["dependencies"], failOn: "never", minConfidence: "low", cron: "0 3 * * 1", history: true, openIssue: false, badge: false },
      },
      rules: { "SEC-001": { severity: "high" }, "DEP-*": "off", "TST-001": {} },
      verify: { commands: { test: "pnpm test", "type check": "tsc --noEmit" }, timeoutSec: 120 },
      agents: { detect: { branchPrefixes: ["ai/"], trailers: ["Co-authored-by: Copilot"], bots: ["dependabot[bot]"] }, profile: "default" },
      ignore: { paths: ["examples/**", "*.min.js"], rules: ["SEC-003"] },
      baseline: "custom/baseline.json",
    };
    expect(roundTrip(config)).toEqual(config);
  });

  it("quotes a value that YAML would otherwise read as a number or a keyword", () => {
    const config: Config = { ...defaultConfig(), passes: { ...defaultConfig().passes, scheduled: { ...defaultConfig().passes.scheduled, cron: "0 3 * * 1" } } };
    const yaml = configToYaml(config);
    expect(yaml).toContain('cron: "0 3 * * 1"');
  });

  it("omits an empty rules map rather than writing an empty block", () => {
    const yaml = configToYaml({ ...defaultConfig(), rules: {} });
    // `ignore.rules` is still written; it is the top-level rule override map that is left out.
    expect(yaml).not.toMatch(/^rules:/m);
    expect(roundTrip({ ...defaultConfig(), rules: {} }).rules).toEqual({});
  });

  it("keeps a rule set to off as a string, not as an empty object", () => {
    const config: Config = { ...defaultConfig(), rules: { "DEP-*": "off" } };
    expect(roundTrip(config).rules).toEqual({ "DEP-*": "off" });
  });
});
