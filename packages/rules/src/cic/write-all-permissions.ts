/**
 * CIC-003 — a workflow that asks for everything.
 *
 * `permissions: write-all` is the shortest way to make a failing deployment job pass: it removes the
 * symptom (a 403) and keeps the cause (a job that believes it needs the whole repository). The token
 * is then a credential any step — including a package's install script — can read from the
 * environment.
 *
 * Only the blanket form is reported. A single `contents: write` on the release job is a decision
 * someone made on purpose; `write-all` is a decision nobody audits.
 */

import type { DraftFinding, Rule, WorkflowPermissions } from "@repo-doctor/core";
import { workflowsToScan } from "./workflow-files.js";

function fixFor(line: string): string | null {
  const match = /^(\s*)permissions:\s*write-all\s*$/.exec(line);
  if (match === null) return null;
  const indent = match[1] ?? "";
  return `${indent}permissions:\n${indent}  contents: read`;
}

export const writeAllPermissions: Rule = {
  id: "CIC-003",
  slug: "ci/write-all-permissions",
  title: "Token has every write permission",
  category: "cicd",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches: "`permissions: write-all` on a workflow or on one job",
    fix: "Replace `write-all` with the scopes the job actually uses, starting from `contents: read`.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      const blocks: Array<{ permissions: WorkflowPermissions; where: string }> = [];
      if (workflow.permissions !== undefined) {
        blocks.push({ permissions: workflow.permissions, where: "workflow" });
      }
      for (const job of workflow.jobs) {
        if (job.permissions !== undefined) {
          blocks.push({ permissions: job.permissions, where: `job \`${job.id}\`` });
        }
      }

      for (const block of blocks) {
        if (block.permissions.all?.text !== "write-all") continue;
        const line = block.permissions.all.line;
        if (!file.added.has(line)) continue;

        const original = workflow.lines[line - 1] ?? "";
        const replacement = fixFor(original);
        findings.push({
          ruleId: "CIC-003",
          legacyId: "ci/write-all-permissions",
          category: "cicd",
          severity: "high",
          confidence: "high",
          file: file.path,
          line,
          title: "Token has every write permission",
          why:
            `The ${block.where} grants \`write-all\`: the token can push commits, delete releases, rewrite ` +
            "issues and publish packages. Every step in the job can read it from the environment, " +
            "including any install script the job runs.",
          fixHint:
            "List the scopes the job uses and grant them one by one; `contents: read` is the right default for a job that only builds.",
          lineText: "permissions: write-all",
          ...(replacement !== null
            ? {
                fix: {
                  safety: "review" as const,
                  edits: [{ file: file.path, line, replacement }],
                },
              }
            : {}),
        });
      }
    }

    return findings;
  },
};
