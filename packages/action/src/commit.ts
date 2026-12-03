/**
 * The commit pass in an Action: one push, one check run on the pushed commit.
 *
 * The diff is a compare, not a merge of the payload's commits — GitHub truncates that list at 20, so
 * merging it would silently review part of a big push. Finer-grained attribution is the App's job;
 * a check run only needs the file set, so this trades commit-level provenance for a handful of API
 * calls.
 */

import * as core from "@actions/core";
import {
  describeConfig,
  detectAgent,
  failOnFor,
  loadConfig,
  mergeFileDiffs,
  parseBaselineOrNull,
  runPass,
  viewFromDiffFiles,
  type Config,
  type DiffFile,
  type RuleClients,
} from "@repo-doctor/core";
import {
  getCommitDetail,
  getCompare,
  getFileAtRef,
  type CommitSummary,
  type GhClient,
} from "@repo-doctor/github";
import { RULES } from "@repo-doctor/rules";
import type { EventDecision } from "./events.js";
import { publishReport } from "./publish.js";

type CommitEvent = Extract<EventDecision, { kind: "commit" }>;

export interface CommitTarget {
  client: GhClient;
  owner: string;
  repo: string;
  event: CommitEvent;
  config: Config;
  configWarnings: string[];
  clients: RuleClients;
}

export interface CommitDiff {
  files: DiffFile[];
  notes: string[];
}

/** The compare that covers the whole push, falling back to the commits when it cannot be read. */
export async function resolveCommitDiff(
  client: GhClient,
  args: {
    owner: string;
    repo: string;
    before: string | null;
    after: string;
    commits: readonly string[];
  },
): Promise<CommitDiff & { base: string | null; parentOfOldest: string | null }> {
  const notes: string[] = [];

  let base = args.before;
  let parentOfOldest: string | null = null;
  if (base === null && args.commits.length > 0) {
    const oldest = await getCommitDetail(client, { owner: args.owner, repo: args.repo, sha: args.commits[0] as string });
    parentOfOldest = oldest.commit.parents[0] ?? null;
    base = parentOfOldest;
  }

  if (base !== null) {
    const compared = await getCompare(client, { owner: args.owner, repo: args.repo, before: base, after: args.after });
    notes.push(...compared.notes);
    if (compared.files.length > 0) return { files: compared.files, notes, base, parentOfOldest };
  }

  if (args.commits.length === 0) {
    notes.push("No commits were reported for this push and no diff could be read.");
    return { files: [], notes, base, parentOfOldest };
  }

  notes.push(
    "The pushed commits were used as the diff: the branch starts at a root commit, or the compare could not be read.",
  );
  const details = [];
  for (const sha of args.commits.slice(0, 20)) {
    details.push(await getCommitDetail(client, { owner: args.owner, repo: args.repo, sha }));
  }
  for (const detail of details) notes.push(...detail.notes);
  return { files: mergeFileDiffs(details.map((detail) => detail.files)), notes, base, parentOfOldest };
}

/**
 * The ref whose committed state decides the rules: the commit before the push, else the default
 * branch. Never the pushed ref — a push must not be able to loosen the rules that judge it.
 */
export async function loadCommitConfig(
  client: GhClient,
  args: { owner: string; repo: string; before: string | null; defaultBranch: string | null },
): Promise<{ config: Config; warnings: string[]; notes: string[] }> {
  const notes: string[] = [];
  const ref = args.before ?? args.defaultBranch;

  if (ref === null) {
    const parsed = await loadConfig(async () => null);
    notes.push("No previous commit and no default branch was reported: the default configuration was used.");
    return { config: parsed.config, warnings: [...parsed.warnings, ...notes], notes };
  }
  if (args.before === null) {
    notes.push(`New branch: \`.repo-doctor.yml\` was read from \`${args.defaultBranch}\`, not from the branch itself.`);
  }

  const parsed = await loadConfig((path) => getFileAtRef(client, { owner: args.owner, repo: args.repo, path, ref }));
  for (const warning of parsed.warnings) core.warning(warning);
  core.info(describeConfig(parsed.config));
  return { config: parsed.config, warnings: [...parsed.warnings, ...notes], notes };
}

export async function runCommitPass(target: CommitTarget): Promise<void> {
  const { client, owner, repo, event, config } = target;
  const resolved = await resolveCommitDiff(client, {
    owner,
    repo,
    before: event.before,
    after: event.after,
    commits: event.commits,
  });

  const notes = [...resolved.notes];
  if (event.forced) {
    notes.push("This push rewrote history; the diff is the new range, not what the old commits said.");
  }

  let baseline = null;
  const baselineRef = event.before ?? event.defaultBranch;
  if (baselineRef !== null) {
    try {
      baseline = parseBaselineOrNull(
        await getFileAtRef(client, { owner, repo, path: config.baseline, ref: baselineRef }),
      );
    } catch (error) {
      notes.push(
        `\`${config.baseline}\` could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } else {
    notes.push("No baseline could be read, so every finding in the diff counts.");
  }

  const head = await headCommit(client, { owner, repo, sha: event.after });
  const agent = detectAgent(
    { branch: event.branch, author: head?.author ?? null, committer: head?.committer ?? null, message: head?.message ?? "" },
    config.agents.detect,
  );

  const pass = await runPass({
    pass: "commit",
    view: viewFromDiffFiles(resolved.files),
    config,
    rules: RULES,
    clients: target.clients,
    baseline,
    agentAuthored: agent.agentAuthored,
  });

  if (agent.agentAuthored) {
    notes.push(`This push is attributed to a coding agent (${agent.reasons.join("; ")}).`);
  }

  await publishReport({
    client,
    owner,
    repo,
    pass: "commit",
    headSha: event.after,
    result: pass,
    gate: failOnFor(config, "commit"),
    notes: [...target.configWarnings, ...notes],
  });
}

/** The pushed commit, for the agent signal. A missing detail only costs the signal, never the pass. */
async function headCommit(
  client: GhClient,
  args: { owner: string; repo: string; sha: string },
): Promise<CommitSummary | null> {
  try {
    const detail = await getCommitDetail(client, args);
    return detail.commit;
  } catch (error) {
    core.info(`repo-doctor: the pushed commit could not be read for the agent signal: ${String(error)}`);
    return null;
  }
}
