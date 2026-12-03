/**
 * The five verification steps, as rules.
 *
 * They share a pipeline (`verify.ts`) and differ only in which step they report on. Writing them out
 * rather than generating five near-identical files keeps `docs/Rules.md` readable and lets a project
 * switch off the step that is slow in its repository without losing the rest.
 *
 * A finding here means one thing: the repository's own command failed. The `why` says what that
 * costs, the `fixHint` repeats the first error line so the reader knows where to start, and the
 * command itself is named in the title — a review comment that says "lint failed" without saying
 * `pnpm lint` is a comment somebody has to go and interpret.
 */

import type { DraftFinding, Rule, RuleContext, Severity } from "@repo-doctor/core";
import { firstError, verifyReport, type VerifyStep } from "./verify.js";

interface Step {
  id: string;
  step: VerifyStep;
  slug: string;
  title: string;
  severity: Severity;
  catches: string;
  why: string;
  fix: string;
}

const STEPS: readonly Step[] = [
  {
    id: "VER-001",
    step: "install",
    slug: "verify/install-failed",
    title: "Dependencies do not install",
    severity: "critical",
    catches: "The lockfile and the manifest disagree, or a dependency cannot be fetched",
    why:
      "The install step runs with the lockfile as the source of truth, so a failure here means the " +
      "change edited `package.json` without the lockfile, or added a version that cannot be resolved. " +
      "Nothing after it can be trusted: lint, types and tests would all report the installer's error.",
    fix: "Run the install locally, commit the lockfile change, and fix or remove the dependency that cannot be fetched.",
  },
  {
    id: "VER-002",
    step: "lint",
    slug: "verify/lint-failed",
    title: "Lint fails",
    severity: "high",
    catches: "The repository's own lint command exits non-zero",
    why:
      "A lint failure is a rule the project already agreed on, reported by the project's own command. " +
      "It is not a style opinion from the reviewer — it is the build the change was supposed to pass.",
    fix: "Run the lint command locally, fix what it reports, and commit the fix.",
  },
  {
    id: "VER-003",
    step: "typecheck",
    slug: "verify/typecheck-failed",
    title: "Type check fails",
    severity: "high",
    catches: "The repository's own typecheck command exits non-zero",
    why:
      "A type error is a statement about the code that the project's compiler can prove. It reached " +
      "the pull request because the change was not type-checked before it was pushed.",
    fix: "Run the typecheck command, fix the reported type, and commit the fix.",
  },
  {
    id: "VER-004",
    step: "build",
    slug: "verify/build-failed",
    title: "Build fails",
    severity: "critical",
    catches: "The repository's own build command exits non-zero",
    why:
      "The build is the closest thing to the artefact the users receive. If it fails, the change does " +
      "not ship — and the failure is cheaper to read here than in deployment.",
    fix: "Run the build locally, fix the first error, and commit the fix.",
  },
  {
    id: "VER-005",
    step: "test",
    slug: "verify/test-failed",
    title: "Tests fail",
    severity: "critical",
    catches: "The repository's own test command exits non-zero",
    why:
      "A failing test is a behaviour the project said it wanted and no longer has. The change either " +
      "broke it or the test was wrong; either way the pull request cannot be judged green.",
    fix: "Run the test command, fix the failure it reports, and commit the fix.",
  },
];

function ruleFor(step: Step): Rule {
  return {
    id: step.id,
    slug: step.slug,
    title: step.title,
    category: "verify",
    severity: step.severity,
    confidence: "high",
    passes: ["pr", "manual", "scheduled", "local"],
    scope: "changed-files",
    cost: "slow",
    needs: ["exec"],
    tier: 1,
    agentSensitive: true,
    docs: { catches: step.catches, fix: step.fix },
    async detect(ctx: RuleContext) {
      const report = await verifyReport(ctx);

      if (report.skipped !== null) {
        ctx.note(`${step.id} skipped: ${report.skipped}.`);
        return [];
      }
      if (report.failed === null || report.failed.step !== step.step) return [];

      const { command, result } = report.failed;
      const detail = firstError(result);
      const timedOut = result.code === 124;
      const findings: DraftFinding[] = [
        {
          ruleId: step.id,
          legacyId: step.slug,
          category: "verify",
          severity: step.severity,
          confidence: "high",
          file: "package.json",
          line: 1,
          title: timedOut
            ? `${command}: timed out after the configured limit`
            : `${command} failed`,
          why: `${step.why}${detail === "" ? "" : ` The first error it printed was: ${detail}`}`,
          fixHint: `${step.fix} The command that failed was \`${command}\`.`,
          lineText: detail === "" ? command : detail,
        },
      ];

      // The steps before this one ran and passed: saying so is what makes a red check trustworthy.
      const passed = report.steps
        .filter((entry) => entry.step !== step.step)
        .map((entry) => entry.command);
      if (passed.length > 0)
        ctx.note(`${step.id}: passed before the failure — ${passed.join(", ")}.`);

      return findings;
    },
  };
}

export const VER_RULES: readonly Rule[] = STEPS.map(ruleFor);

export const [VER_001, VER_002, VER_003, VER_004, VER_005] = VER_RULES as [
  Rule,
  Rule,
  Rule,
  Rule,
  Rule,
];
