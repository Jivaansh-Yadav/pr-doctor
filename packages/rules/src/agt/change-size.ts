/**
 * AGT-016 — the change nobody can read.
 *
 * A review is a promise that somebody looked. Past a few dozen files the promise is not keepable:
 * the reviewer skims, the model's diff scrolls past, and the one wrong line is in a file nobody
 * opened. An agent is especially prone to this shape, because adding a fallback for every caller is
 * cheaper for it than deciding which caller is wrong.
 *
 * Generated files are excluded from both counts. A lockfile change of four thousand lines is normal
 * and says nothing about reviewability; a `src` change of four thousand lines says everything.
 */

import type { Rule } from "@repo-doctor/core";
import { filesToScan } from "../files.js";

const DEFAULTS = { maxFiles: 40, maxLines: 1_500 };

/** Files a person does not read: lockfiles, builds, snapshots, minified bundles, vendored code. */
const GENERATED =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|composer\.lock|Cargo\.lock|poetry\.lock|go\.sum|Gemfile\.lock|uv\.lock|Pipfile\.lock)$|(^|\/)(dist|build|out|vendor|node_modules|coverage|__snapshots__)\/|\.min\.(js|css)$|\.snap$|\.map$/;

function limit(options: Readonly<Record<string, unknown>>, key: "maxFiles" | "maxLines"): number {
  const value = options[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : DEFAULTS[key];
}

export const AGT_016: Rule = {
  id: "AGT-016",
  slug: "agent/oversized-change",
  title: "Change is too large to review",
  category: "agent-safety",
  severity: "medium",
  confidence: "high",
  // A full scan has no "change": every file is new, and every repository would be too large.
  passes: ["commit", "pr", "local"],
  scope: "changed-files",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A change that touches more files or lines than one reviewer can check",
    fix: "Split the change into reviewable pieces, or explain in the pull request why it cannot be split.",
  },
  async detect(ctx) {
    const maxFiles = limit(ctx.options(), "maxFiles");
    const maxLines = limit(ctx.options(), "maxLines");

    const files = (await filesToScan(ctx, (path) => !GENERATED.test(path))).filter(
      (file) => file.lines.length > 0,
    );
    if (files.length === 0) return [];

    const lines = files.reduce((total, file) => total + file.lines.length, 0);
    if (files.length <= maxFiles && lines <= maxLines) return [];

    const largest = [...files].sort((a, b) => b.lines.length - a.lines.length)[0];
    if (!largest) return [];

    const overFiles = files.length > maxFiles;
    const overLines = lines > maxLines;
    const what = [
      overFiles ? `${files.length} files (limit ${maxFiles})` : null,
      overLines ? `${lines} added lines (limit ${maxLines})` : null,
    ]
      .filter((part) => part !== null)
      .join(" and ");

    return [
      {
        ruleId: "AGT-016",
        legacyId: "agent/oversized-change",
        category: "agent-safety",
        severity: "medium",
        confidence: "high",
        file: largest.path,
        line: largest.lines[0]?.line ?? 1,
        title: `Large change: ${what}`,
        why:
          `This change is ${what}. A review of that size is a skim: the reviewer cannot hold the diff in their head, ` +
          "and the file with the mistake is rarely the file that got the attention. Large changes are also how an " +
          "unrelated edit travels unnoticed.",
        fixHint:
          "Split the change so each pull request does one thing. If it genuinely cannot be split — a rename, a generated " +
          "migration — say so in the description and point the reviewer at the two or three files that matter.",
        fingerprintExtra: "oversized-change",
      },
    ];
  },
};
