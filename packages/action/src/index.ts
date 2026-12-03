/**
 * The GitHub Action: same analyzers, same renderers, different host.
 *
 * One entry point, three passes. `pass: auto` maps the event (push → commit, pull_request → pr,
 * schedule/workflow_dispatch → scan) so a workflow written once reviews all three correctly; an
 * explicit `pass` overrides it. There is no queue and no database — the check run and the review are
 * the whole output, and `fail-on` becomes the job's exit code.
 */

import * as core from "@actions/core";
import { createOctokitClient, createOctokitClientFrom } from "@repo-doctor/github";
import { runCommitPass, loadCommitConfig } from "./commit.js";
import { decideEvent } from "./events.js";
import { applyInputs, createClients, readEventPayload, readPassInput, readRepo } from "./inputs.js";
import { runPrPass, loadPrConfig } from "./pr.js";
import { publishSkip } from "./publish.js";
import { runScanPass, loadScanConfig } from "./scan.js";

async function main(): Promise<void> {
  const token = core.getInput("github-token", { required: true });
  const target = readRepo();
  const client = createOctokitClient(createOctokitClientFrom(token));

  const requested = readPassInput();
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const decision = decideEvent(eventName, readEventPayload(), requested);

  if (decision.kind === "skip") return publishSkip(decision.reason);
  core.info(`repo-doctor: ${eventName} event, running the ${decision.kind} pass`);

  const clients = createClients();

  if (decision.kind === "pr") {
    const { config, warnings, pull } = await loadPrConfig(client, target.owner, target.repo, decision.number);
    await runPrPass({
      client,
      owner: target.owner,
      repo: target.repo,
      number: decision.number,
      pull,
      config: applyInputs(config, warnings),
      configWarnings: warnings,
      clients,
    });
    return;
  }

  if (decision.kind === "commit") {
    const loaded = await loadCommitConfig(client, {
      owner: target.owner,
      repo: target.repo,
      before: decision.before,
      defaultBranch: decision.defaultBranch,
    });
    const warnings: string[] = [];
    await runCommitPass({
      client,
      owner: target.owner,
      repo: target.repo,
      event: decision,
      config: applyInputs(loaded.config, warnings),
      configWarnings: [...loaded.warnings, ...warnings],
      clients,
    });
    return;
  }

  const headSha = process.env.GITHUB_SHA;
  if (!headSha) throw new Error("GITHUB_SHA is not set; a check run must be attached to a commit");
  const loaded = await loadScanConfig(target.workspace);
  const warnings: string[] = [];
  const config = applyInputs(loaded.config, warnings);
  await runScanPass({
    client,
    owner: target.owner,
    repo: target.repo,
    workspace: target.workspace,
    pass: decision.pass,
    headSha,
    config,
    configWarnings: [...loaded.warnings, ...warnings],
    clients,
    baseline: loaded.baseline,
  });
}

main().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
