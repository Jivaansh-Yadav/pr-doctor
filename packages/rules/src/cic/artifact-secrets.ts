/**
 * CIC-010 — an artifact that carries the environment file.
 *
 * `actions/upload-artifact` is meant for build output, and the checkout is where the build happened,
 * so `path: .` looks harmless. Anything the job wrote next to the code goes with it — `.env` from a
 * setup step, `.npmrc` with a token, a key generated for a deploy — and an artifact is downloadable by
 * anyone who can read the workflow run, which on a public repository is everyone.
 *
 * Explicit secret-shaped paths are reported as high; the whole checkout is reported as medium, because
 * it only leaks what happens to be lying there.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { isAdded, workflowsToScan, type WorkflowFile } from "./workflow-files.js";

const SECRET_SHAPED =
  /(^|[^\w.-])(\.env(\.[\w-]+)?|\.npmrc|\.netrc|\.git-credentials|id_(rsa|ed25519)(\.pub)?|[^\s/]+\.(pem|p12|pfx|key)|secrets?\.(json|ya?ml|txt))([^\w.-]|$)/i;
const WHOLE_TREE = /^(\.|\*|\.\/|\$\{\{\s*github\.workspace\s*\}\})$/;

export const artifactSecrets: Rule = {
  id: "CIC-010",
  slug: "ci/artifact-leak",
  title: "Uploaded artifact can contain secrets",
  category: "cicd",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches: "An artifact upload whose path is the whole checkout or a secret-shaped file",
    fix: "Upload the build output directory, not the workspace, and add `.env*` and keys to `.gitignore` and the upload path's exclusions.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    const report = (
      file: WorkflowFile,
      line: number,
      text: string,
      severity: "high" | "medium",
    ) => {
      findings.push({
        ruleId: "CIC-010",
        legacyId: "ci/artifact-leak",
        category: "cicd",
        severity,
        confidence: "high",
        file: file.path,
        line,
        title: "Uploaded artifact can contain secrets",
        why:
          severity === "high"
            ? `\`${text}\` uploads a file that holds credentials. An artifact is retained and downloadable ` +
              "by everyone who can read the run, so a leaked key stays downloadable long after the job ends."
            : "Uploading the whole workspace ships whatever the job left in it: `.env` written by a setup step, " +
              "`.npmrc` with a token, a key generated for the deploy. An artifact is downloadable by everyone " +
              "who can read the run.",
        fixHint:
          "Upload the directory the build produces (`dist/`, `coverage/`) instead of the repository root.",
        lineText: text,
      });
    };

    for (const file of await workflowsToScan(ctx)) {
      const { workflow } = file;
      for (const job of workflow.jobs) {
        for (const step of job.steps) {
          const uses = step.uses?.text ?? "";
          if (!/^actions\/upload-(artifact|pages-artifact)@/.test(uses)) continue;
          const path = step.with.find((entry) => entry.key === "path");
          if (path === undefined) continue;

          for (let line = path.value.line; line <= path.value.endLine; line += 1) {
            if (!isAdded(file, line)) continue;
            const text = (workflow.lines[line - 1] ?? "").trim();
            if (SECRET_SHAPED.test(text)) report(file, line, text, "high");
            else if (
              WHOLE_TREE.test(
                text
                  .replace(/^path:\s*/, "")
                  .replace(/^-\s*/, "")
                  .trim(),
              )
            )
              report(file, line, text, "medium");
          }
        }
      }
    }

    return findings;
  },
};
