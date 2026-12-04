/**
 * DOC-004 — `COPY . .` with nothing excluded.
 *
 * The build context is every file in the repository, plus every file the developer has not committed
 * yet. `.dockerignore` is the only thing between `.env`, `.git`, `node_modules` and a local `id_rsa` and
 * a registry layer. Without it, `COPY . .` copies them into the image — and a layer is forever, even
 * when a later `RUN rm` takes the file out of the final filesystem.
 *
 * Only the missing file is reported. A `.dockerignore` that exists is the repository's own judgement
 * about what to exclude, and second-guessing it is how a rule earns its mute.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { dockerfilesToScan } from "./container-files.js";

const COPY_ALL = /^(\.\/?|\*|\$\{?PWD\}?)$/;

export const copyContext: Rule = {
  id: "DOC-004",
  slug: "containers/missing-dockerignore",
  title: "Build context has no .dockerignore",
  category: "containers",
  severity: "medium",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches: "`COPY . .` (or `ADD . .`) in a repository with no `.dockerignore`",
    fix: "Add a `.dockerignore` that excludes at least `.git`, `node_modules`, `.env*` and build output.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await dockerfilesToScan(ctx)) {
      const copiesWhole = file.instructions.filter((instruction) => {
        if (instruction.key !== "COPY" && instruction.key !== "ADD") return false;
        if (instruction.args.startsWith("--from=")) return false;
        const parts = instruction.args.split(/\s+/).filter((part) => part !== "");
        const sources = parts.slice(0, -1).filter((part) => !part.startsWith("--"));
        return sources.some((source) => COPY_ALL.test(source));
      });
      if (copiesWhole.length === 0) continue;

      const ignore = await ctx.view.read(".dockerignore");
      if (ignore !== null) continue;

      const instruction = copiesWhole[0];
      if (instruction === undefined || !file.added.has(instruction.line)) continue;

      findings.push({
        ruleId: "DOC-004",
        legacyId: "containers/missing-dockerignore",
        category: "containers",
        severity: "medium",
        confidence: "high",
        file: file.path,
        line: instruction.line,
        title: "Build context has no .dockerignore",
        why:
          "`COPY . .` takes the entire build context. Without a `.dockerignore` that context includes " +
          "`.git`, `node_modules` and any local `.env` or key file, and every one of them becomes a layer " +
          "in the image — a layer that stays in the registry even after a later instruction removes the " +
          "file from the final image.",
        fixHint:
          "Add a `.dockerignore` with `.git`, `node_modules`, `*.log` and `.env*`, then copy only the paths the build needs.",
        lineText: `${instruction.key}:${instruction.args}`,
      });
    }

    return findings;
  },
};
