/**
 * CIC-012 — the runner is chosen by input.
 *
 * `runs-on: ${{ github.event.pull_request.title }}` is rare; `runs-on: ${{ github.event.inputs.runner }}`
 * is not, and it is only safe while the workflow can be started by maintainers. When the same job is
 * reachable from a pull request or a dispatch payload, the label becomes a choice the contributor
 * makes: pick a label that matches a self-hosted runner and the job lands on that machine.
 *
 * `github.event.inputs.*` is deliberately not reported — `workflow_dispatch` is maintainer-only, and a
 * runner picker is a legitimate use of it. The rule fires on contexts a stranger can write.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

const UNTRUSTED_RUNNER =
  /github\.(event\.(pull_request|issue|comment|review|review_comment|discussion|client_payload)[A-Za-z0-9_.]*|head_ref)/;

export const runnerFromInput: Rule = {
  id: "CIC-012",
  slug: "ci/runner-from-input",
  title: "Runner label comes from untrusted input",
  category: "cicd",
  severity: "high",
  confidence: "medium",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches: "A `runs-on:` expression that reads a value a contributor can write",
    fix: "Choose the runner from a fixed list (`ubuntu-latest`, or a matrix defined in the workflow) rather than from event data.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      for (const job of file.workflow.jobs) {
        const runsOn = job.runsOn;
        if (runsOn === undefined || !UNTRUSTED_RUNNER.test(runsOn.text)) continue;
        if (!isAdded(file, runsOn.line)) continue;

        findings.push({
          ruleId: "CIC-012",
          legacyId: "ci/runner-from-input",
          category: "cicd",
          severity: "high",
          confidence: "medium",
          file: file.path,
          line: runsOn.line,
          title: "Runner label comes from untrusted input",
          why:
            "`runs-on` decides which machine executes the job. Reading the label from event data lets the " +
            "person who wrote that data choose where the job lands — including a self-hosted label whose " +
            "machine they can reach. The jobs list only looks like a label.",
          fixHint:
            "Pick the runner from a fixed list or a `matrix` defined in this file; never from `github.event`.",
          lineText: runsOn.text,
        });
      }
    }

    return findings;
  },
};
