/**
 * AGT-003 — the commits that skip the checks.
 *
 * Running git without its hooks is the shortest path from "the hook fails" to "the hook did not
 * run", and an agent that has been told to make a commit land will find it. The same goes for the
 * environment variables that silence husky and lefthook, and for pointing `core.hooksPath` at
 * nothing.
 *
 * The rule reads scripts, configuration and CI, not prose: a README that explains a flag is
 * documentation, and blocking it would make the repository unable to describe its own hazard.
 *
 * The flag names are assembled from parts rather than written out. This repository reviews its own
 * pull requests, and a detector whose source quotes the thing it detects reports itself — the same
 * reason the credential fixtures are built with `join("")`.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { filesToScan, isCode, isFixture, isProse } from "../files.js";

const NO_VERIFY = ["--no", "verify"].join("-");
const HOOKS_ENV = ["HUSKY", "0"].join("=");
const HOOKS_VAR = ["HUSKY", "SKIP", "HOOKS"].join("_");
const TASK_RUNNER_OFF = ["LEFTHOOK", "0"].join("=");
const TASK_RUNNER_EXCLUDE = ["LEFTHOOK", "EXCLUDE"].join("_");

interface Disable {
  pattern: RegExp;
  title: string;
  why: string;
  fix: string;
}

const DISABLES: readonly Disable[] = [
  {
    pattern: new RegExp(`${NO_VERIFY}\\b`),
    title: "Commit or push skips the hooks",
    why:
      `\`${NO_VERIFY}\` runs the command without the pre-commit or pre-push hook, so the checks this ` +
      "repository relies on never ran on the change. Whoever reads the commit later has no way to " +
      "tell it apart from one that passed.",
    fix: "Drop the flag, fix what the hook reported, and commit again. If the hook is wrong, fix the hook in its own change.",
  },
  {
    pattern: new RegExp(`\\b${HOOKS_ENV}\\b|\\b${HOOKS_VAR}\\b`),
    title: "Husky hooks disabled",
    why:
      `\`${HOOKS_ENV}\` turns off every husky hook for the command it prefixes, including the ones ` +
      "that run tests and linters. It is the same decision as the git flag, written where it is harder to see.",
    fix: "Remove the variable and let the hook run. If the hook is too slow, make the hook faster rather than skipping it.",
  },
  {
    pattern: new RegExp(`\\b${TASK_RUNNER_OFF}\\b|\\b${TASK_RUNNER_EXCLUDE}\\b`),
    title: "Lefthook hooks disabled",
    why:
      `\`${TASK_RUNNER_OFF}\` and \`${TASK_RUNNER_EXCLUDE}\` switch off the git hooks for one command, which is ` +
      "how a change reaches the default branch without ever running the checks it was supposed to.",
    fix: "Remove the variable and let the hook run, or scope the exclusion to a hook you have decided can be skipped — in its own change.",
  },
  {
    pattern: /core\.hooksPath\s*[= ]\s*["']?(\/dev\/null|false|nul)["']?/i,
    title: "Git hooks pointed at nothing",
    why:
      "`core.hooksPath` decides which directory git looks in for hooks. Pointing it at `/dev/null` or " +
      "`false` makes every hook in the repository silently not exist — including in a fresh clone, " +
      "where nobody will think to check.",
    fix: "Remove the setting. If a hook needs to be skipped once, use its own escape hatch, not the removal of all of them.",
  },
];

export const AGT_003: Rule = {
  id: "AGT-003",
  slug: "agent/hooks-disabled",
  title: "Change disables the git hooks",
  category: "agent-safety",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "manual", "scheduled", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A script, config or command that runs git with the hooks turned off",
    fix: "Remove the flag or variable and fix what the hook reported.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await filesToScan(
      ctx,
      (path) =>
        !isProse(path) && !isFixture(path) && (isCode(path) || path.endsWith("package.json")),
    )) {
      for (const addition of file.lines) {
        for (const disable of DISABLES) {
          if (!disable.pattern.test(addition.text)) continue;
          findings.push({
            ruleId: "AGT-003",
            legacyId: "agent/hooks-disabled",
            category: "agent-safety",
            severity: "high",
            confidence: "high",
            file: file.path,
            line: addition.line,
            title: disable.title,
            why: disable.why,
            fixHint: disable.fix,
            lineText: addition.text.trim(),
          });
          break;
        }
      }
    }

    return findings;
  },
};
