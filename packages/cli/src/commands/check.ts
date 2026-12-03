/**
 * `repo-doctor check` — the command a pre-commit hook and a coding agent both call.
 *
 * It answers one question: is this change safe to commit? So it is offline, it reads the config in
 * the working tree, and it exits `1` the moment a finding reaches the gate.
 */

import { repoRoot } from "@repo-doctor/node";
import {
  enumFlag,
  hasFlag,
  listFlag,
  parseArgs,
  stringFlag,
  UsageError,
  type CommandSpec,
} from "../args.js";
import { resolveChanges, scopeFromFlags } from "../files.js";
import { FORMATS, renderReport } from "../formats.js";
import { EXIT, type RunContext } from "../io.js";
import { executePass } from "../pass.js";

const PASSES = ["local", "commit", "pr"] as const;
const GATES = ["critical", "high", "medium", "never"] as const;

export const checkSpec: CommandSpec = {
  name: "check",
  summary:
    "Review a change (staged, a branch diff, named files, or the working tree). `--verify` also runs the repository's own commands.",
  usage:
    "repo-doctor check [--staged | --diff <base> | --paths <file...>] [--pass local|commit|pr] [--format text|json|agent|sarif|md] [--fail-on critical|high|medium|never] [--verify]",
  values: ["diff", "pass", "format", "fail-on"],
  lists: ["paths"],
  flags: ["staged", "online", "verify", "help"],
};

export async function checkCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, checkSpec);
  if (hasFlag(parsed, "help")) {
    ctx.io.out(`${checkSpec.usage}\n\n${checkSpec.summary}`);
    return EXIT.ok;
  }

  const format = enumFlag(parsed, "format", FORMATS, "text");
  const pass = enumFlag(parsed, "pass", PASSES, "local");
  const gate = enumFlag(parsed, "fail-on", GATES, "critical");
  const gateGiven = stringFlag(parsed, "fail-on") !== undefined;

  const root = await repoRoot(ctx.cwd);
  const scope = scopeFromFlags({
    staged: hasFlag(parsed, "staged"),
    diff: stringFlag(parsed, "diff"),
    paths: listFlag(parsed, "paths"),
  });

  const changes = await resolveChanges(ctx, root, scope);
  if (changes.files.length === 0) {
    ctx.io.out(`repo-doctor: nothing to check in the ${changes.label}.`);
    return EXIT.ok;
  }

  const { report } = await executePass(ctx, {
    root,
    files: changes.files,
    pass,
    ...(gateGiven ? { gate } : {}),
    online: hasFlag(parsed, "online"),
    // A pre-commit check must not run a repository's shell commands unless the caller asked for it:
    // `--verify` is that ask, and it is the only thing that turns the verify pack on here.
    allowExec: hasFlag(parsed, "verify"),
  });

  ctx.io.out(renderReport(report, format, ctx.io.colour));
  return report.result.conclusion === "failure" ? EXIT.findings : EXIT.ok;
}

/** Shared by `fix` and `explain`: the same scope resolution, without printing a report. */
export async function scopedRoot(ctx: RunContext): Promise<string> {
  try {
    return await repoRoot(ctx.cwd);
  } catch {
    throw new UsageError("run this inside a git repository.");
  }
}
