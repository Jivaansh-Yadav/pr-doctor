/**
 * DOC-006 — `ADD` from the network.
 *
 * `ADD https://…` downloads during the build, with no checksum and no version, and `ADD git@…` clones a
 * branch that has moved since. `ADD` also unpacks archives, which surprises people who expected a copy.
 * `COPY` is the instruction that does exactly what it says.
 *
 * Only the remote forms are reported; a local `ADD` is a style choice with no security content, and a
 * rule about style is a rule that gets switched off.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { dockerfilesToScan } from "./container-files.js";

const REMOTE = /^(https?:\/\/|git@|git:\/\/|ssh:\/\/)/i;

export const remoteAdd: Rule = {
  id: "DOC-006",
  slug: "containers/remote-add",
  title: "Build downloads from the network with ADD",
  category: "containers",
  severity: "medium",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches: "`ADD` with a URL or a git source, which downloads or clones at build time",
    fix: "Use `COPY` for local files, and for a download use `RUN curl` with a checksum so the content is verified.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await dockerfilesToScan(ctx)) {
      for (const instruction of file.instructions) {
        if (instruction.key !== "ADD") continue;
        const source = instruction.args.split(/\s+/).find((part) => !part.startsWith("--"));
        if (source === undefined || !REMOTE.test(source)) continue;
        if (!file.added.has(instruction.line)) continue;

        findings.push({
          ruleId: "DOC-006",
          legacyId: "containers/remote-add",
          category: "containers",
          severity: "medium",
          confidence: "high",
          file: file.path,
          line: instruction.line,
          title: "Build downloads from the network with ADD",
          why:
            `\`ADD ${source}\` fetches during the build with no checksum and no version. The content is ` +
            "whatever the server or branch holds at build time, and `ADD` also unpacks archives, which is " +
            "rarely what the line looks like it does.",
          fixHint:
            'Use `COPY` for local files; for a download, use `RUN curl --fail -o file URL && echo "<sha256>  file" | sha256sum -c -`.',
          lineText: `ADD:${source}`,
        });
      }
    }

    return findings;
  },
};
