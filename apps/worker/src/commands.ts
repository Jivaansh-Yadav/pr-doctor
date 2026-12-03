/**
 * Slash commands. State changes (rerun, ignore) are authorized against push access in the webhook;
 * by the time we get here the actor is known to be a maintainer.
 */

import { isFindingId } from "@repo-doctor/core";
import { postIssueComment, type GhClient } from "@repo-doctor/github";
import type { CommandName, ReviewJob } from "./jobs.js";
import type { Store } from "./store.js";

export interface CommandInvocation {
  name: CommandName | "help";
  argument?: string;
}

export const HELP_TEXT = `**repo-doctor commands**

- \`/repodoctor rerun\` — review the latest commit again
- \`/repodoctor explain <finding-id>\` — what a finding means and how to fix it
- \`/repodoctor ignore <finding-id>\` — stop reporting that finding in this repository

\`/prdoctor\` still works as an alias. Finding ids are in the check summary and in each inline comment.`;

/** Only the first non-empty line counts, and it must start with `/repodoctor`; `/prdoctor` is the
 *  alias kept for existing comments. */
export function parseCommand(body: string): CommandInvocation | null {
  const firstLine = body.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const match = /^\s*\/repo-?doctor\b(.*)$/i.exec(firstLine) ?? /^\s*\/prdoctor\b(.*)$/i.exec(firstLine);
  if (match === null) return null;

  const rest = (match[1] ?? "").trim();
  if (rest.length === 0) return { name: "help" };

  const [word = "", ...tail] = rest.split(/\s+/);
  const name = word.toLowerCase();
  const argument = tail.join(" ").trim() || undefined;

  if (name === "rerun") return { name: "rerun" };
  if (name === "explain" || name === "ignore") {
    return argument === undefined ? { name: "help" } : { name, argument };
  }
  if (name === "help") return { name: "help" };
  // Unknown subcommand: echo it back so the reply can say what was not understood.
  return { name: "help", argument: rest };
}

export interface CommandDeps {
  client: GhClient;
  store: Store;
  enqueue: (job: ReviewJob) => Promise<void>;
  /** Re-runs analyzers and describes a finding. Kept injected so this module stays I/O-light. */
  explain: (findingId: string) => Promise<string>;
}

async function reply(deps: CommandDeps, job: ReviewJob, body: string): Promise<void> {
  await postIssueComment(deps.client, {
    owner: job.owner,
    repo: job.repo,
    pullNumber: job.pullNumber,
    body,
  });
}

export async function handleCommand(deps: CommandDeps, job: ReviewJob): Promise<void> {
  const command = job.command;
  if (command === undefined) return;

  const argument = command.argument?.trim();

  if (command.name === "rerun") {
    await deps.enqueue({ ...job, trigger: "rerun", command: undefined });
    await reply(deps, job, "Re-running the review on the latest commit. The check and the review will update in a moment.");
    return;
  }

  if (command.name === "explain") {
    if (argument === undefined || !isFindingId(argument)) {
      await reply(deps, job, `That does not look like a finding id.\n\n${HELP_TEXT}`);
      return;
    }
    await reply(deps, job, await deps.explain(argument));
    return;
  }

  if (argument === undefined || !isFindingId(argument)) {
    await reply(deps, job, `That does not look like a finding id.\n\n${HELP_TEXT}`);
    return;
  }

  await deps.store.addIgnore(job.repositoryId, argument, command.actor);
  await reply(
    deps,
    job,
    `Finding \`${argument}\` is now ignored in **${job.owner}/${job.repo}**. It will not be reported again by the Worker.`,
  );
}

/** KV counter per actor per hour. Approximate on purpose: it only needs to stop runaway loops. */
export async function checkRateLimit(
  kv: KVNamespace,
  key: string,
  limit: number,
  windowSeconds = 3600,
): Promise<boolean> {
  const current = Number((await kv.get(key)) ?? "0");
  if (Number.isFinite(current) && current >= limit) return false;
  await kv.put(key, String((Number.isFinite(current) ? current : 0) + 1), {
    expirationTtl: windowSeconds,
  });
  return true;
}
