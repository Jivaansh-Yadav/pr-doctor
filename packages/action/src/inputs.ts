/**
 * The workflow context the Action reads: inputs, the event payload, and the clients that inputs
 * switch on. Everything here is best-effort — a typo in an input becomes a note, never a failed job,
 * because a review that refuses to run is worse than a review that ran with one setting ignored.
 */

import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import * as core from "@actions/core";
import {
  createLlmClient,
  createOsvClient,
  createRegistryClient,
  type Config,
  type RuleClients,
} from "@repo-doctor/core";
import { runCommand } from "@repo-doctor/node";
import { RULES } from "@repo-doctor/rules";
import type { PassInput } from "./events.js";
import { PASS_INPUTS } from "./events.js";

export function readPassInput(): PassInput {
  const raw = (core.getInput("pass") || "auto").trim().toLowerCase();
  if ((PASS_INPUTS as readonly string[]).includes(raw)) return raw as PassInput;
  core.warning(`pass: \`${raw.slice(0, 30)}\` is not ${PASS_INPUTS.join(", ")} — using auto.`);
  return "auto";
}

/** The event payload GitHub wrote to disk. `null` when there is none (a local `act` run does this). */
export function readEventPayload(): unknown {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    core.warning(
      `the event payload could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Inputs win over `.repo-doctor.yml`, but a typo must not silently do nothing. `fail-on` applies to
 * whichever pass runs; the AI and OSV switches are separate because they cost money and time.
 */
export function applyInputs(config: Config, warnings: string[]): Config {
  const failOn = (core.getInput("fail-on") || "").trim().toLowerCase();
  if (failOn === "critical" || failOn === "high" || failOn === "never") {
    config.passes.pr.failOn = failOn;
    config.passes.commit.failOn = failOn;
  } else if (failOn !== "") {
    warnings.push(
      `fail-on: \`${failOn.slice(0, 40)}\` is not one of critical, high, never — the config value stands.`,
    );
  }

  const readFlag = (name: string): boolean => {
    const raw = (core.getInput(name) || "").trim().toLowerCase();
    if (raw === "" || raw === "true") return true;
    if (raw === "false") return false;
    warnings.push(`${name}: \`${raw.slice(0, 20)}\` is not true or false — using true.`);
    return true;
  };

  if (!readFlag("ai-review")) config.rules["AIR-001"] = "off";
  if (!readFlag("osv")) config.rules["DEP-*"] = "off";
  return config;
}

/** Only the clients a rule in this build actually needs; a scan that cannot use them costs nothing. */
export function createClients(): RuleClients {
  const ruleIds = new Set(RULES.map((rule) => rule.id));
  const apiKey = core.getInput("llm-api-key");
  const llm = apiKey
    ? createLlmClient({
        apiKey,
        model: core.getInput("llm-model") || "gpt-4o-mini",
        baseUrl: core.getInput("llm-base-url") || undefined,
      })
    : undefined;

  // Verification runs the repository's own commands in the checkout. It is off unless the workflow
  // says `verify: true`, because it is the one input that executes code from the pull request.
  const verify = (core.getInput("verify") || "").trim().toLowerCase() === "true";
  const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
  const exec = verify
    ? {
        run: (cmd: string, options: { timeoutSec: number }) =>
          runCommand(cmd, { cwd: workspace, timeoutSec: options.timeoutSec, minimalEnv: true }),
      }
    : undefined;

  return {
    ...(llm ? { llm } : {}),
    ...(exec ? { exec } : {}),
    ...(ruleIds.has("DEP-001") ? { osv: createOsvClient({ timeoutMs: 8_000 }) } : {}),
    ...(ruleIds.has("AGT-004") ? { registry: createRegistryClient({ timeoutMs: 8_000 }) } : {}),
  };
}

/** Where the SARIF file goes; empty or `false` turns it off. */
export function resolveSarifPath(input: string): string | undefined {
  const value = input.trim();
  if (value === "" || value.toLowerCase() === "false") return undefined;
  const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
  return isAbsolute(value) ? value : resolve(join(workspace, value));
}

export interface RepoTarget {
  owner: string;
  repo: string;
  /** The checkout, for the full scans that read files rather than a diff. */
  workspace: string;
}

export function readRepo(): RepoTarget {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const [owner, repo] = repository.split("/");
  if (!owner || !repo)
    throw new Error("GITHUB_REPOSITORY is not set; this action must run in a GitHub workflow");
  return { owner, repo, workspace: process.env.GITHUB_WORKSPACE ?? process.cwd() };
}
