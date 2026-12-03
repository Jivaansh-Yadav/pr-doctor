/** Queue consumer: one job per review or command, with a bounded retry and a dead-letter queue. */

import { createLlmClient, createOsvClient, createRegistryClient } from "@repo-doctor/core";
import {
  createOctokitClient,
  getInstallationOctokit,
  withRetry,
  type GhClient,
} from "@repo-doctor/github";
import { handleCommand } from "./commands.js";
import { readAppSetup, type Env } from "./env.js";
import type { QueueJob } from "./jobs.js";
import { errorMessage, log } from "./log.js";
import { reviewPush } from "./commit-pass.js";
import { explainFinding, reviewPullRequest, type ReviewDeps } from "./review.js";
import { createStore, type Store } from "./store.js";

export function buildDeps(env: Env, client: GhClient, store: Store): ReviewDeps {
  const llm = env.LLM_API_KEY
    ? createLlmClient({
        apiKey: env.LLM_API_KEY,
        model: env.LLM_MODEL ?? "gpt-4o-mini",
        ...(env.LLM_BASE_URL ? { baseUrl: env.LLM_BASE_URL } : {}),
      })
    : undefined;

  const osv = createOsvClient(
    env.OSV_ENDPOINT ? { endpoint: env.OSV_ENDPOINT, timeoutMs: 8_000 } : { timeoutMs: 8_000 },
  );

  const registry = createRegistryClient(
    env.NPM_ENDPOINT ? { endpoint: env.NPM_ENDPOINT, timeoutMs: 8_000 } : { timeoutMs: 8_000 },
  );

  return {
    client,
    store,
    ...(llm ? { llm } : {}),
    osv,
    registry,
    ...(env.ANALYTICS ? { analytics: env.ANALYTICS } : {}),
  };
}

export async function handleQueue(batch: MessageBatch<QueueJob>, env: Env): Promise<void> {
  const store = createStore(env);

  for (const message of batch.messages) {
    const job = message.body;
    try {
      const octokit = await getInstallationOctokit(readAppSetup(env), job.installationId);
      const client = withRetry(createOctokitClient(octokit));
      const deps = buildDeps(env, client, store);

      if (job.kind === "push") {
        await reviewPush(deps, job);
      } else if (job.command) {
        await handleCommand(
          {
            client,
            store,
            enqueue: async (next) => {
              await env.REVIEW_QUEUE.send(next);
            },
            explain: (id) => explainFinding(deps, job, id),
          },
          job,
        );
      } else {
        await reviewPullRequest(deps, job);
      }

      message.ack();
    } catch (error) {
      log("error", "queue job failed", {
        repo: `${job.owner}/${job.repo}`,
        pr: job.kind === "push" ? undefined : job.pullNumber,
        ref: job.kind === "push" ? job.ref : undefined,
        trigger: job.kind === "push" ? "push" : job.trigger,
        delivery: job.deliveryId,
        error: errorMessage(error),
        attempts: message.attempts,
      });
      message.retry();
    }
  }
}
