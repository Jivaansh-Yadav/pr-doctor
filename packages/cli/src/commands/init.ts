/**
 * `repo-doctor init` — the five files that make a repository ready for an agent to work in.
 *
 * Idempotent by construction: every write compares first, and an existing file that differs is only
 * replaced with `--force`. The one file it edits instead of owning is `AGENTS.md`, where the block
 * between markers is the part `init` is allowed to touch.
 */

import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LEGACY_CONFIG_PATH, parseConfig, type Config } from "@repo-doctor/core";
import { isGitRepo, scanFiles } from "@repo-doctor/node";
import { execFile } from "node:child_process";
import { hasFlag, optionalEnum, parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { executePass } from "../pass.js";
import { baselineFrom, serializeBaseline } from "@repo-doctor/core";
import {
  AGENTS_PATH,
  CONFIG_PATH,
  HOOK_PATH,
  WORKFLOW_PATH,
  configTemplate,
  hookTemplate,
  mergeAgentsBlock,
  workflowTemplate,
} from "../init/scaffold.js";
import { configToYaml } from "../init/serialize.js";

export const initSpec: CommandSpec = {
  name: "init",
  summary: "Write the config, the workflow, the pre-commit hook and the AGENTS.md block.",
  usage:
    "repo-doctor init [--preset vibecoder|strict|minimal] [--migrate] [--no-hook] [--no-workflow]" +
    " [--no-agents-md] [--baseline] [--force]",
  values: ["preset"],
  flags: ["no-hook", "no-workflow", "no-agents-md", "baseline", "force", "migrate", "help"],
};

type Status = "created" | "updated" | "unchanged" | "skipped" | "failed";

interface StepResult {
  path: string;
  status: Status;
  detail?: string;
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** Create, update, keep, or explain why it was kept. The only writer `init` uses. */
async function writeFileStep(
  root: string,
  path: string,
  content: string,
  options: { force: boolean; executable?: boolean },
): Promise<StepResult> {
  const absolute = join(root, path);
  const existing = await readIfPresent(absolute);

  if (existing === content) {
    if (options.executable === true) await chmod(absolute, 0o755).catch(() => undefined);
    return { path, status: "unchanged" };
  }
  if (existing !== null && !options.force) {
    return { path, status: "skipped", detail: "exists and differs; --force rewrites it" };
  }

  try {
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
    if (options.executable === true) await chmod(absolute, 0o755);
    return { path, status: existing === null ? "created" : "updated" };
  } catch (error) {
    return { path, status: "failed", detail: error instanceof Error ? error.message : String(error) };
  }
}

async function setHooksPath(root: string): Promise<StepResult> {
  return new Promise((resolve) => {
    execFile("git", ["config", "core.hooksPath", ".githooks"], { cwd: root }, (error) => {
      if (error) {
        resolve({ path: "core.hooksPath", status: "failed", detail: error.message.split("\n")[0] ?? "git failed" });
        return;
      }
      resolve({ path: "core.hooksPath", status: "updated", detail: ".githooks" });
    });
  });
}

/** Settings in an old `.prdoctor.yml` that the new file does not carry — read, not silently dropped. */
export function migrationNotes(from: Config, to: Config): string[] {
  const notes: string[] = [];
  if (from.passes.commit.failOn !== to.passes.commit.failOn) {
    notes.push(`failOn was \`${from.passes.commit.failOn}\`; set \`passes.commit.failOn\` to keep it.`);
  }
  if (from.passes.pr.failOn !== to.passes.pr.failOn && from.passes.commit.failOn !== from.passes.pr.failOn) {
    notes.push(`passes.pr.failOn was \`${from.passes.pr.failOn}\`.`);
  }
  const rules = Object.entries(from.rules);
  if (rules.length > 0) {
    notes.push(
      `rules: ${rules.map(([id, value]) => `${id}=${value === "off" ? "off" : JSON.stringify(value)}`).join(", ")}`,
    );
  }
  if (from.ignore.paths.length > 0) notes.push(`ignore.paths: ${from.ignore.paths.join(", ")}`);
  if (from.ignore.rules.length > 0) notes.push(`ignore.rules: ${from.ignore.rules.join(", ")}`);
  return notes;
}

export async function initCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, initSpec);
  if (hasFlag(parsed, "help")) {
    ctx.io.out(`${initSpec.usage}\n\n${initSpec.summary}`);
    return EXIT.ok;
  }

  const preset = optionalEnum(parsed, "preset", ["vibecoder", "strict", "minimal"] as const) ?? "vibecoder";
  const force = hasFlag(parsed, "force");
  const root = ctx.cwd;
  const steps: StepResult[] = [];
  const notes: string[] = [];

  const legacy = await readIfPresent(join(root, LEGACY_CONFIG_PATH));
  // Parsed from its own text, not through `loadLocalConfig`: init writes `.repo-doctor.yml` below,
  // and that file would win the lookup meant for the old one.
  const legacyConfig = legacy === null ? null : parseConfig(legacy);
  const migrate = hasFlag(parsed, "migrate");
  const configText = configTemplate(preset);
  const parsedTemplate = parseConfig(configText);
  if (parsedTemplate.warnings.length > 0) {
    // A scaffold that does not parse is a bug in this package, not in the user's repository.
    ctx.io.err(`repo-doctor: the ${preset} template is invalid: ${parsedTemplate.warnings.join("; ")}`);
    return EXIT.degraded;
  }

  if (migrate) {
    // `--migrate` replaces the template: the old file's settings are carried over, not discarded.
    if (legacy === null) {
      ctx.io.err(
        `repo-doctor: nothing to migrate — ${LEGACY_CONFIG_PATH} was not found in ${root}.` +
          " Without --migrate, init writes the new config from a preset.",
      );
      return EXIT.usage;
    }
    const fromLegacy = legacyConfig as ReturnType<typeof parseConfig>;
    const written = configToYaml(fromLegacy.config);
    const reparse = parseConfig(written);
    if (reparse.warnings.length > 0) {
      ctx.io.err(`repo-doctor: the migrated config would not parse: ${reparse.warnings.join("; ")}`);
      return EXIT.degraded;
    }
    steps.push(await writeFileStep(root, CONFIG_PATH, written, { force }));
    for (const note of fromLegacy.warnings) notes.push(`from ${LEGACY_CONFIG_PATH}: ${note}`);
    notes.push(
      `\`${CONFIG_PATH}\` now carries the old settings; delete \`${LEGACY_CONFIG_PATH}\` when you are ready.` +
        " A version 2 file wins over the old one either way.",
    );
  } else {
    steps.push(await writeFileStep(root, CONFIG_PATH, configText, { force }));
    if (legacy !== null) {
      const fromLegacy = legacyConfig as ReturnType<typeof parseConfig>;
      for (const note of migrationNotes(fromLegacy.config, parsedTemplate.config)) {
        notes.push(`from ${LEGACY_CONFIG_PATH}: ${note}`);
      }
      notes.push(
        `\`${LEGACY_CONFIG_PATH}\` is still read; \`repo-doctor init --migrate\` copies its settings over.`,
      );
    }
  }

  if (!hasFlag(parsed, "no-workflow")) {
    steps.push(await writeFileStep(root, WORKFLOW_PATH, workflowTemplate(), { force }));
  }
  if (!hasFlag(parsed, "no-agents-md")) {
    const merged = mergeAgentsBlock(await readIfPresent(join(root, AGENTS_PATH)));
    if (merged.kind === "conflict") {
      steps.push({ path: AGENTS_PATH, status: "failed", detail: merged.reason });
    } else if (merged.kind === "unchanged") {
      steps.push({ path: AGENTS_PATH, status: "unchanged" });
    } else {
      await mkdir(dirname(join(root, AGENTS_PATH)), { recursive: true });
      await writeFile(join(root, AGENTS_PATH), merged.text, "utf8");
      steps.push({ path: AGENTS_PATH, status: merged.kind });
    }
  }

  if (!hasFlag(parsed, "no-hook")) {
    if (!(await isGitRepo(root))) {
      steps.push({ path: HOOK_PATH, status: "skipped", detail: "not a git repository yet" });
    } else {
      steps.push(await writeFileStep(root, HOOK_PATH, hookTemplate(), { force, executable: true }));
      steps.push(await setHooksPath(root));
    }
  }

  if (hasFlag(parsed, "baseline")) {
    const { config, result } = await executePass(ctx, {
      root,
      files: await scanFiles(root),
      pass: "manual",
      baseline: null,
      online: true,
      allowExec: true,
    });
    const baseline = baselineFrom(result.findings, ctx.io.now().toISOString());
    const absolute = join(root, config.baseline);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, serializeBaseline(baseline), "utf8");
    steps.push({ path: config.baseline, status: "created", detail: `${baseline.fingerprints.length} fingerprint(s)` });
  }

  for (const step of steps) {
    const detail = step.detail === undefined ? "" : `  (${step.detail})`;
    ctx.io.out(`${step.status.padEnd(9)} ${step.path}${detail}`);
  }
  for (const note of notes) ctx.io.out(`note      ${note}`);
  ctx.io.out(
    `repo-doctor: init finished. Next: commit these files, then run \`repo-doctor check --staged --format agent\` before your next change.`,
  );

  const failed = steps.some((step) => step.status === "failed");
  return failed ? EXIT.degraded : EXIT.ok;
}
