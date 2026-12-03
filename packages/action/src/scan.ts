/**
 * The scan in an Action: the checkout on disk is the whole repository, so this is a full scan.
 *
 * The scheduled pass reads files and reports what it finds, but never edits them — a job that
 * rewrites its own checkout and exits has changed nothing anyone can commit.
 */

import * as core from "@actions/core";
import {
  describeConfig,
  failOnFor,
  loadConfig,
  parseBaselineOrNull,
  runPass,
  type Config,
  type RuleClients,
} from "@repo-doctor/core";
import { fsView, scanFiles } from "@repo-doctor/node";
import { RULES } from "@repo-doctor/rules";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GhClient } from "@repo-doctor/github";
import { publishReport } from "./publish.js";

export interface ScanTarget {
  client: GhClient;
  owner: string;
  repo: string;
  workspace: string;
  pass: "scheduled" | "manual";
  headSha: string;
  config: Config;
  configWarnings: string[];
  clients: RuleClients;
}

/** The scanned checkout's config, plus a baseline if one is committed. */
export async function loadScanConfig(
  workspace: string,
): Promise<{ config: Config; warnings: string[]; baseline: ReturnType<typeof parseBaselineOrNull> }> {
  const read = async (path: string): Promise<string | null> => {
    try {
      return readFileSync(join(workspace, path), "utf8");
    } catch {
      return null;
    }
  };

  const parsed = await loadConfig(read);
  for (const warning of parsed.warnings) core.warning(warning);
  core.info(describeConfig(parsed.config));

  const baseline = parseBaselineOrNull(await read(parsed.config.baseline));
  return { config: parsed.config, warnings: parsed.warnings, baseline };
}

export async function runScanPass(target: ScanTarget & { baseline: ReturnType<typeof parseBaselineOrNull> }): Promise<void> {
  const { workspace, config } = target;

  const scan = await scanFiles(workspace, { includeUntracked: false });
  const view = await fsView({ root: workspace, files: scan, allowExec: false });
  core.info(`repo-doctor: scanning ${scan.length} file(s) in ${workspace}`);

  const pass = await runPass({
    pass: target.pass,
    view: view.view,
    config,
    rules: RULES,
    clients: target.clients,
    baseline: target.baseline,
  });

  await publishReport({
    client: target.client,
    owner: target.owner,
    repo: target.repo,
    pass: target.pass,
    headSha: target.headSha,
    result: pass,
    gate: failOnFor(config, target.pass),
    notes: [...target.configWarnings, ...view.notes],
    title:
      pass.fresh.length === 0
        ? "repo-doctor found nothing"
        : `repo-doctor found ${pass.fresh.length} issue${pass.fresh.length === 1 ? "" : "s"} in the repository`,
  });
}
