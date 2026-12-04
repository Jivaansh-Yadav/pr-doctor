/**
 * DOC-002 — an image that runs as root.
 *
 * Every instruction before the first `USER` runs as root, and so does the process the image starts.
 * A container is not a security boundary by itself: a root process inside it that escapes — through a
 * mounted Docker socket, a kernel bug, a `--privileged` neighbour — starts with root outside as well.
 *
 * Medium confidence on purpose: many base images set a `USER` themselves, and this reader cannot see
 * inside the image. The finding still names the decision, because "the base image probably handles it"
 * is worth checking once.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { dockerfilesToScan } from "./container-files.js";

export const rootUser: Rule = {
  id: "DOC-002",
  slug: "containers/root-user",
  title: "Image runs as root",
  category: "containers",
  severity: "medium",
  confidence: "medium",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches:
      "A Dockerfile whose final stage never switches to an unprivileged user, or switches back to `root`",
    fix: "Create a user in the final stage (`RUN useradd -r app`) and switch to it with `USER app`, unless the base image already does.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await dockerfilesToScan(ctx)) {
      const stages = file.instructions.filter((instruction) => instruction.key === "FROM");
      const last = stages[stages.length - 1];
      if (last === undefined) continue;

      const users = file.instructions.filter(
        (instruction) => instruction.key === "USER" && instruction.line > last.line,
      );
      const unprivileged = users.some((instruction) => !/^root\b/i.test(instruction.args.trim()));
      if (unprivileged) continue;

      // With a `USER` instruction the finding belongs on it; without one, on the stage that defaults
      // to root.
      const explicit = users[users.length - 1];
      const line = explicit?.line ?? last.line;
      if (!file.added.has(line)) continue;

      findings.push({
        ruleId: "DOC-002",
        legacyId: "containers/root-user",
        category: "containers",
        severity: "medium",
        confidence: "medium",
        file: file.path,
        line,
        title: explicit === undefined ? "Image has no USER instruction" : "Image runs as root",
        why:
          "The final stage starts its process as root. A container is not a security boundary by itself: " +
          "a mounted Docker socket, a privileged neighbour or a kernel bug turns that root into root on " +
          "the host. Many base images set a user already — this is worth checking once, not assuming.",
        fixHint:
          "Add `RUN useradd --create-home app` and `USER app` before the final `ENTRYPOINT`.",
        lineText: explicit === undefined ? `FROM:${last.args}` : `USER:${explicit.args}`,
      });
    }

    return findings;
  },
};
