/**
 * DOC-005 — `curl … | sh` inside a build.
 *
 * The same bet as CIC-011, with a longer memory: the build runs at image-build time, possibly months
 * after the commit, and the image that results is deployed. A URL that changed since then changes the
 * image without changing this repository.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { dockerfilesToScan } from "./container-files.js";

const PIPE_TO_SHELL = /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/;

export const runPipeShell: Rule = {
  id: "DOC-005",
  slug: "containers/curl-pipe-shell",
  title: "Build runs a downloaded script",
  category: "containers",
  severity: "medium",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches: "A `RUN` that pipes `curl` or `wget` into a shell",
    fix: "Download to a file and verify a checksum or signature before running it, or install from the image's package manager.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await dockerfilesToScan(ctx)) {
      for (const instruction of file.instructions) {
        if (instruction.key !== "RUN" || !PIPE_TO_SHELL.test(instruction.args)) continue;
        if (!file.added.has(instruction.line)) continue;

        findings.push({
          ruleId: "DOC-005",
          legacyId: "containers/curl-pipe-shell",
          category: "containers",
          severity: "medium",
          confidence: "high",
          file: file.path,
          line: instruction.line,
          title: "Build runs a downloaded script",
          why:
            "The build executes whatever the server returns at build time — which may be months after this " +
            "commit — and the result is the image that gets deployed. There is no version and no checksum " +
            "in the repository to review.",
          fixHint:
            "Download the script to a file, verify a published checksum or signature, then run it; or install the tool from the base image's package manager.",
          lineText: instruction.args.slice(0, 120),
        });
      }
    }

    return findings;
  },
};
