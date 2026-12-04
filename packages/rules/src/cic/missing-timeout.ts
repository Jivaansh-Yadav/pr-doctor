/**
 * CIC-008 — a job with no timeout.
 *
 * GitHub's default is 360 minutes. A hung `npm ci`, a test waiting on a socket that never closes, or a
 * dev server someone forgot about each turn into six hours of runner time before anything calls it —
 * and on a pull request, six hours of "pending" that nobody can explain.
 *
 * Reported on the job's key, so the reader lands on the job rather than on a line of YAML that happens
 * to be near it. The fix inserts the line the job is missing.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { indentationOf, isAdded, workflowsToScan } from "./workflow-files.js";

export const missingTimeout: Rule = {
  id: "CIC-008",
  slug: "ci/missing-timeout",
  title: "Job has no timeout",
  category: "cicd",
  severity: "low",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches: "A job without `timeout-minutes`, which inherits the six-hour default",
    fix: "Add `timeout-minutes` to the job, a few minutes above what it takes when it is healthy.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      for (const job of workflow.jobs) {
        if (job.timeout !== undefined) continue;
        if (!isAdded(file, job.line)) continue;

        const indent = `${indentationOf(workflow, job.line)}  `;
        findings.push({
          ruleId: "CIC-008",
          legacyId: "ci/missing-timeout",
          category: "cicd",
          severity: "low",
          confidence: "high",
          file: file.path,
          line: job.line,
          title: "Job has no timeout",
          why:
            "Without `timeout-minutes` the job runs for up to six hours. A hung install, an unclosed " +
            "socket or a forgotten server keeps the job — and the check on the pull request — pending long " +
            "after the mistake is obvious, and the runner minutes are spent either way.",
          fixHint: `Add \`timeout-minutes: 15\` to job \`${job.id}\`, a little above its healthy run time.`,
          lineText: `job:${job.id}`,
          fix: {
            safety: "review",
            edits: [
              {
                file: file.path,
                line: job.line,
                replacement: `${workflow.lines[job.line - 1] ?? ""}\n${indent}timeout-minutes: 15`,
              },
            ],
          },
        });
      }
    }

    return findings;
  },
};
