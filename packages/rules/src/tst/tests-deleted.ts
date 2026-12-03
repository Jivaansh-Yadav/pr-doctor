/**
 * TST-001 — a test that is no longer there.
 *
 * A deleted test is the cheapest way to make a red suite green, and it survives review because the
 * diff of a deleted file is collapsed by default in every interface GitHub has. The rule looks at
 * both shapes: the whole file going away, and the quieter one — the same file, minus a `describe`
 * block, plus nothing.
 *
 * Counting declarations is language-aware and deliberately shallow. A rename of a test reads as one
 * removed and one added, which is why the finding needs `removed > added` rather than any removal.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { countMatches, testChanges } from "./diff.js";

/** Every way the ecosystems spell "this is a test". */
const DECLARATIONS: readonly RegExp[] = [
  /^\s*(it|test|describe|suite)(\.\w+)?\s*\(/,
  /^\s*x(it|describe|test)\s*\(/,
  /^\s*def test_/,
  /^\s*class Test/,
  /^func (Test|Benchmark)\w*\s*\(/,
  /^\s*#\[(tokio::)?test\]/,
  /^\s*@(Test|ParameterizedTest|RepeatedTest)\b/,
  /^\s*\[(Fact|Theory|Test|TestMethod)\]/,
];

export const TST_001: Rule = {
  id: "TST-001",
  slug: "tests/deleted",
  title: "A test was removed",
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
    catches: "A test file deleted, or more test declarations removed than added in one file",
    fix: "Restore the test, or replace it with one that covers what the deleted test covered.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const change of await testChanges(ctx)) {
      if (!change.isTest) continue;
      if (change.status === "removed") {
        findings.push({
          ruleId: "TST-001",
          legacyId: "tests/deleted",
          category: "test-integrity",
          severity: "high",
          confidence: "high",
          file: change.path,
          line: 1,
          title: "Test file deleted",
          why:
            "The file held tests and the change deletes it. Whatever those tests were protecting is now " +
            "unprotected, and the suite is green because there is nothing left to fail.",
          fixHint: "Restore the file, or say in the pull request which test replaces it.",
          lineText: change.path,
        });
        continue;
      }

      if (change.status === "renamed") continue;

      const removed = countMatches(change.removed, DECLARATIONS);
      const added = countMatches(
        change.added.map((line) => line.text),
        DECLARATIONS,
      );
      if (removed <= added) continue;

      findings.push({
        ruleId: "TST-001",
        legacyId: "tests/deleted",
        category: "test-integrity",
        severity: "high",
        confidence: "medium",
        file: change.path,
        line: change.added[0]?.line ?? 1,
        title: `${removed - added} test${removed - added === 1 ? "" : "s"} removed`,
        why:
          `The change removes ${removed} test declaration${removed === 1 ? "" : "s"} and adds ${added}. ` +
          "A test that no longer exists cannot fail, so the suite gets greener without the code getting " +
          "better — the usual shape of a change that was written to make CI pass.",
        fixHint:
          "Put the removed tests back, or replace them with tests for the behaviour that replaced them. " +
          "If the behaviour is gone, say so in the pull request.",
        lineText: change.added[0]?.text.trim() ?? change.path,
      });
    }

    return findings;
  },
};
