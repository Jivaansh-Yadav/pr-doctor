/**
 * HTTP surface. `POST /webhook` verifies the HMAC over the raw body before anything else, then
 * dedupes by delivery id and enqueues. Nothing slow happens inside the 10-second webhook budget.
 */

import { Hono } from "hono";
import {
  createOctokitClient,
  getInstallationOctokit,
  hasWriteAccess,
  postIssueComment,
  type GhClient,
} from "@repo-doctor/github";
import { isSafeName, listRepositories, reportFor, summarizeRepository, REPORT_LIMIT } from "./api.js";
import { checkRateLimit } from "./commands.js";
import { readAppSetup, type Env } from "./env.js";
import { errorMessage, log } from "./log.js";
import { handleQueue } from "./queue.js";
import { createStore, type Store } from "./store.js";
import { verifySignature } from "./verify.js";
import { decide } from "./webhook.js";

const VERSION = "1.0.0"; // x-release-please-version
const DELIVERY_TTL_SECONDS = 24 * 60 * 60;
/** GitHub's largest pull_request payloads are a few hundred KB; anything far past that is abuse. */
const MAX_WEBHOOK_BYTES = 10 * 1024 * 1024;

export interface AppDeps {
  /** Installation-scoped client. Injected so the webhook can be tested without a GitHub App. */
  getClient: (installationId: number) => Promise<GhClient>;
  /** Metadata store. Injected so the public API can be tested without Supabase. */
  getStore: (env: Env) => Store;
}

async function defaultGetClient(env: Env, installationId: number): Promise<GhClient> {
  const octokit = await getInstallationOctokit(readAppSetup(env), installationId);
  return createOctokitClient(octokit);
}

