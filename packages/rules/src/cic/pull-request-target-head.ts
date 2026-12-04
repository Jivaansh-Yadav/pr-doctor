/**
 * CIC-004 — `pull_request_target` that checks out the pull request.
 *
 * `pull_request_target` runs in the base repository's context: the write token and every secret are
 * available, and the workflow file itself comes from the default branch. That makes it the right
 * trigger for labelling and commenting on a fork's pull request — and a critical bug the moment the
 * job checks out the head, because the pull request's own code (a `postinstall` script is enough) then
 * runs with the base repository's credentials. It is the shape of most GitHub Actions supply-chain
 * incidents.
 *
 * `workflow_run` has the same asymmetry: it runs with secrets after another workflow completes, and
 * checking out that run's head pulls in whatever the fork pushed.
 */

import type { DraftFinding, Rule, Workflow } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

const PRIVILEGED_TRIGGERS = new Set(["pull_request_target", "workflow_run"]);
/**
 * `merge_commit_sha` and `refs/pull/<n>/merge` are the same code as `head.sha` once it is checked out:
 * GitHub's test merge of the pull request includes the contributor's commits.
 */
const HEAD_REF =
  /github\.(event\.pull_request\.(head\.(sha|ref|label)|merge_commit_sha)|event\.workflow_run\.head_(sha|branch)|head_ref)|refs\/pull\//;
const GIT_CHECKOUT = /(git\s+(checkout|switch)|gh\s+pr\s+checkout)\b/;

function triggeredByPrivilegedEvent(workflow: Workflow): boolean {
  return workflow.triggers.some((trigger) => PRIVILEGED_TRIGGERS.has(trigger.name));
}

export const pullRequestTargetHead: Rule = {
  id: "CIC-004",
  slug: "ci/pull-request-target-head",
  title: "Fork code runs with the base repository's token",
  category: "cicd",
  severity: "critical",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches:
      "A `pull_request_target` or `workflow_run` workflow that checks out or switches to the head of the pull request",
    fix: "Keep `pull_request_target` for metadata-only work; build the pull request in a separate `pull_request` workflow and pass artifacts to the privileged one.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      if (!triggeredByPrivilegedEvent(workflow)) continue;

      for (const job of workflow.jobs) {
        for (const step of job.steps) {
          const uses = step.uses?.text ?? "";
          if (uses.startsWith("actions/checkout")) {
            const ref = step.with.find((entry) => entry.key === "ref");
            if (ref === undefined || !HEAD_REF.test(ref.value.text)) continue;
            if (!isAdded(file, ref.line)) continue;

            findings.push({
              ruleId: "CIC-004",
              legacyId: "ci/pull-request-target-head",
              category: "cicd",
              severity: "critical",
              confidence: "high",
              file: file.path,
              line: ref.line,
              title: "Fork code runs with the base repository's token",
              why:
                "`pull_request_target` runs with the base repository's secrets and a read/write token, and " +
                "the workflow file comes from the default branch. Checking out the pull request's head puts " +
                "the contributor's code in that job: a `postinstall` script is enough to read the token and " +
                "every secret in the environment.",
              fixHint:
                "Do not check out the head here. Run the untrusted build in a `pull_request` workflow and pass " +
                "its artifacts to a privileged job that never executes pull request code.",
              lineText: ref.value.text,
            });
            continue;
          }

          const run = step.run;
          if (run === undefined || !GIT_CHECKOUT.test(run.text) || !HEAD_REF.test(run.text))
            continue;
          for (let line = run.line; line <= run.endLine; line += 1) {
            const text = workflow.lines[line - 1] ?? "";
            // The ref may be on a neighbouring line of the same script (`git fetch … $HEAD` then
            // `git checkout FETCH_HEAD`), so the checkout and the expression are matched separately.
            if (!GIT_CHECKOUT.test(text) || !isAdded(file, line)) continue;
            findings.push({
              ruleId: "CIC-004",
              legacyId: "ci/pull-request-target-head",
              category: "cicd",
              severity: "critical",
              confidence: "high",
              file: file.path,
              line,
              title: "Fork code is checked out from a privileged trigger",
              why:
                "The job was started by `pull_request_target` or `workflow_run`, so it holds the base " +
                "repository's token and secrets; switching to the head branch brings the contributor's code " +
                "into that context.",
              fixHint:
                "Drop the checkout of the head and move anything that executes pull request code into a " +
                "`pull_request` workflow.",
              lineText: text.trim(),
            });
          }
        }
      }
    }

    return findings;
  },
};
