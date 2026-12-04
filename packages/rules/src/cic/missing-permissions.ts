/**
 * CIC-002 — the workflow inherits whatever the repository default grants.
 *
 * A workflow with no `permissions:` block gets the repository's default token permissions, and that
 * default is a repository setting, not something a reviewer can see in the diff. `contents: write` by
 * inheritance is how a job that only runs `npm ci` can push to the default branch if the pull request
 * code asks it to.
 *
 * The anchor is a line, because a finding needs one: the `jobs:` key for a workflow the change
 * created, or the key of each job that is itself new and still has no permissions of its own.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

const MISSING =
  "No `permissions:` block is declared, so this job runs with the repository's default token permissions, which may include write access to the repository.";

export const missingPermissions: Rule = {
  id: "CIC-002",
  slug: "ci/missing-permissions",
  title: "Workflow permissions are inherited",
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
      "A workflow or job that never declares `permissions:` and therefore inherits the repository default",
    fix: "Add `permissions: { contents: read }` at the top of the workflow, and widen a single job only when it must write.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      if (workflow.permissions !== undefined) continue;
      // A job that declares its own permissions does not inherit anything worth reporting.
      const exposed = workflow.jobs.filter((job) => job.permissions === undefined);
      if (exposed.length === 0) continue;

      const workflowLine = workflow.jobsLine;
      if (workflowLine !== undefined && isAdded(file, workflowLine)) {
        const anchorText = workflow.lines[workflowLine - 1] ?? "";
        findings.push({
          ruleId: "CIC-002",
          legacyId: "ci/missing-permissions",
          category: "cicd",
          severity: "medium",
          confidence: "high",
          file: file.path,
          line: workflowLine,
          title: "Workflow has no `permissions:` block",
          why: MISSING,
          fixHint:
            "Add `permissions:` with `contents: read` at the top level, then grant one job the scopes it actually needs.",
          lineText: "permissions",
          // Inserting above `jobs:` is only valid when the anchor is the top-level key itself.
          ...(isTopLevelJobs(anchorText)
            ? {
                fix: {
                  safety: "review" as const,
                  edits: [
                    {
                      file: file.path,
                      line: workflowLine,
                      replacement: `permissions:\n  contents: read\n${anchorText}`,
                    },
                  ],
                },
              }
            : {}),
        });
      }

      for (const job of exposed) {
        if (!isAdded(file, job.line)) continue;
        if (workflowLine !== undefined && isAdded(file, workflowLine)) continue; // one finding for the file
        findings.push({
          ruleId: "CIC-002",
          legacyId: "ci/missing-permissions",
          category: "cicd",
          severity: "medium",
          confidence: "high",
          file: file.path,
          line: job.line,
          title: "Job has no `permissions:` of its own",
          why: MISSING,
          fixHint: `Give job \`${job.id}\` a \`permissions:\` block, starting from \`contents: read\`.`,
          lineText: `job:${job.id}`,
        });
      }
    }

    return findings;
  },
};

/** The fix is only attached when the anchor is the top-level `jobs:` key. */
function isTopLevelJobs(line: string): boolean {
  return /^jobs:\s*$/.test(line);
}
