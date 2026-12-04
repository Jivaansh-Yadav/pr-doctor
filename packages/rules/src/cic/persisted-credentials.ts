/**
 * CIC-009 — the checkout token left on disk.
 *
 * `actions/checkout` writes the token into `.git/config` and leaves it there for the rest of the job
 * unless `persist-credentials: false` is set. Every later step can read it — including the ones that
 * run code from the pull request, such as `npm ci` and its `postinstall` scripts. On a fork the token
 * is read-only, which is still the whole repository; on an internal branch it is not read-only at all.
 *
 * Only the explicit `true` is reported. The default is already true, and a rule that fires on every
 * checkout in every repository is a rule people switch off; a line that says `true` is someone making
 * a choice that deserves a second look.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

export const persistedCredentials: Rule = {
  id: "CIC-009",
  slug: "ci/persisted-credentials",
  title: "Checkout token stays on disk",
  category: "cicd",
  severity: "medium",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches:
      "A checkout that explicitly keeps the token in `.git/config` with `persist-credentials: true`",
    fix: "Set `persist-credentials: false` on the checkout and pass the token only to the step that needs it.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      for (const job of workflow.jobs) {
        for (const step of job.steps) {
          if (!(step.uses?.text ?? "").startsWith("actions/checkout")) continue;
          const entry = step.with.find((candidate) => candidate.key === "persist-credentials");
          if (entry === undefined || entry.value.text.trim() !== "true") continue;
          if (!isAdded(file, entry.line)) continue;

          const original = workflow.lines[entry.line - 1] ?? "";
          const replacement = original.replace(
            /persist-credentials:\s*true/i,
            "persist-credentials: false",
          );
          findings.push({
            ruleId: "CIC-009",
            legacyId: "ci/persisted-credentials",
            category: "cicd",
            severity: "medium",
            confidence: "high",
            file: file.path,
            line: entry.line,
            title: "Checkout token stays on disk",
            why:
              "`persist-credentials: true` leaves the token in `.git/config` for the rest of the job, so " +
              "every later step can read it — including install scripts from the pull request. A job that " +
              "only needs to read the repository does not need the token after checkout.",
            fixHint:
              "Set `persist-credentials: false` and give the token only to the step that pushes.",
            lineText: "persist-credentials: true",
            ...(replacement !== original
              ? {
                  fix: {
                    safety: "review" as const,
                    edits: [{ file: file.path, line: entry.line, replacement }],
                  },
                }
              : {}),
          });
        }
      }
    }

    return findings;
  },
};
