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
  type PassResult,
  type RuleClients,
} from "@repo-doctor/core";
import { fsView, scanFiles } from "@repo-doctor/node";
import { RULES } from "@repo-doctor/rules";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GhClient } from "@repo-doctor/github";
import { publishHealth } from "./health.js";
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
): Promise<{
  config: Config;
  warnings: string[];
  baseline: ReturnType<typeof parseBaselineOrNull>;
}> {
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

export interface ScanOutcome {
  result: PassResult;
  /** Everything the check summary has to mention: config warnings, unreadable files, report notes. */
  notes: string[];
}

export async function runScanPass(
  target: ScanTarget & { baseline: ReturnType<typeof parseBaselineOrNull> },
): Promise<ScanOutcome> {
  const { workspace, config } = target;

  const scan = await scanFiles(workspace, { includeUntracked: false });
  const view = await fsView({ root: workspace, files: scan, allowExec: false });
  core.info("repo-doctor: scanning " + scan.length + " file(s) in " + workspace);

  const result = await runPass({
    pass: target.pass,
    view: view.view,
    config,
    rules: RULES,
    clients: target.clients,
    baseline: target.baseline,
  });

  const notes = [...target.configWarnings, ...view.notes];
  const url = runUrl();
  const health = await publishHealth({
    client: target.client,
    owner: target.owner,
    repo: target.repo,
    result,
    notes,
    headSha: target.headSha,
    openIssue: config.passes.scheduled.openIssue,
    badge: config.passes.scheduled.badge,
    ...(url === undefined ? {} : { runUrl: url }),
  });

  const allNotes = [...notes, ...health];
  // The check is published last: the report and the badge can add notes, and a note nobody reads is
  // not worth collecting.
  await publishReport({
    client: target.client,
    owner: target.owner,
    repo: target.repo,
    pass: target.pass,
    headSha: target.headSha,
    result,
    gate: failOnFor(config, target.pass),
    notes: allNotes,
    title:
      result.fresh.length === 0
        ? "repo-doctor found nothing"
        : "repo-doctor found " +
          result.fresh.length +
          " issue" +
          (result.fresh.length === 1 ? "" : "s") +
          " in the repository",
  });

  return { result, notes: allNotes };
}

/** The run's own URL, when the workflow exposes it, so the report links to its log. */
function runUrl(): string | undefined {
  const server = process.env.GITHUB_SERVER_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  if (!server || !repo || !runId) return undefined;
  return server + "/" + repo + "/actions/runs/" + runId;
}
