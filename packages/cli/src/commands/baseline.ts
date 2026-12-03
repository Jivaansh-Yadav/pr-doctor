/**
 * `repo-doctor baseline` — the record of what a repository already knows about.
 *
 * `update` scans the whole repository with no baseline in play and writes what it found, which is
 * the only way to be sure the file lists everything: scanning *with* a baseline would keep the old
 * entries and quietly drop the ones that disappeared.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { baselineFrom, parseBaseline, serializeBaseline, type Baseline } from "@repo-doctor/core";
import { repoRoot, scanFiles } from "@repo-doctor/node";
import { parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { executePass, loadLocalConfig } from "../pass.js";

export const baselineSpec: CommandSpec = {
  name: "baseline",
  summary: "Show the baseline, or rewrite it from a full scan.",
  usage: "repo-doctor baseline [show|update]",
  positionals: 1,
  positionalName: "subcommand",
};

const MAX_ROWS = 50;

async function readBaseline(root: string, path: string): Promise<Baseline | null> {
  try {
    return parseBaseline(await readFile(join(root, path), "utf8"));
  } catch {
    return null;
  }
}

export function renderBaseline(baseline: Baseline, path: string): string {
  const rows = baseline.fingerprints.slice(0, MAX_ROWS).map((id) => `  ${id}`);
  if (baseline.fingerprints.length > MAX_ROWS) {
    rows.push(`  … and ${baseline.fingerprints.length - MAX_ROWS} more`);
  }
  return [
    `${path} · version ${baseline.version} · ${baseline.fingerprints.length} fingerprint(s) · written ${baseline.createdAt}`,
    ...rows,
  ].join("\n");
}

export async function baselineCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, baselineSpec);
  const subcommand = parsed.positionals[0] ?? "show";
  if (subcommand !== "show" && subcommand !== "update") {
    ctx.io.err(`repo-doctor: baseline takes \`show\` or \`update\` (got \`${subcommand}\`).`);
    return EXIT.usage;
  }

  const root = await repoRoot(ctx.cwd);
  const { config } = await loadLocalConfig(root);
  const path = config.baseline;

  if (subcommand === "show") {
    const baseline = await readBaseline(root, path);
    if (baseline === null) {
      ctx.io.err(`repo-doctor: no readable baseline at ${path}. Run \`repo-doctor baseline update\` to create it.`);
      return EXIT.usage;
    }
    ctx.io.out(renderBaseline(baseline, path));
    return EXIT.ok;
  }

  const { result } = await executePass(ctx, {
    root,
    files: await scanFiles(root),
    pass: "manual",
    baseline: null,
    online: true,
    allowExec: true,
  });

  const baseline = baselineFrom(result.findings, ctx.io.now().toISOString());
  const absolute = join(root, path);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, serializeBaseline(baseline), "utf8");

  ctx.io.out(
    `repo-doctor: wrote ${baseline.fingerprints.length} fingerprint(s) to ${relative(ctx.cwd, absolute) || path}. Commit it so future runs suppress only what already existed.`,
  );
  return EXIT.ok;
}