export function createApp(overrides: Partial<AppDeps> = {}) {
  const app = new Hono<{ Bindings: Env }>();
  const getClient = overrides.getClient;
  const getStore = overrides.getStore ?? ((env: Env) => createStore(env));

  /** CORS is limited to the configured dashboard origin; there is no wildcard. */
  const cors = (c: { req: { header: (name: string) => string | undefined }; header: (name: string, value: string) => void }, env: Env) => {
    const allowed = env.DASHBOARD_ORIGIN;
    const origin = c.req.header("origin");
    if (!allowed || !origin) return;
    if (allowed === "*" || origin === allowed) {
      c.header("access-control-allow-origin", allowed === "*" ? "*" : origin);
      c.header("vary", "origin");
      c.header("access-control-allow-methods", "GET, OPTIONS");
      c.header("access-control-allow-headers", "content-type");
    }
  };

  app.get("/healthz", (c) => c.json({ ok: true, version: VERSION }));

  app.post("/webhook", async (c) => {
    // Refuse a huge body before it is buffered: this endpoint is public and unauthenticated until
    // the signature is checked, so the size check has to come first.
    const declared = Number(c.req.header("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) {
      log("warn", "rejected webhook", { reason: "too large", bytes: declared });
      return c.json({ error: "payload too large" }, 413);
    }

    const raw = await c.req.text();
    if (raw.length > MAX_WEBHOOK_BYTES) {
      log("warn", "rejected webhook", { reason: "too large", bytes: raw.length });
      return c.json({ error: "payload too large" }, 413);
    }

    const secret = c.env.GITHUB_WEBHOOK_SECRET ?? "";
    const signature = c.req.header("x-hub-signature-256") ?? null;

    if (!(await verifySignature(secret, raw, signature))) {
      log("warn", "rejected webhook", { reason: "signature", delivery: c.req.header("x-github-delivery") });
      return c.json({ error: "invalid signature" }, 401);
    }

    const event = c.req.header("x-github-event") ?? "";
    const delivery = c.req.header("x-github-delivery") ?? "";
    if (delivery === "") return c.json({ error: "missing X-GitHub-Delivery" }, 400);

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "payload is not valid JSON" }, 400);
    }

    const decision = decide(event, payload, delivery);

    if (decision.kind === "ping") return c.json({ ok: true, pong: true });
    if (decision.kind === "ignored") {
      log("info", "webhook ignored", { event, reason: decision.reason, delivery });
      return c.json({ ok: true, ignored: decision.reason }, 202);
    }
    if (decision.kind === "invalid") {
      log("warn", "webhook payload rejected", { event, reason: decision.reason, delivery });
      return c.json({ error: decision.reason }, 400);
    }

    const dedupeKey = `delivery:${delivery}`;
    if ((await c.env.DEDUPE.get(dedupeKey)) !== null) {
      return c.json({ ok: true, duplicate: true }, 202);
    }

    if (decision.kind === "review") {
      await c.env.REVIEW_QUEUE.send(decision.job);
      await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
      return c.json({ ok: true, queued: "review" }, 202);
    }

    if (decision.kind === "commit") {
      await c.env.REVIEW_QUEUE.send(decision.job);
      await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
      return c.json({ ok: true, queued: "commit" }, 202);
    }

    // Commands and help replies are only for people who can already push to the repository.
    const { job } = decision;
    const actor = decision.kind === "command" ? decision.job.command?.actor : decision.actor;
    if (actor === undefined) return c.json({ ok: true, ignored: "no actor" }, 202);

    let allowed = false;
    try {
      const client = getClient ? await getClient(job.installationId) : await defaultGetClient(c.env, job.installationId);
      allowed = await hasWriteAccess(client, { owner: job.owner, repo: job.repo, username: actor });
    } catch (error) {
      log("error", "could not check command permissions", { error: errorMessage(error), actor });
      return c.json({ error: "permission check failed" }, 500);
    }

    if (!allowed) {
      log("info", "command refused", { actor, repo: `${job.owner}/${job.repo}`, reason: "no write access" });
      return c.json({ ok: true, ignored: "actor cannot write to this repository" }, 202);
    }

    const hourBucket = Math.floor(Date.now() / 3_600_000);
    if (!(await checkRateLimit(c.env.DEDUPE, `command:${actor}:${hourBucket}`, 20))) {
      log("warn", "command rate limited", { actor, repo: `${job.owner}/${job.repo}` });
      return c.json({ ok: true, ignored: "rate limited" }, 202);
    }

    if (decision.kind === "reply") {
      const client = getClient ? await getClient(job.installationId) : await defaultGetClient(c.env, job.installationId);
      await postIssueComment(client, {
        owner: job.owner,
        repo: job.repo,
        pullNumber: job.pullNumber,
        body: decision.body,
      });
      await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
      return c.json({ ok: true, replied: true }, 202);
    }

    await c.env.REVIEW_QUEUE.send(decision.job);
    await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
    return c.json({ ok: true, queued: "command" }, 202);
  });

  app.options("/api/public/*", (c) => {
    cors(c, c.env);
    return c.body(null, 204);
  });

  app.get("/api/public/repos", async (c) => {
    cors(c, c.env);
    const store = getStore(c.env);
    const repositories = await store.listPublicRepositories();
    // One query per repository, bounded by LIST_LIMIT. Ten repositories is ten cheap indexed reads;
    // the alternative is a second round trip per row from the browser, which is worse.
    const [latest, scans] = await Promise.all([
      new Map(
        await Promise.all(
          repositories.slice(0, 100).map(
            async (repository) => [repository.id, await store.getLatestReview(repository.id)] as const,
          ),
        ),
      ),
      new Map(
        await Promise.all(
          repositories.slice(0, 100).map(
            async (repository) => [repository.id, await store.getLatestScan(repository.id)] as const,
          ),
        ),
      ),
    ]);
    c.header("cache-control", "public, max-age=60");
    return c.json({ repositories: listRepositories(repositories, latest, scans) });
  });

  app.get("/api/public/repos/:owner/:repo", async (c) => {
    cors(c, c.env);
    const owner = c.req.param("owner");
    const name = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(name)) return c.json({ error: "not found" }, 404);

    const store = getStore(c.env);
    const repository = await store.findRepository(`${owner}/${name}`);
    // Unknown and private repositories are indistinguishable from the outside.
    if (repository === null || !repository.isPublic) return c.json({ error: "not found" }, 404);

    const reviews = await store.listReviews(repository.id, 30);
    c.header("cache-control", "public, max-age=60");
    return c.json(summarizeRepository(repository, reviews));
  });

  /** The full ledger for one repository: every stored review carries its commit and its findings. */
  app.get("/api/public/repos/:owner/:repo/report", async (c) => {
    cors(c, c.env);
    const owner = c.req.param("owner");
    const name = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(name)) return c.json({ error: "not found" }, 404);

    const store = getStore(c.env);
    const repository = await store.findRepository(`${owner}/${name}`);
    // Unknown and private repositories are indistinguishable from the outside.
    if (repository === null || !repository.isPublic) return c.json({ error: "not found" }, 404);

    const reviews = await store.listReviews(repository.id, REPORT_LIMIT);
    c.header("cache-control", "public, max-age=60");
    return c.json(reportFor(repository, reviews, new Date().toISOString()));
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));

  app.onError((error, c) => {
    log("error", "unhandled error", { path: new URL(c.req.url).pathname, error: errorMessage(error) });
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}

export const app = createApp();

export default {
  fetch: app.fetch,
  queue: handleQueue,
};
