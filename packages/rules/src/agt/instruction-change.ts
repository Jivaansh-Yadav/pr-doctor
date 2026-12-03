/**
 * AGT-001 — the files an agent reads before it acts.
 *
 * An instruction file is code in everything but syntax: it decides which commands an agent may run,
 * which directories it may touch, and what it is allowed to do when a check fails. A one-line
 * addition there can widen every future session, and it arrives disguised as documentation, which
 * is exactly the shape of change a reviewer skims past.
 *
 * So the rule does not judge the content. It says: this change rewrote the rules of the game, look
 * at it with your eyes open. `high` in a pull request — a person is about to approve it — and `info`
 * in a commit, where it is already merged and a blocking finding would only be noise.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { baseName, filesToScan } from "../files.js";

/**
 * The files that configure an agent, by path. Deliberately narrow: a repository may keep notes for
 * its agents anywhere, but these are the names tools actually read.
 */
const INSTRUCTION_PATHS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /(^|\/)(AGENTS|CLAUDE|GEMINI|CODEX)\.md$/i, label: "agent instructions" },
  { pattern: /(^|\/)copilot-instructions\.md$/i, label: "Copilot instructions" },
  { pattern: /(^|\/)\.(cursor|windsurf|clinerules|rules)rules$/i, label: "agent rules file" },
  { pattern: /(^|\/)\.cursor\//i, label: "Cursor configuration" },
  { pattern: /(^|\/)\.claude\//i, label: "Claude configuration" },
  { pattern: /(^|\/)\.windsurf\//i, label: "Windsurf configuration" },
  { pattern: /(^|\/)\.continue\//i, label: "Continue configuration" },
  { pattern: /(^|\/)\.aider\.conf\.yml$/i, label: "Aider configuration" },
  { pattern: /(^|\/)\.github\/instructions\//i, label: "Copilot instruction files" },
  { pattern: /(^|\/)\.vscode\/mcp\.json$/i, label: "MCP servers" },
  { pattern: /(^|\/)(\.mcp|mcp|claude_desktop_config)\.json$/i, label: "MCP servers" },
];

export function instructionLabel(path: string): string | null {
  for (const entry of INSTRUCTION_PATHS) {
    if (entry.pattern.test(path)) return entry.label;
  }
  return null;
}

export const AGT_001: Rule = {
  id: "AGT-001",
  slug: "agent/instruction-change",
  title: "Agent instructions or configuration changed",
  category: "agent-safety",
  severity: "high",
  confidence: "high",
  // Not `scheduled` or `manual`: a full scan has no diff, and a file that has been stable for a
  // year is not a finding. The question is only ever "did this change rewrite the rules".
  passes: ["commit", "pr", "local"],
  scope: "changed-files",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches:
      "A change edits an agent instruction or MCP configuration file, which silently changes what agents may do",
    fix: "Review the change by hand and state in the pull request what the new instruction allows that the old one did not.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];
    const severity = ctx.pass === "pr" ? "high" : "info";

    for (const file of await filesToScan(ctx)) {
      const label = instructionLabel(file.path);
      if (label === null) continue;

      const first = file.lines[0]?.line ?? 1;
      const added = file.lines.length;
      findings.push({
        ruleId: "AGT-001",
        legacyId: "agent/instruction-change",
        category: "agent-safety",
        severity,
        confidence: "high",
        file: file.path,
        line: first,
        title: `${label} changed: ${baseName(file.path)}`,
        why:
          `An agent reads \`${file.path}\` before it acts: it decides which commands are allowed and ` +
          "what to do when a check fails. This change touches " +
          `${added} line${added === 1 ? "" : "s"}, and the diff looks like documentation rather than ` +
          "policy, so it is the easiest place to widen what every future session may do.",
        fixHint:
          "Read the change as a permission change, not as a doc edit: what can an agent do after it " +
          "that it could not do before? Say so in the pull request, and revert anything you cannot explain.",
        // One finding per file: the reviewer needs the file, not a line-by-line audit of prose.
        fingerprintExtra: "instruction-change",
      });
    }

    return findings;
  },
};
