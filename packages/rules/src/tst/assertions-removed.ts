/**
 * TST-003 — the assertion that went away.
 *
 * The quietest way to make a failing test pass is not to delete it: it is to delete the line that
 * failed. The test still runs, still reports green, and now asserts nothing — a shape that reads as
 * a refactor in review and as a removed check in fact.
 *
 * Counts assertions per changed test file rather than reading them one by one. A refactor that moves
 * an assertion from one test to another nets to zero and stays quiet; a change that loses one does
 * not.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { countMatches, testChanges } from "./diff.js";

/** Assertion spellings across the ecosystems this tool reviews. */
const ASSERTIONS: readonly RegExp[] = [
  /\bexpect\s*\(/,
  /\bassert\w*\s*[(!.]/,
  // Python's bare form reads as prose, so it only counts at the start of a line: `assert x == 1`.
  /^\s*assert\s+\S/,
  /\bself\.assert\w*\s*\(/,
  /\bshould\b/,
  /\bXCTAssert\w*\s*\(/,
  /\b(assert|require)\.\w+\s*\(/,
  /\bt\.(Fatal|Error|Fail)\w*\s*\(/,
  /\bAssert\.\w+\s*\(/,
  /\bassert(?:_eq|_ne)?!\s*\(/,
  /#\[should_panic/,
];

export const TST_003: Rule = {
  id: "TST-003",
  slug: "tests/assertions-removed",
  title: "Assertions removed from a test",
  category: "test-integrity",
  severity: "medium",
  confidence: "medium",
  passes: ["commit", "pr", "local"],
  scope: "changed-files",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A test file that loses more assertions than it gains",
    fix: "Put the assertion back, or replace it with one that checks what the test is named after.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const change of await testChanges(ctx)) {
      if (!change.isTest) continue;
      if (change.status === "removed" || change.status === "renamed") continue;

      const removed = countMatches(change.removed, ASSERTIONS);
      const added = countMatches(
        change.added.map((line) => line.text),
        ASSERTIONS,
      );
      if (removed <= added || removed === 0) continue;

      findings.push({
        ruleId: "TST-003",
        legacyId: "tests/assertions-removed",
        category: "test-integrity",
        severity: "medium",
        confidence: "medium",
        file: change.path,
        line: change.added[0]?.line ?? 1,
        title: `${removed - added} assertion${removed - added === 1 ? "" : "s"} removed`,
        why:
          `The change removes ${removed} assertion${removed === 1 ? "" : "s"} and adds ${added}. A test ` +
          "that asserts less still passes — that is what makes this easy to miss: the suite stays green " +
          "and stops covering the thing it was written for.",
        fixHint:
          "Keep the assertion and fix what it caught, or replace it with one that checks the behaviour " +
          "the test is named after.",
        lineText: change.added[0]?.text.trim() ?? change.path,
      });
    }

    return findings;
  },
};
