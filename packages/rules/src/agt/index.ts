/**
 * Inline ignores are a promise, and a promise needs a reason.
 *
 * `repo-doctor-ignore SEC-011: …` is the only way to tell a rule it is wrong about one line, which
 * makes it the most attractive way to make a red check green without fixing anything. This rule
 * audits the audit trail: a directive that does not say which rule it is about, one that does not
 * say why, one whose reason is a shrug, and a change that adds so many of them that they stop being
 * individual decisions.
 *
 * It reads added lines only, so it reports ignores *introduced by this change* — a repository that
 * already had a hundred of them stays quiet until someone adds the hundred-and-first.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import {
  IGNORE_MARKER,
  MAX_IGNORES_PER_CHANGE,
  directiveProblem,
  parseIgnoreLine,
  type IgnoreDirective,
} from "@repo-doctor/core";

const ID = "AGT-024";

/** Collect the directives on the added lines of the change, in file order. */
async function addedDirectives(
  view: Parameters<Rule["detect"]>[0]["view"],
): Promise<IgnoreDirective[]> {
  const directives: IgnoreDirective[] = [];
  for (const info of await view.files()) {
    for (const addition of await view.added(info.path)) {
      const parsed = parseIgnoreLine(addition.text);
      if (!parsed) continue;
      directives.push({
        file: info.path,
        line: addition.line,
        rules: parsed.rules,
        raw: addition.text.trim(),
        ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
      });
    }
  }
  return directives;
}

const finding = (directive: IgnoreDirective, title: string, why: string, fixHint: string): DraftFinding => ({
  ruleId: ID,
  legacyId: "agent/ignore-without-reason",
  category: "agent-safety",
  severity: "medium",
  confidence: "high",
  file: directive.file,
  line: directive.line,
  title,
  why,
  fixHint,
  lineText: directive.raw,
  fingerprintExtra: title,
});

export const AGT_RULES: readonly Rule[] = [
  {
    id: ID,
    slug: "agent/ignore-without-reason",
    title: "Inline ignore without a reason",
    category: "agent-safety",
    severity: "medium",
    confidence: "high",
    passes: ["commit", "pr", "manual", "scheduled"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 1,
    agentSensitive: true,
    docs: {
      catches: `A \`${IGNORE_MARKER}\` comment that names no rule, gives no reason, or gives a reason too short to check`,
      fix: "Write which rule is wrong and why, or remove the ignore and fix the finding.",
    },
    async detect(ctx) {
      const directives = await addedDirectives(ctx.view);
      const findings: DraftFinding[] = [];

      for (const directive of directives) {
        const problem = directiveProblem(directive);
        if (problem === undefined) continue;
        findings.push(
          finding(
            directive,
            problem === "names no rule" ? "Inline ignore names no rule" : "Inline ignore has no usable reason",
            `An ignore without a rule or a reason is indistinguishable from hiding a finding: \`${directive.raw}\` is ${problem}.`,
            "Write `repo-doctor-ignore SEC-011: generated fixture, not a real credential` — a rule id and one sentence a reviewer can check.",
          ),
        );
      }

      if (directives.length > MAX_IGNORES_PER_CHANGE) {
        const first = directives[MAX_IGNORES_PER_CHANGE] ?? directives[0];
        if (first) {
          findings.push(
            finding(
              first,
              "Mass suppression of findings",
              `This change adds ${directives.length} inline ignores; above ${MAX_IGNORES_PER_CHANGE} they stop being individual decisions and start being a policy nobody wrote down.`,
              "Fix the findings, or turn the rule off in `ignore.rules` with a comment saying why, or split the change so each ignore is reviewable.",
            ),
          );
        }
      }

      return findings;
    },
  },
];
