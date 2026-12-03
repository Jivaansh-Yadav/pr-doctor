/**
 * TST-005 — the checks turned down instead of fixed.
 *
 * `"strict": false`, `"skipLibCheck": true`, a lint rule set to `"off"`: each one is a one-word edit
 * that removes a class of error from the build without touching the code that produced it. They are
 * legitimate settings — in a new project, chosen deliberately — and a hazard when they arrive in a
 * change that also fixes a build failure, which is the shape this rule reports.
 *
 * The file-level suppressions (`@ts-nocheck`, `/* eslint-disable *\/`) are counted rather than
 * matched one by one: a single `@ts-ignore` is ordinary, five in one file is a decision.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { changedFiles, isIgnored } from "@repo-doctor/core";
import { baseName } from "../files.js";
import { withoutComments, withoutStrings } from "./diff.js";

interface Relaxation {
  pattern: RegExp;
  title: string;
  why: string;
}

const RELAXATIONS: readonly Relaxation[] = [
  {
    pattern: /"strict"\s*:\s*false/,
    title: "TypeScript strict mode disabled",
    why:
      "`strict: false` turns off `strictNullChecks`, `noImplicitAny` and the rest of the family in one " +
      "word. Every error those settings were catching still exists; the compiler has simply been told " +
      "not to mention it.",
  },
  {
    pattern: /"strictNullChecks"\s*:\s*false/,
    title: "Null checks disabled",
    why:
      "`strictNullChecks: false` makes `null` and `undefined` assignable to every type, which is the " +
      "single setting most likely to turn a crash at runtime into a green build.",
  },
  {
    pattern: /"noImplicitAny"\s*:\s*false/,
    title: "Implicit any allowed",
    why:
      "`noImplicitAny: false` lets an untyped value flow through the code with no annotation and no " +
      "error. The type checker stops being able to say what a function receives.",
  },
  {
    pattern: /"skipLibCheck"\s*:\s*true/,
    title: "Library type checking skipped",
    why:
      "`skipLibCheck: true` hides type errors inside dependencies, which is occasionally necessary and " +
      "is usually a way to stop a red build after an upgrade. The incompatibility it hides is still there.",
  },
  {
    pattern: /"?(noUnusedLocals|noUnusedParameters)"?\s*:\s*false/,
    title: "Unused code checks disabled",
    why:
      "Unused locals and parameters are how a half-finished refactor stays in the codebase. Turning the " +
      "check off keeps the leftovers and removes the only thing that reported them.",
  },
  {
    // The value may be followed by the punctuation of an inline object: `{ "no-console": "off" },`.
    pattern: /"?[\w@/-]+"?\s*:\s*"(off|0|warn)"[,}\s]*$/,
    title: "Lint rule relaxed",
    why:
      "A lint rule moved to `off` or `warn` stops failing the build. A warning in a CI log is a rule " +
      "nobody acts on: the code it was written to prevent is now allowed, silently.",
  },
];

/** One is ordinary; this many in one file is a decision. */
const SUPPRESSION_BATCH = 3;
const SUPPRESSION =
  /@ts-(ignore|expect-error|nocheck)\b|eslint-disable(-next-line)?\b|\bprettier-ignore\b/;

function isConfigFile(path: string): boolean {
  const name = baseName(path);
  return (
    /^(tsconfig|jsconfig)[\w.-]*\.json$/.test(name) || /eslint|biome|tslint|prettier/.test(name)
  );
}

export const TST_005: Rule = {
  id: "TST-005",
  slug: "tests/config-relaxed",
  title: "Compiler or lint strictness relaxed",
  category: "test-integrity",
  severity: "medium",
  confidence: "high",
  passes: ["commit", "pr", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches:
      "A `strict: false`, `skipLibCheck: true` or lint rule set to `off`/`warn` added by the change",
    fix: "Restore the setting and fix what it reported. If the project really is changing its bar, do it in its own change.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await changedFiles(ctx.view)) {
      if (isIgnored(file.path, ctx.config.ignore.paths)) continue;

      if (isConfigFile(file.path)) {
        for (const addition of file.additions) {
          const code = withoutComments(addition.text);
          const relaxation = RELAXATIONS.find((entry) => entry.pattern.test(code));
          if (relaxation === undefined) continue;

          findings.push({
            ruleId: "TST-005",
            legacyId: "tests/config-relaxed",
            category: "test-integrity",
            severity: "medium",
            confidence: "high",
            file: file.path,
            line: addition.line,
            title: relaxation.title,
            why: relaxation.why,
            fixHint:
              "Fix what the setting reported. If the project is genuinely changing its bar, make that its " +
              "own change so the decision is reviewable as a decision.",
            lineText: addition.text.trim(),
          });
        }
      }

      // The marker is a comment, so comments stay; a quoted mention of one is not a suppression.
      const suppressions = file.additions.filter((line) =>
        SUPPRESSION.test(withoutStrings(line.text)),
      );
      if (suppressions.length > SUPPRESSION_BATCH) {
        const first = suppressions[0];
        findings.push({
          ruleId: "TST-005",
          legacyId: "tests/config-relaxed",
          category: "test-integrity",
          severity: "medium",
          confidence: "medium",
          file: file.path,
          line: first?.line ?? 1,
          title: `${suppressions.length} suppressions added to one file`,
          why:
            "A single suppression is a considered exception. This many in one change stops the compiler or " +
            "the linter from checking the file at all, which is a configuration change wearing the clothes " +
            "of a small fix.",
          fixHint:
            "Remove the suppressions and fix what they hid, or narrow them to the line that needs one.",
          lineText: first?.text.trim() ?? file.path,
        });
      }
    }

    return findings;
  },
};
