/**
 * TST-004 — the bar that was lowered.
 *
 * Coverage thresholds are numbers in a config file, so lowering one is a one-digit change that
 * nobody reads: `lines: 80` becomes `lines: 60`, the suite goes green, and the next twelve pull
 * requests are allowed to ship untested code. The rule compares the same key on both sides of the
 * change, so raising a threshold — or moving it between files — is not a finding.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { changedFiles, isIgnored } from "@repo-doctor/core";
import { baseName } from "../files.js";
import { removedLines } from "./diff.js";

/** Files that hold a coverage number. Anything else mentioning `lines` is somebody else's config. */
function isCoverageConfig(path: string): boolean {
  const name = baseName(path);
  return (
    /^(jest|vitest|karma|nyc|codecov|sonar)[\w.-]*\.(js|cjs|mjs|ts|json|ya?ml|toml)$/.test(name) ||
    /^\.(nycrc|codecov|coveragerc)(\.\w+)?$/.test(name) ||
    name === "package.json" ||
    name === "pyproject.toml" ||
    name === "pytest.ini" ||
    name === "setup.cfg" ||
    name === ".coveragerc" ||
    /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(path)
  );
}

/** The keys that mean "a coverage number", with the value that follows them. */
const NUMBERS: ReadonlyArray<{ key: string; pattern: RegExp }> = [
  { key: "statements", pattern: /\bstatements\s*[:=]\s*(\d+(?:\.\d+)?)/i },
  { key: "branches", pattern: /\bbranches\s*[:=]\s*(\d+(?:\.\d+)?)/i },
  { key: "functions", pattern: /\bfunctions\s*[:=]\s*(\d+(?:\.\d+)?)/i },
  { key: "lines", pattern: /\blines\s*[:=]\s*(\d+(?:\.\d+)?)/i },
  { key: "target", pattern: /\btarget\s*[:=]\s*(\d+(?:\.\d+)?)/i },
  { key: "threshold", pattern: /\b(?:minimum|threshold)\s*[:=]\s*(\d+(?:\.\d+)?)/i },
  {
    key: "cov-fail-under",
    pattern: /--cov-fail-under[= ]\s*(\d+(?:\.\d+)?)/,
  },
  { key: "fail_under", pattern: /\bfail_under\s*=\s*(\d+(?:\.\d+)?)/ },
];

function numbersByKey(lines: readonly string[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const line of lines) {
    for (const { key, pattern } of NUMBERS) {
      const match = pattern.exec(line);
      if (match?.[1] === undefined) continue;
      const value = Number(match[1]);
      if (Number.isFinite(value) && !found.has(key)) found.set(key, value);
    }
  }
  return found;
}

export const TST_004: Rule = {
  id: "TST-004",
  slug: "tests/coverage-lowered",
  title: "Coverage threshold lowered",
  category: "test-integrity",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "local"],
  scope: "changed-files",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A coverage threshold in a config file or a CI workflow lowered by the change",
    fix: "Restore the threshold and cover the code, or lower it in its own change with a reason.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await changedFiles(ctx.view)) {
      if (isIgnored(file.path, ctx.config.ignore.paths)) continue;
      if (!isCoverageConfig(file.path)) continue;

      const patch = file.patch ?? (await ctx.view.patch(file.path)) ?? null;
      if (patch === null) continue;

      const after = numbersByKey(file.additions.map((line) => line.text));
      const before = numbersByKey(removedLines(patch));

      for (const [key, was] of before) {
        const now = after.get(key);
        if (now === undefined || now >= was) continue;

        findings.push({
          ruleId: "TST-004",
          legacyId: "tests/coverage-lowered",
          category: "test-integrity",
          severity: "high",
          confidence: "high",
          file: file.path,
          line: file.additions[0]?.line ?? 1,
          title: `Coverage threshold lowered: ${key} ${was} → ${now}`,
          why:
            `\`${key}\` goes from ${was} to ${now}. A lowered threshold does not add a test — it moves the ` +
            "line under which the suite is allowed to fail, so the code that used to be uncovered is now " +
            "covered by permission instead of by a test.",
          fixHint: "Restore the threshold. If it has to move, do it in its own change and say why.",
          lineText: file.additions[0]?.text.trim() ?? file.path,
        });
      }
    }

    return findings;
  },
};
