import { describe, expect, it } from "vitest";
import type { GhClient, GhResponse } from "@repo-doctor/github";
import { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";
import type { ReviewJob } from "../src/jobs.js";
import { signBody, verifySignature } from "../src/verify.js";
import { decide } from "../src/webhook.js";

const SECRET = "test-webhook-secret";

function fakeKv() {
  const map = new Map<string, string>();
  return {
    map,
    kv: {
      get: async (key: string) => map.get(key) ?? null,
      put: async (key: string, value: string) => void map.set(key, value),
      delete: async (key: string) => void map.delete(key),
    } as unknown as KVNamespace,
  };
}

function testEnv() {
  const { kv, map } = fakeKv();
  const sent: ReviewJob[] = [];
  const env = {
    GITHUB_APP_ID: "1",
    GITHUB_PRIVATE_KEY: "key",
    GITHUB_WEBHOOK_SECRET: SECRET,
    DEDUPE: kv,
    REVIEW_QUEUE: {
      send: async (job: ReviewJob) => {
        sent.push(job);
        return {} as never;
      },
    } as unknown as Queue<ReviewJob>,
  } as Env;
  return { env, sent, map };
}

function fakeClient(permission = "write"): GhClient {
  return {
    async request<T>(): Promise<GhResponse<T>> {
      return { status: 200, data: { permission } as T, headers: {} };
    },
  };
}

const repository = {
  id: 42,
  full_name: "acme/api",
  name: "api",
  private: false,
  owner: { login: "acme" },
};

const pullRequestPayload = (action: string, over: Record<string, unknown> = {}) => ({
  action,
  repository,
  installation: { id: 7 },
  pull_request: { number: 12, draft: false, head: { sha: "abc" }, base: { ref: "main" } },
  sender: { login: "octocat", type: "User" },
  ...over,
});

const commentPayload = (body: string, over: Record<string, unknown> = {}) => ({
  action: "created",
  repository,
  installation: { id: 7 },
  issue: { number: 12, pull_request: { url: "x" } },
  comment: { id: 99, body, user: { login: "octocat", type: "User" } },
  sender: { login: "octocat", type: "User" },
  ...over,
});

async function post(body: unknown, event: string, delivery = "d-1", secret = SECRET) {
  const raw = JSON.stringify(body);
  const signature = await signBody(secret, raw);
  return createApp({ getClient: async () => fakeClient() }).fetch(
    new Request("http://worker.test/webhook", {
      method: "POST",
      body: raw,
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": delivery,
        "x-hub-signature-256": signature,
      },
    }),
    testEnv().env,
  );
}

describe("verifySignature", () => {
  it("accepts the signature GitHub sends", async () => {
    const body = '{"hello":"world"}';
    expect(await verifySignature(SECRET, body, await signBody(SECRET, body))).toBe(true);
  });

  it("rejects a tampered body, a wrong secret and a missing header", async () => {
    const body = '{"hello":"world"}';
    const signature = await signBody(SECRET, body);
    expect(await verifySignature(SECRET, `${body} `, signature)).toBe(false);
    expect(await verifySignature("other-secret", body, signature)).toBe(false);
    expect(await verifySignature(SECRET, body, null)).toBe(false);
    expect(await verifySignature("", body, signature)).toBe(false);
  });

  it("rejects a malformed header without throwing", async () => {
    expect(await verifySignature(SECRET, "body", "sha256=zzzz")).toBe(false);
    expect(await verifySignature(SECRET, "body", "")).toBe(false);
  });
});

describe("decide", () => {
  it("queues a review for the events we care about", () => {
    const decision = decide("pull_request", pullRequestPayload("opened"), "d-1");
    expect(decision).toEqual({
      kind: "review",
      job: {
        installationId: 7,
        repositoryId: 42,
        owner: "acme",
        repo: "api",
        pullNumber: 12,
        trigger: "opened",
        deliveryId: "d-1",
      },
    });
    expect(decide("pull_request", pullRequestPayload("synchronize"), "d").kind).toBe("review");
    expect(decide("pull_request", pullRequestPayload("reopened"), "d").kind).toBe("review");
  });

  it("skips drafts until they are marked ready", () => {
    const draft = pullRequestPayload("opened", {
      pull_request: { number: 12, draft: true, head: { sha: "abc" }, base: { ref: "main" } },
    });
    expect(decide("pull_request", draft, "d")).toEqual({ kind: "ignored", reason: "pull request is a draft" });

    const ready = pullRequestPayload("ready_for_review", {
      pull_request: { number: 12, draft: true, head: { sha: "abc" }, base: { ref: "main" } },
    });
    expect(decide("pull_request", ready, "d").kind).toBe("review");
  });

  it("never reacts to bots or to events it does not handle", () => {
    const bot = pullRequestPayload("opened", { sender: { login: "dependabot[bot]", type: "Bot" } });
    expect(decide("pull_request", bot, "d")).toEqual({ kind: "ignored", reason: "sender is a bot" });
    expect(decide("pull_request", pullRequestPayload("labeled"), "d").kind).toBe("ignored");
    expect(decide("issues", {}, "d").kind).toBe("ignored");
    expect(decide("", {}, "d").kind).toBe("ignored");
  });

  it("rejects payloads that do not match the schema", () => {
    expect(decide("pull_request", { action: "opened" }, "d")).toEqual({
      kind: "invalid",
      reason: "pull_request payload did not match the schema",
    });
  });

  it("parses slash commands on pull requests", () => {
    const decision = decide("issue_comment", commentPayload("/repodoctor rerun"), "d");
    expect(decision).toMatchObject({
      kind: "command",
      job: { trigger: "command", command: { name: "rerun", actor: "octocat" } },
    });

    const explain = decide("issue_comment", commentPayload("/repodoctor explain 0123456789abcdef"), "d");
    expect(explain).toMatchObject({ kind: "command", job: { command: { name: "explain", argument: "0123456789abcdef" } } });
  });

  it("answers help and unknown commands with the help text", () => {
    const help = decide("issue_comment", commentPayload("/repodoctor"), "d");
    expect(help.kind).toBe("reply");
    if (help.kind === "reply") expect(help.body).toContain("repo-doctor commands");

    const unknown = decide("issue_comment", commentPayload("/repodoctor deploy"), "d");
    expect(unknown.kind).toBe("reply");
    if (unknown.kind === "reply") expect(unknown.body).toContain("Unknown command");
  });

  it("ignores ordinary comments, comments on issues, and edits", () => {
    expect(decide("issue_comment", commentPayload("looks good to me"), "d").kind).toBe("ignored");
    expect(
      decide("issue_comment", commentPayload("/repodoctor rerun", { issue: { number: 3 } }), "d").kind,
    ).toBe("ignored");
    expect(decide("issue_comment", commentPayload("/repodoctor rerun", { action: "edited" }), "d").kind).toBe(
      "ignored",
    );
  });
});

