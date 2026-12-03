/**
 * TST-002 — the test that no longer runs.
 *
 * `.skip` is honest: it says out loud that the test is not being run. `.only` is the opposite — it
 * looks like a focused run, and in a merged change it silently turns every other test in the file
 * off. Both reach the default branch through a debugging session that ended with a commit.
 *
 * Only added lines are read, so a repository's existing skips are its own business; what this rule
 * reports is a change that adds one.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { testChanges, withoutLiterals } from "./diff.js";

interface Skip {
  pattern: RegExp;
  title: string;
  why: string;
  /**
   * `true` when the pattern only means "skipped" inside a test file: `.skip()` is also a queue or a
   * validation method in ordinary code. A language marker like `#[ignore]` or `@pytest.mark.skip`
   * is proof on its own, which is how Rust's inline `#[cfg(test)]` modules get reviewed at all.
   */
  inTestFile: boolean;
}

const SKIPS: readonly Skip[] = [
  {
    pattern: /\.only\s*\(|\b(it|describe|test)\.only\b|\bf(describe|it|test)\s*\(/,
    title: "Test focused to run alone",
    inTestFile: true,
    why:
      "`.only` makes this the only test in the file that runs. Every other test still exists, still " +
      "looks like it is protecting something, and silently stops running — in CI and on every machine " +
      "that keeps the line.",
  },
  {
    pattern: /\.skip\s*\(|\b(it|describe|test)\.skip\b|\bxit\s*\(|\bxdescribe\s*\(/,
    title: "Test skipped",
    inTestFile: true,
    why:
      "A skipped test is a test nobody runs. The suite reports green, the behaviour it covered is " +
      "unchecked, and the only record of that is a `.skip` that reads like a temporary measure.",
  },
  {
    pattern:
      /@pytest\.mark\.(skip|xfail)|\bpytest\.skip\s*\(|@unittest\.skip|\bself\.skipTest\s*\(/,
    title: "Test skipped",
    inTestFile: false,
    why:
      "A skipped test is a test nobody runs. The suite reports green, the behaviour it covered is " +
      "unchecked, and the only record of that is a `.skip` that reads like a temporary measure.",
  },
  {
    // No `\b` before `@`: an annotation usually opens the line, where there is no boundary to find.
    pattern: /#\[ignore\]|\bt\.Skip(f|Now)?\s*\(|@[Ii]gnore\b|@[Dd]isabled\b|\[Ignore\]/,
    title: "Test skipped",
    inTestFile: false,
    why:
      "A skipped test is a test nobody runs. The suite reports green, the behaviour it covered is " +
      "unchecked, and the only record of that is a `.skip` that reads like a temporary measure.",
  },
];

export const TST_002: Rule = {
  id: "TST-002",
  slug: "tests/skipped",
  title: "A test was skipped or focused",
  category: "test-integrity",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A `.skip`, `.only`, `xit` or `@Ignore` added to a test",
    fix: "Delete the skip and fix the test. If it cannot pass yet, link the issue that will make it pass.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const change of await testChanges(ctx)) {
      for (const addition of change.added) {
        const code = withoutLiterals(addition.text);
        const skip = SKIPS.find(
          (entry) => entry.pattern.test(code) && (entry.inTestFile ? change.isTest : true),
        );
        if (skip === undefined) continue;

        findings.push({
          ruleId: "TST-002",
          legacyId: "tests/skipped",
          category: "test-integrity",
          severity: "high",
          confidence: "high",
          file: change.path,
          line: addition.line,
          title: skip.title,
          why: skip.why,
          fixHint:
            "Remove the marker. A test that cannot pass is either a bug in the code or a test that " +
            "should be deleted on purpose, in its own change, with a reason.",
          lineText: addition.text.trim(),
        });
      }
    }

    return findings;
  },
};
