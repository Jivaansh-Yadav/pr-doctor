/**
 * Webhook routing. Pure: it turns a verified payload into a decision, with no I/O, so every branch is
 * unit-testable without a Worker or a network.
 */

import { z } from "zod";
import type { PushJob, ReviewJob, ReviewTrigger } from "./jobs.js";
import { decidePush } from "./push.js";
import { HELP_TEXT, parseCommand } from "./commands.js";

const repositorySchema = z
  .object({
    id: z.number(),
    full_name: z.string(),
    name: z.string(),
    private: z.boolean().optional(),
    owner: z.object({ login: z.string() }).passthrough(),
  })
  .passthrough();

const installationSchema = z.object({ id: z.number() }).passthrough();
const accountSchema = z.object({ login: z.string(), type: z.string() }).passthrough();

const pullRequestEventSchema = z
  .object({
    action: z.string(),
    repository: repositorySchema,
    installation: installationSchema,
    pull_request: z
      .object({
        number: z.number(),
        draft: z.boolean().optional(),
        head: z.object({ sha: z.string() }).passthrough(),
        base: z.object({ ref: z.string() }).passthrough(),
      })
      .passthrough(),
    sender: accountSchema,
  })
  .passthrough();

const issueCommentEventSchema = z
  .object({
    action: z.string(),
    repository: repositorySchema,
    installation: installationSchema,
    issue: z
      .object({ number: z.number(), pull_request: z.object({}).passthrough().optional() })
      .passthrough(),
    comment: z.object({ id: z.number(), body: z.string(), user: accountSchema }).passthrough(),
    sender: accountSchema,
  })
  .passthrough();

const TRIGGERS: Record<string, ReviewTrigger> = {
  opened: "opened",
  synchronize: "synchronize",
  reopened: "reopened",
  ready_for_review: "ready_for_review",
};

export type WebhookDecision =
  | { kind: "ping" }
  | { kind: "ignored"; reason: string }
  | { kind: "review"; job: ReviewJob }
  | { kind: "commit"; job: PushJob }
  | { kind: "command"; job: ReviewJob }
  | { kind: "reply"; job: ReviewJob; actor: string; body: string }
  | { kind: "invalid"; reason: string };

function isBot(account: { login: string; type: string }): boolean {
  return account.type === "Bot" || account.login.endsWith("[bot]");
}

function baseJob(
  repository: z.infer<typeof repositorySchema>,
  installationId: number,
  pullNumber: number,
  deliveryId: string,
): ReviewJob {
  return {
    installationId,
    repositoryId: repository.id,
    owner: repository.owner.login,
    repo: repository.name,
    pullNumber,
    trigger: "opened",
    deliveryId,
  };
}

export function decide(event: string, payload: unknown, deliveryId: string): WebhookDecision {
  if (event === "ping") return { kind: "ping" };
  if (event === "pull_request") return decidePullRequest(payload, deliveryId);
  if (event === "push") return decidePush(payload, deliveryId);
  if (event === "issue_comment") return decideIssueComment(payload, deliveryId);
  return { kind: "ignored", reason: `event ${event || "(none)"} is not handled` };
}

function decidePullRequest(payload: unknown, deliveryId: string): WebhookDecision {
  const parsed = pullRequestEventSchema.safeParse(payload);
  if (!parsed.success) return { kind: "invalid", reason: "pull_request payload did not match the schema" };

  const data = parsed.data;
  const trigger = TRIGGERS[data.action];
  if (trigger === undefined) return { kind: "ignored", reason: `pull_request.${data.action} is not handled` };
  if (isBot(data.sender)) return { kind: "ignored", reason: "sender is a bot" };
  if (data.pull_request.draft === true && trigger !== "ready_for_review") {
    return { kind: "ignored", reason: "pull request is a draft" };
  }

  const id = data.installation.id;
  return {
    kind: "review",
    job: {
      ...baseJob(data.repository, id, data.pull_request.number, deliveryId),
      trigger,
    },
  };
}

function decideIssueComment(payload: unknown, deliveryId: string): WebhookDecision {
  const parsed = issueCommentEventSchema.safeParse(payload);
  if (!parsed.success) return { kind: "invalid", reason: "issue_comment payload did not match the schema" };

  const data = parsed.data;
  if (data.action !== "created") return { kind: "ignored", reason: `issue_comment.${data.action} is not handled` };
  if (data.issue.pull_request === undefined) return { kind: "ignored", reason: "comment is not on a pull request" };
  if (isBot(data.sender)) return { kind: "ignored", reason: "sender is a bot" };

  const command = parseCommand(data.comment.body);
  if (command === null) return { kind: "ignored", reason: "comment is not a repo-doctor command" };

  const job = baseJob(data.repository, data.installation.id, data.issue.number, deliveryId);

  if (command.name === "help") {
    const body =
      command.argument === undefined
        ? HELP_TEXT
        : `Unknown command \`${command.argument.slice(0, 40)}\`.\n\n${HELP_TEXT}`;
    return { kind: "reply", job, actor: data.sender.login, body };
  }

  return {
    kind: "command",
    job: {
      ...job,
      trigger: "command",
      command: {
        name: command.name,
        ...(command.argument === undefined ? {} : { argument: command.argument }),
        actor: data.sender.login,
        commentId: data.comment.id,
      },
    },
  };
}