describe("POST /webhook", () => {
  it("rejects a bad signature before parsing anything", async () => {
    const { env, sent } = testEnv();
    const response = await createApp().fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: "{}",
        headers: {
          "x-github-event": "pull_request",
          "x-github-delivery": "d-1",
          "x-hub-signature-256": "sha256=deadbeef",
        },
      }),
      env,
    );
    expect(response.status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("enqueues a review and dedupes the delivery", async () => {
    const { env, sent } = testEnv();
    const app = createApp();
    const raw = JSON.stringify(pullRequestPayload("opened"));
    const signature = await signBody(SECRET, raw);
    const request = () =>
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: raw,
        headers: {
          "x-github-event": "pull_request",
          "x-github-delivery": "d-42",
          "x-hub-signature-256": signature,
        },
      });

    const first = await app.fetch(request(), env);
    const second = await app.fetch(request(), env);

    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ ok: true, queued: "review" });
    expect(second.status).toBe(202);
    expect(await second.json()).toEqual({ ok: true, duplicate: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.pullNumber).toBe(12);
  });

  it("answers ping and health checks", async () => {
    const { env } = testEnv();
    const ping = await post({ zen: "hi" }, "ping");
    expect(ping.status).toBe(200);
    const health = await createApp().fetch(new Request("http://worker.test/healthz"), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true });
  });

  it("refuses an oversized body before reading it", async () => {
    const { env } = testEnv();
    const huge = "x".repeat(11 * 1024 * 1024);
    const response = await createApp().fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: huge,
        headers: { "x-github-event": "ping", "x-github-delivery": "d" },
      }),
      env,
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "payload too large" });
  });

  it("still accepts a normal payload with a declared length", async () => {
    const body = JSON.stringify({ zen: "hi" });
    const { env } = testEnv();
    const response = await createApp().fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "content-length": String(body.length),
          "x-github-event": "ping",
          "x-github-delivery": "d-big",
          "x-hub-signature-256": await signBody(SECRET, body),
        },
      }),
      env,
    );
    expect(response.status).toBe(200);
  });

  it("returns 400 for invalid JSON and for a missing delivery id", async () => {
    const { env } = testEnv();
    const raw = "not json";
    const bad = await createApp().fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: raw,
        headers: { "x-github-event": "ping", "x-github-delivery": "d", "x-hub-signature-256": await signBody(SECRET, raw) },
      }),
      env,
    );
    expect(bad.status).toBe(400);

    const noDelivery = await createApp().fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: "{}",
        headers: { "x-github-event": "ping", "x-hub-signature-256": await signBody(SECRET, "{}") },
      }),
      env,
    );
    expect(noDelivery.status).toBe(400);
  });

  it("refuses a command from someone without write access", async () => {
    const { env, sent } = testEnv();
    const raw = JSON.stringify(commentPayload("/repodoctor rerun"));
    const response = await createApp({ getClient: async () => fakeClient("read") }).fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: raw,
        headers: {
          "x-github-event": "issue_comment",
          "x-github-delivery": "d-7",
          "x-hub-signature-256": await signBody(SECRET, raw),
        },
      }),
      env,
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true, ignored: "actor cannot write to this repository" });
    expect(sent).toEqual([]);
  });

  it("queues an authorized command", async () => {
    const { env, sent } = testEnv();
    const raw = JSON.stringify(commentPayload("/repodoctor rerun"));
    const response = await createApp({ getClient: async () => fakeClient("admin") }).fetch(
      new Request("http://worker.test/webhook", {
        method: "POST",
        body: raw,
        headers: {
          "x-github-event": "issue_comment",
          "x-github-delivery": "d-8",
          "x-hub-signature-256": await signBody(SECRET, raw),
        },
      }),
      env,
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true, queued: "command" });
    expect(sent[0]?.command?.name).toBe("rerun");
  });
});
