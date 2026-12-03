/**
 * The pull request pass in an Action: the same review the App posts, with the job as the host.
 *
 * Config and baseline come from the base ref, not from the pull request's own files — a change must
 * not be able to loosen the rules it is checked by.
 */

import * as core from "@actions/core";
import {
  describeConfig,
  failOnFor,
  loadConfig,
  parseBaselineOrNull,
  renderReviewBody,
  runPass,
  toReviewComments,
  viewFromDiffFiles,
  type Config,
  type RuleClients,
} from "@repo-doctor/core";
import {
  getFileAtRef,
  getPullRequest,
  listPullFiles,
  publishReview,
  type GhClient,
  type PullSummary,
} from "@repo-doctor/github";
import { RULES } from "@repo-doctor/rules";
import { publishReport } from "./publish.js";

export interface PrTarget {
  client: GhClient;
  owner: string;
  repo: string;
  number: number;
  pull: PullSummary;
  config: Config;
  configWarnings: string[];
  clients: RuleClients;
}

export async function runPrPass(target: PrTarget): Promise<void> {
  const { client, owner, repo, number, config, pull } = target;
  const ref = { owner, repo, pullNumber: number };

  const { files, notes: fileNotes } = await listPullFiles(client, ref);

  let baseline = null;
  const baselineNotes: string[] = [];
  try {
    baseline = parseBaselineOrNull(
      await getFileAtRef(client, { owner, repo, path: config.baseline, ref: pull.baseRef }),
    );
  } catch (error) {
    baselineNotes.push(
      `\`${config.baseline}\` could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const pass = await runPass({
    pass: "pr",
    view: viewFromDiffFiles(files),
    config,
    rules: RULES,
    clients: target.clients,
    baseline,
  });

  // The review goes first so anything it could not do shows up in the check summary.
  const reviewNotes: string[] = [];
  try {
    const review = await publishReview(client, {
      ...ref,
      commitId: pull.headSha,
      body: renderReviewBody({
        score: pass.score,
        conclusion: pass.conclusion,
        findings: pass.fresh,
        notes: [...target.configWarnings, ...fileNotes, ...baselineNotes, ...pass.notes],
        commands: false,
      }),
      comments: toReviewComments(pass.fresh, undefined, { commands: false }),
      files,
    });
    reviewNotes.push(...review.notes);
  } catch (error) {
    reviewNotes.push(`Review comments could not be posted: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const note of reviewNotes) core.info(`repo-doctor note: ${note}`);

  await publishReport({
    client,
    owner,
    repo,
    pass: "pr",
    headSha: pull.headSha,
    result: pass,
    gate: failOnFor(config, "pr"),
    notes: [...target.configWarnings, ...fileNotes, ...baselineNotes, ...reviewNotes],
  });
}

/**
 * Reads the pull request, then its config from the base ref. One call each: the summary the config
 * load already has is the summary the pass reports on.
 */
export async function loadPrConfig(
  client: GhClient,
  owner: string,
  repo: string,
  number: number,
): Promise<{ config: Config; warnings: string[]; pull: PullSummary }> {
  const pull = await getPullRequest(client, { owner, repo, pullNumber: number });
  if (pull === null) throw new Error(`pull request ${owner}/${repo}#${number} could not be read`);

  const parsed = await loadConfig((path) => getFileAtRef(client, { owner, repo, path, ref: pull.baseRef }));
  for (const warning of parsed.warnings) core.warning(warning);
  core.info(describeConfig(parsed.config));
  return { config: parsed.config, warnings: parsed.warnings, pull };
}
