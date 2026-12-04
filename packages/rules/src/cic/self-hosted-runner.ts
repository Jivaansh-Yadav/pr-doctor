/**
 * CIC-007 — a self-hosted runner, which is only safe behind a private repository.
 *
 * On a public repository a self-hosted runner is reachable by any pull request that runs a workflow:
 * the job executes on a machine outside GitHub's ephemeral pool, with whatever else that machine
 * holds. On a private repository behind a firewall it is ordinary infrastructure.
 *
 * The rule therefore does not guess: when the host can answer "is this repository private", a private
 * repository is skipped and a public one is reported with high confidence. When it cannot answer, the
 * finding is low-confidence, which the pull request pass drops and the full scan keeps as a low.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

export const selfHostedRunner: Rule = {
  id: "CIC-007",
  slug: "ci/self-hosted-runner",
  title: "Self-hosted runner in a workflow",
  category: "cicd",
  severity: "low",
  confidence: "low",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches:
      "A job that runs on a `self-hosted` runner, which fork pull requests can reach on a public repository",
    fix: "Use a GitHub-hosted runner for anything reachable from a fork; keep self-hosted labels for jobs a maintainer starts.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];
    const repository = await ctx.clients.github?.repository();
    if (repository !== null && repository !== undefined && repository.private) return findings;
    const knownPublic = repository !== null && repository !== undefined;

    for (const file of await workflowsToScan(ctx)) {
      for (const job of file.workflow.jobs) {
        const runsOn = job.runsOn;
        if (runsOn === undefined || !/\bself-hosted\b/.test(runsOn.text)) continue;
        if (!isAdded(file, runsOn.line)) continue;

        findings.push({
          ruleId: "CIC-007",
          legacyId: "ci/self-hosted-runner",
          category: "cicd",
          severity: "low",
          confidence: knownPublic ? "high" : "low",
          file: file.path,
          line: runsOn.line,
          title: "Job runs on a self-hosted runner",
          why:
            "A self-hosted runner is a machine someone maintains, not an ephemeral GitHub one. On a public " +
            "repository a pull request can start this job, and the code then runs on that machine — next to " +
            "its filesystem, its Docker socket and any other job's leftovers. On a private repository this " +
            "is normal infrastructure and can be ignored.",
          fixHint:
            "Use `ubuntu-latest` for jobs a fork can start. If the job needs the machine, restrict its " +
            "trigger to `workflow_dispatch` or a protected environment.",
          lineText: runsOn.text,
        });
      }
    }

    return findings;
  },
};
