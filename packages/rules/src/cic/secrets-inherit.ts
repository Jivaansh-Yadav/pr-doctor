/**
 * CIC-006 — `secrets: inherit`.
 *
 * It exists so a reusable workflow "just works", and it works by handing over every secret in the
 * repository — the deployment key, the npm token, the Stripe key — to a workflow that may use one of
 * them. When the callee lives in another repository, that repository's maintainers decide what happens
 * to the rest.
 *
 * The rule reports the keyword where it is written. Naming the callee is part of the message, because
 * "inherited by `org/repo/.github/workflows/release.yml@v1`" is what makes the reader look.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

export const secretsInherit: Rule = {
  id: "CIC-006",
  slug: "ci/secrets-inherit",
  title: "Every secret is handed to a called workflow",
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
      "A reusable workflow call that passes `secrets: inherit` instead of naming what it needs",
    fix: "Pass the secrets the called workflow uses explicitly: `secrets: { NPM_TOKEN: ${{ secrets.NPM_TOKEN }} }`.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      for (const job of file.workflow.jobs) {
        const secrets = job.secrets;
        if (secrets === undefined || secrets.text.trim() !== "inherit") continue;
        if (!isAdded(file, secrets.line)) continue;

        const callee = job.uses?.text ?? "the called workflow";
        const thirdParty = !callee.startsWith("./");

        findings.push({
          ruleId: "CIC-006",
          legacyId: "ci/secrets-inherit",
          category: "cicd",
          severity: thirdParty ? "high" : "medium",
          confidence: "high",
          file: file.path,
          line: secrets.line,
          title: "Every secret is handed to a called workflow",
          why:
            `\`secrets: inherit\` passes the entire secret store to \`${callee}\`, including secrets it never ` +
            "reads." +
            (thirdParty
              ? " That workflow lives outside this repository, so whoever maintains it decides what the rest of the secrets are used for."
              : " A reusable workflow that only publishes a package does not need the database credentials as well."),
          fixHint:
            "List the secrets the called workflow reads and pass those: `secrets: { NPM_TOKEN: ${{ secrets.NPM_TOKEN }} }`.",
          lineText: "secrets: inherit",
          fingerprintExtra: job.id,
        });
      }
    }

    return findings;
  },
};
