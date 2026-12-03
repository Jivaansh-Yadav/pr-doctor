/**
 * One pass, assembled: the config, the baseline, the view, the agent signal and the clients.
 *
 * Every command that reports findings goes through here, so `check`, `scan`, `fix`, `baseline
 * update` and `explain` cannot disagree about which rules ran or which gate applied.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CONFIG_PATH,
  LEGACY_CONFIG_PATH,
  createOsvClient,
  createRegistryClient,
  detectAgent,
  failOnFor,
  loadConfig,
  parseBaselineOrNull,
  runPass,
  type Baseline,
  type Config,
  type DiffFile,
  type FailOn,
  type Pass,
  type PassResult,
} from "@repo-doctor/core";
import { fsView, git, headSha } from "@repo-doctor/node";
import { RULES } from "@repo-doctor/rules";
import type { Report } from "./formats.js";
import type { RunContext } from "./io.js";
import { VERSION } from "./version.js";

export interface PassRequest {
  root: string;
  files: readonly DiffFile[];
  pass: Pass;
  /** Overrides `passes.<pass>.failOn` for this run only. */
  gate?: FailOn;
  /** Query OSV. `check` stays offline; `scan` is the networked command. */
  online?: boolean;
  /** Read commands from `verify.commands` — off by default, because it runs repository code. */
  allowExec?: boolean;
  /** `undefined` reads the baseline named by the config, `null` skips it. */
  baseline?: Baseline | null;
  agentAuthored?: boolean;
  /** Overrides the config's baseline path (used by `baseline update`). */
  baselinePath?: string;
}

export interface PassOutcome {
  report: Report;
  result: PassResult;
  config: Config;
  configWarnings: string[];
}

/** A copy with one pass's gate replaced; the engine reads the gate from the config, not a flag. */
export function withGate(config: Config, pass: Pass, gate: FailOn): Config {
  const passes = { ...config.passes };
  if (pass === "local" || pass === "commit") passes.commit = { ...passes.commit, failOn: gate };
  else if (pass === "pr") passes.pr = { ...passes.pr, failOn: gate };
  else passes.scheduled = { ...passes.scheduled, failOn: gate };
  return { ...config, passes };
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export interface LocalConfig {
  config: Config;
  warnings: string[];
  source: string;
}

/**
 * The working tree's config. Unlike a hosted pass, the local run reads the file the developer is
 * about to commit — checking a config you cannot ship is the whole point of running it locally.
 */
export async function loadLocalConfig(root: string): Promise<LocalConfig> {
  const current = await readIfPresent(join(root, CONFIG_PATH));
  const legacy = current === null ? await readIfPresent(join(root, LEGACY_CONFIG_PATH)) : null;
  const parsed = await loadConfig((path) => readIfPresent(join(root, path)));
  const source =
    current !== null
      ? CONFIG_PATH
      : legacy !== null
        ? `${LEGACY_CONFIG_PATH} (deprecated)`
        : "defaults";
  return { config: parsed.config, warnings: parsed.warnings, source };
}

/**
 * Whether this change looks agent-authored. A local run has no webhook, so the same three signals
 * are read from the branch and the last commit instead.
 */
export async function localAgentSignal(root: string, config: Config): Promise<boolean> {
  try {
    if ((await headSha(root)) === null) return false;
    const message = (await git(["log", "-1", "--format=%B"], { cwd: root })).trim();
    const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root })).trim();
    return detectAgent({ branch, message }, config.agents.detect).agentAuthored;
  } catch {
    return false;
  }
}

export async function executePass(ctx: RunContext, request: PassRequest): Promise<PassOutcome> {
  const notes: string[] = [];
  const loaded = await loadLocalConfig(request.root);
  const config =
    request.gate === undefined
      ? loaded.config
      : withGate(loaded.config, request.pass, request.gate);
  const gate = failOnFor(config, request.pass);
  notes.push(...loaded.warnings);

  const { view, notes: viewNotes } = await fsView({
    root: request.root,
    files: request.files,
    allowExec: request.allowExec === true,
  });
  notes.push(...viewNotes);

  const baselinePath = request.baselinePath ?? config.baseline;
  let baseline: Baseline | null = request.baseline ?? null;
  const wantsBaseline = request.baseline === undefined;
  if (wantsBaseline) {
    try {
      baseline = parseBaselineOrNull(await readIfPresent(join(request.root, baselinePath)));
    } catch (error) {
      notes.push(
        `\`${baselinePath}\` could not be parsed, so it was ignored: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const agentAuthored =
    request.agentAuthored ??
    (request.pass === "local" ? false : await localAgentSignal(request.root, config));

  const result = await runPass({
    pass: request.pass,
    view,
    config,
    rules: RULES,
    baseline,
    agentAuthored,
    clients:
      request.online === true
        ? {
            osv: createOsvClient({ timeoutMs: 8_000 }),
            registry: createRegistryClient({ timeoutMs: 8_000 }),
          }
        : {},
    now: () => ctx.io.now(),
  });

  const report: Report = {
    result,
    pass: request.pass,
    gate,
    notes: [...notes, ...result.notes],
    configSource: loaded.source,
    agentAuthored,
    version: VERSION,
  };

  return { report, result, config, configWarnings: loaded.warnings };
}
