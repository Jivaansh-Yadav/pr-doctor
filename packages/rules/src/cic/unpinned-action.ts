/**
 * CIC-001 — an action that can change under you.
 *
 * `uses: some/action@main` is a moving target: whoever can push that branch decides what runs in your
 * job, with your `GITHUB_TOKEN` and your secrets, and nothing in the pull request shows it. A tag is
 * better than a branch, a commit SHA is the only ref that cannot move. The rule reports branch refs
 * and `docker://` images without a digest; a version tag is left alone, because flagging `@v4` on every
 * action in every repository is the noise that gets a tool muted on day one.
 */

import type { DraftFinding, Rule, YamlValue } from "@repo-doctor/core";
import { workflowsToScan } from "./workflow-files.js";

const BRANCH_REFS = new Set([
  "main",
  "master",
  "latest",
  "head",
  "dev",
  "develop",
  "trunk",
  "nightly",
  "canary",
  "edge",
  "next",
]);

interface Risky {
  ref: string;
  kind: "branch" | "image";
  severity: "high" | "medium";
  title: string;
  why: string;
}

function riskyRef(uses: string): Risky | null {
  if (uses.startsWith("docker://")) {
    const image = uses.slice("docker://".length);
    if (/@sha256:[a-f0-9]{64}$/i.test(image)) return null;
    return {
      ref: image,
      kind: "image",
      severity: "medium",
      title: "Container image tag is mutable",
      why:
        `\`docker://${image}\` resolves to whatever that tag points at when the job runs: the image behind ` +
        "a tag is replaced in place, so the code in the container can change without a commit here. " +
        "A digest is the only immutable reference.",
    };
  }

  // `./path` and `../path` are files in this repository: the change itself is the review.
  if (uses.startsWith("./") || uses.startsWith("../") || uses.startsWith("/")) return null;

  const at = uses.lastIndexOf("@");
  if (at <= 0) return null;
  const ref = uses.slice(at + 1);
  const branch = ref.replace(/^refs\/heads\//, "");
  if (!BRANCH_REFS.has(branch.toLowerCase())) return null;

  return {
    ref,
    kind: "branch",
    severity: "high",
    title: "Action is pinned to a branch",
    why:
      `\`${uses}\` runs whatever that branch holds at the moment of the run. Whoever can push to it — the ` +
      "maintainer, a stale fork, a compromised account — changes the code your job executes, with the " +
      "token and secrets this workflow hands it. Nothing in this pull request will show the change.",
  };
}

export const unpinnedAction: Rule = {
  id: "CIC-001",
  slug: "ci/unpinned-action",
  title: "Action ref can move",
  category: "cicd",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches:
      "A workflow step that runs an action or image through a ref that can change without a commit",
    fix: "Pin the action to a full commit SHA (the 40-character hash) and let Dependabot or Renovate bump it; pin a container image by digest.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      const usesValues: YamlValue[] = [];
      for (const job of file.workflow.jobs) {
        if (job.uses !== undefined) usesValues.push(job.uses);
        for (const step of job.steps) {
          if (step.uses !== undefined) usesValues.push(step.uses);
        }
      }

      for (const value of usesValues) {
        const risky = riskyRef(value.text);
        if (risky === null) continue;
        if (!file.added.has(value.line)) continue;

        findings.push({
          ruleId: "CIC-001",
          legacyId: "ci/unpinned-action",
          category: "cicd",
          severity: risky.severity,
          confidence: "high",
          file: file.path,
          line: value.line,
          title: risky.title,
          why: risky.why,
          fixHint:
            risky.kind === "branch"
              ? `Replace @${risky.ref} with the action's full commit SHA (or at minimum a version tag), and let a dependency bot update it.`
              : "Pin the image by digest (`image@sha256:…`) and update the digest deliberately.",
          lineText: value.text,
        });
      }
    }

    return findings;
  },
};
