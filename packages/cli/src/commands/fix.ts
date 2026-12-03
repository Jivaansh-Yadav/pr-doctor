/**
 * `repo-doctor fix` — apply the fixes a rule declared safe, and nothing else.
 *
 * A `review` fix is a suggestion that needs judgement (`drop this dependency`, `replace this
 * assertion`), so the command refuses to apply it. Edits are applied bottom-up: replacing line 3
 * must not move line 7 before it is replaced.
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isIgnored, type Finding } from "@repo-doctor/core";
import { repoRoot } from "@repo-doctor/node";
import { hasFlag, parseArgs, stringFlag, type CommandSpec } from "../args.js";
import { resolveChanges } from "../files.js";
import { EXIT, type RunContext } from "../io.js";
import { executePass } from "../pass.js";

export const fixSpec: CommandSpec = {
  name: "fix",
  summary: "Apply the fixes rules marked safe (never a fix that needs review).",
  usage: "repo-doctor fix [--staged] [--rule <id|slug|FAMILY-*>] [--dry-run]",
  values: ["rule"],
  flags: ["staged", "dry-run", "help"],
};

export interface AppliedFix {
  file: string;
  line: number;
  ruleId: string;
  replacement: string;
}

function matchesRule(finding: Finding, filter: string | undefined): boolean {
  if (filter === undefined) return true;
  return finding.ruleId === filter || isIgnored(finding.ruleId, [filter]);
}

/**
 * Applies one file's edits to its text. A line that no longer exists is reported, not guessed at:
 * a fix that lands on the wrong line is worse than a fix that does not land.
 */
export function applyEdits(
  content: string,
  edits: ReadonlyArray<{ line: number; replacement: string }>,
): { text: string; applied: typeof edits; skipped: typeof edits } {
  const lines = content.split("\n");
  const applied: Array<{ line: number; replacement: string }> = [];
  const skipped: Array<{ line: number; replacement: string }> = [];

  for (const edit of [...edits].sort((a, b) => b.line - a.line)) {
    if (!Number.isInteger(edit.line) || edit.line < 1 || edit.line > lines.length) {
      skipped.push(edit);
      continue;
    }
    lines.splice(edit.line - 1, 1, ...edit.replacement.split("\n"));
    applied.push(edit);
  }

  return { text: lines.join("\n"), applied, skipped };
}

export async function fixCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, fixSpec);
  if (hasFlag(parsed, "help")) {
    ctx.io.out(`${fixSpec.usage}\n\n${fixSpec.summary}`);
    return EXIT.ok;
  }

  const root = await repoRoot(ctx.cwd);
  const scope = hasFlag(parsed, "staged") ? ({ kind: "staged" } as const) : ({ kind: "worktree" } as const);
  const changes = await resolveChanges(ctx, root, scope);
  if (changes.files.length === 0) {
    ctx.io.out(`repo-doctor: nothing to fix in the ${changes.label}.`);
    return EXIT.ok;
  }

  const { result } = await executePass(ctx, {
    root,
    files: changes.files,
    pass: "local",
    // A baseline hides a finding from the report; it must not hide it from the fixer.
    baseline: null,
    allowExec: false,
  });

  const filter = stringFlag(parsed, "rule");
  const fixable = result.findings.filter(
    (finding) => finding.fix !== undefined && finding.fix.safety === "safe" && matchesRule(finding, filter),
  );
  if (fixable.length === 0) {
    const reviewOnly = result.findings.filter((finding) => finding.fix?.safety === "review").length;
    ctx.io.out(
      reviewOnly > 0
        ? `repo-doctor: ${reviewOnly} finding(s) have a fix that needs review; nothing was applied.`
        : "repo-doctor: no safe fixes to apply.",
    );
    return EXIT.ok;
  }

  const byFile = new Map<string, Array<{ line: number; replacement: string; ruleId: string }>>();
  for (const finding of fixable) {
    const edits = finding.fix?.edits ?? [];
    for (const edit of edits) {
      const list = byFile.get(edit.file) ?? [];
      list.push({ line: edit.line, replacement: edit.replacement, ruleId: finding.ruleId });
      byFile.set(edit.file, list);
    }
  }

  const dryRun = hasFlag(parsed, "dry-run");
  const applied: AppliedFix[] = [];
  const skipped: string[] = [];
  let failed = 0;

  for (const [file, edits] of byFile) {
    let content: string;
    try {
      content = await readFile(join(root, file), "utf8");
    } catch {
      skipped.push(`${file}: could not be read`);
      continue;
    }
    const outcome = applyEdits(content, edits);
    for (const edit of outcome.applied) {
      const ruleId = edits.find((candidate) => candidate.line === edit.line)?.ruleId ?? "?";
      applied.push({ file, line: edit.line, ruleId, replacement: edit.replacement });
    }
    for (const edit of outcome.skipped) skipped.push(`${file}:${edit.line}: line is gone (the file changed)`);
    if (outcome.applied.length === 0 || dryRun) continue;
    try {
      await writeFile(join(root, file), outcome.text, "utf8");
    } catch (error) {
      failed += 1;
      skipped.push(`${file}: could not be written (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  for (const fix of applied) {
    ctx.io.out(`${dryRun ? "would fix" : "fixed"} ${fix.file}:${fix.line}  ${fix.ruleId}  ${fix.replacement.split("\n")[0] ?? ""}`);
  }
  for (const note of skipped) ctx.io.err(`repo-doctor: ${note}`);

  const files = new Set(applied.map((fix) => fix.file)).size;
  ctx.io.out(
    applied.length === 0
      ? "repo-doctor: nothing applied."
      : `repo-doctor: ${dryRun ? "would apply" : "applied"} ${applied.length} fix(es) in ${files} file(s)${dryRun ? " (dry run)" : ""}.`,
  );

  return failed > 0 ? EXIT.degraded : EXIT.ok;
}
