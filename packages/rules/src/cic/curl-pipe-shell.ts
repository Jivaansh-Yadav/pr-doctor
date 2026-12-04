/**
 * CIC-011 — a downloaded script, executed without asking what it is.
 *
 * `curl … | sh` in a workflow is the same bet as running any other postinstall script from the
 * internet, except it happens on the runner that holds the deployment secrets. The URL is as mutable
 * as the branch in CIC-001: whoever controls it controls the job.
 *
 * Reported at medium, not high: installers written this way are common, and the reader may legitimately
 * decide the trade-off is theirs. The rule still names it, because "we piped the internet into a shell"
 * should be a decision and not an accident.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan } from "./workflow-files.js";

const PIPE_TO_SHELL = /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/;

export const curlPipeShell: Rule = {
  id: "CIC-011",
  slug: "ci/curl-pipe-shell",
  title: "Downloaded script is executed unverified",
  category: "cicd",
  severity: "medium",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches: "A `run:` step that pipes `curl` or `wget` into a shell",
    fix: "Download to a file, verify a checksum or signature, then execute it.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      for (const job of workflow.jobs) {
        for (const step of job.steps) {
          if (step.run === undefined) continue;
          for (let line = step.run.line; line <= step.run.endLine; line += 1) {
            const text = workflow.lines[line - 1] ?? "";
            if (!PIPE_TO_SHELL.test(text) || !isAdded(file, line)) continue;

            findings.push({
              ruleId: "CIC-011",
              legacyId: "ci/curl-pipe-shell",
              category: "cicd",
              severity: "medium",
              confidence: "high",
              file: file.path,
              line,
              title: "Downloaded script is executed unverified",
              why:
                "The pipe runs whatever the server returns at that moment, with the job's token and " +
                "secrets in reach. There is no version, no checksum and nothing in the pull request that " +
                "shows what will run next time.",
              fixHint:
                "Download the script to a file, verify a published checksum or signature, then run it — or use a pinned install action instead.",
              lineText: text.trim(),
            });
          }
        }
      }
    }

    return findings;
  },
};
