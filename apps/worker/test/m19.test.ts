import { describe, expect, it } from "vitest";
import type { GhClient, GhResponse } from "@repo-doctor/github";
import { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";
import type { QueueJob } from "../src/jobs.js";
import { signBody } from "../src/verify.js";
import { decidePush } from "../src/push.js";
import type { PushJob } from "../src/jobs.js";
import { reviewPush } from "../src/commit-pass.js";
import { memoryStore, type StoredReview } from "../src/store.js";
import type { ReviewDeps } from "../src/review.js";

const repository = {
  id: 42,
  name: "api",
  full_name: "acme/api",
  default_branch: "main",
  owner: { login: "acme" },
};

const commit = (id: string, message: string, over: Record<string, unknown> = {}) => ({
  id,
  message,
  author: { name: "Octo Cat", email: "octo@example.com", username: "octocat" },
  committer: { name: "Octo Cat", email: "octo@example.com", username: "octocat" },
  added: [],
  removed: [],
  modified: [],
  ...over,
});

const pushPayload = (over: Record<string, unknown> = {}) => ({
  ref: "refs/heads/main",
  before: "aaaa1111111111111111111111111111111111aa",
  after: "bbbb2222222222222222222222222222222222bb",
  created: false,
  deleted: false,
  forced: false,
  repository,
  installation: { id: 7 },
  commits: [commit("bbbb2222222222222222222222222222222222bb", "feat: add config")],
  ...over,
});

describe("push decisions", () => {
  it("queues a commit pass for a normal push", () => {
    const decision = decidePush(pushPayload(), "d1");
    expect(decision.kind).toBe("commit");
    if (decision.kind !== "commit") return;
    expect(decision.job).toMatchObject({
      kind: "push",
      branch: "main",
      created: false,
      forced: false,
      omittedCommits: 0,
      defaultBranch: "main",
      deliveryId: "d1",
    });
  });

  it("treats an all-zero before as a new branch", () => {
    const decision = decidePush(
      pushPayload({ before: "0000000000000000000000000000000000000000", created: true }),
      "d2",
    );
    expect(decision.kind).toBe("commit");
    if (decision.kind !== "commit") return;
    expect(decision.job.created).toBe(true);
    expect(decision.job.before).toBeNull();
  });

  it("records a force push", () => {
    const decision = decidePush(pushPayload({ forced: true }), "d3");
    if (decision.kind !== "commit") throw new Error("expected a commit pass");
    expect(decision.job.forced).toBe(true);
  });

  it("ignores a branch deletion", () => {
    const decision = decidePush(
      pushPayload({ deleted: true, after: "0000000000000000000000000000000000000000", commits: [] }),
      "d4",
    );
    expect(decision.kind).toBe("ignored");
    if (decision.kind !== "ignored") return;
    expect(decision.reason).toContain("deleted");
  });

  it("ignores tags unless asked", () => {
    const payload = pushPayload({ ref: "refs/tags/v1.2.3" });
    expect(decidePush(payload, "d5")).toMatchObject({ kind: "ignored" });
    const decision = decidePush(payload, "d5", { analyzeTags: true });
    expect(decision.kind).toBe("commit");
    if (decision.kind !== "commit") return;
    expect(decision.job.branch).toBe("v1.2.3");
  });

  it("ignores refs that are neither branches nor tags", () => {
    expect(decidePush(pushPayload({ ref: "refs/notes/commits" }), "d6")).toMatchObject({ kind: "ignored" });
  });

  it("ignores a push with no commits", () => {
    expect(decidePush(pushPayload({ commits: [] }), "d7")).toMatchObject({ kind: "ignored" });
  });

  it("caps per-commit analysis at twenty, keeping the newest", () => {
    const commits = Array.from({ length: 25 }, (_, index) =>
      commit(`c${String(index).padStart(3, "0")}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, `commit ${index}`),
    );
    const decision = decidePush(pushPayload({ commits }), "d8");
    if (decision.kind !== "commit") throw new Error("expected a commit pass");
    expect(decision.job.commits).toHaveLength(20);
    expect(decision.job.omittedCommits).toBe(5);
    expect(decision.job.commits[0]?.message).toBe("commit 5");
    expect(decision.job.commits[19]?.message).toBe("commit 24");
  });

  it("trusts the reported size when GitHub truncates the commit list", () => {
    // GitHub sends at most twenty commit objects but always the real `size`.
    const commits = Array.from({ length: 20 }, (_, index) =>
      commit(`c${String(index).padStart(3, "0")}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, `commit ${index}`),
    );
    const decision = decidePush(pushPayload({ commits, size: 25, distinct_size: 25 }), "d10");
    if (decision.kind !== "commit") throw new Error("expected a commit pass");
    expect(decision.job.commits).toHaveLength(20);
    expect(decision.job.omittedCommits).toBe(5);
  });

  it("rejects a payload that is not a push", () => {
    expect(decidePush({ hello: "world" }, "d9")).toMatchObject({ kind: "invalid" });
  });
});

type Handler = (params: Record<string, unknown>) => { status?: number; data: unknown };

function fakeClient(handlers: Record<string, Handler>) {
  const calls: Array<{ route: string; params: Record<string, unknown> }> = [];
  const client: GhClient = {
    async request<T>(route: string, params: Record<string, unknown> = {}): Promise<GhResponse<T>> {
      calls.push({ route, params });
      const handler = handlers[route];
      if (handler === undefined) throw new Error(`unexpected request: ${route}`);
      const result = handler(params);
      return { status: result.status ?? 200, data: result.data as T, headers: {} };
    },
  };
  return { client, calls };
}

const AWS_KEY = ["AKIA", "3J7QK2M5XWZ8YV4T"].join("");

function addedFile(path: string, lines: readonly string[]) {
  return {
    filename: path,
    status: "added",
    patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`,
  };
}

const firstSha = "aaaa1111111111111111111111111111111111aa";
const secondSha = "bbbb2222222222222222222222222222222222bb";

function commitDetail(sha: string, files: readonly unknown[]) {
  return {
    sha,
    commit: {
      message: sha === firstSha ? "feat: config" : "feat: add secret",
      author: { name: "Octo Cat", date: "2026-01-01T00:00:00Z" },
      committer: { name: "Octo Cat", date: "2026-01-01T00:00:00Z" },
    },
    author: { login: "octocat" },
    committer: { login: "octocat" },
    parents: [],
    files,
  };
}

function contentsOf(yaml: string | null): Handler {
  return (params) => {
    if (yaml === null || params.path !== ".repo-doctor.yml") return { status: 404, data: { message: "Not Found" } };
    return { data: { type: "file", encoding: "base64", content: btoa(yaml) } };
  };
}

function baseHandlers(over: Record<string, Handler> = {}) {
  const secretFile = addedFile("src/config.ts", ["export const AWS_KEY = ", `"${AWS_KEY}";`]);
  const plainFile = addedFile("src/index.ts", ["export const start = () => 1;"]);

  return {
    "GET /repos/{owner}/{repo}/contents/{path}": contentsOf(null),
    "GET /repos/{owner}/{repo}/commits/{ref}": (params: Record<string, unknown>) => ({
      data:
        params.ref === firstSha
          ? commitDetail(firstSha, [plainFile])
          : commitDetail(secondSha, [secretFile]),
    }),
    "GET /repos/{owner}/{repo}/compare/{basehead}": () => ({
      data: { files: [plainFile, secretFile], commits: [] },
    }),
    "POST /repos/{owner}/{repo}/check-runs": () => ({ data: { id: 99 } }),
    "GET /repos/{owner}/{repo}/git/ref/{ref}": () => ({ data: { object: { sha: secondSha } } }),
    "GET /repos/{owner}/{repo}/issues": () => ({ data: [] }),
    "POST /repos/{owner}/{repo}/issues": () => ({ data: { number: 5 } }),
    "POST /repos/{owner}/{repo}/commits/{commit_sha}/comments": () => ({ data: { id: 1000 } }),
    ...over,
  };
}

function job(over: Partial<PushJob> = {}): PushJob {
  return {
    kind: "push",
    installationId: 7,
    repositoryId: 42,
    owner: "acme",
    repo: "api",
    ref: "refs/heads/main",
    branch: "main",
    before: firstSha,
    after: secondSha,
    created: false,
    forced: false,
    commits: [
      {
        id: firstSha,
        message: "feat: config",
        author: "octocat",
        committer: "octocat",
        paths: ["src/index.ts"],
      },
      {
        id: secondSha,
        message: "feat: add secret",
        author: "octocat",
        committer: "octocat",
        paths: ["src/config.ts"],
      },
    ],
    omittedCommits: 0,
    defaultBranch: "main",
    deliveryId: "d1",
    ...over,
  };
}

function deps(client: GhClient, store = memoryStore()): ReviewDeps {
  return { client, store, now: () => Date.parse("2026-01-01T00:00:00Z") };
}

function completedChecks(calls: Array<{ route: string; params: Record<string, unknown> }>) {
  return calls.filter(
    (call) => call.route === "POST /repos/{owner}/{repo}/check-runs" && call.params.status === "completed",
  );
}

describe("commit pass", () => {
  it("fails the commit check and names the commit that added the secret", async () => {
    const { client, calls } = fakeClient(baseHandlers());
    const outcome = await reviewPush(deps(client), job());

    expect(outcome.ok).toBe(true);
    expect(outcome.conclusion).toBe("failure");
    expect(outcome.findings).toBeGreaterThan(0);

    const published = completedChecks(calls);
    expect(published).toHaveLength(1);
    expect(published[0]?.params.name).toBe("repo-doctor / commit");
    expect(published[0]?.params.head_sha).toBe(secondSha);
    expect(published[0]?.params.conclusion).toBe("failure");
    expect(JSON.stringify(published[0]?.params.output)).toContain("SEC-001");

    // Attribution: the secret arrived in the second commit, not the first.
    const summary = String((published[0]?.params.output as { summary?: string }).summary ?? "");
    expect(summary).toContain("commit `bbbb222`");
    expect(summary).not.toContain("commit `aaaa111`");

    const annotations = (published[0]?.params.output as { annotations?: Array<{ path: string }> }).annotations;
    expect(annotations?.[0]?.path).toBe("src/config.ts");
  });

  it("reads the config from the previous commit", async () => {
    const { client, calls } = fakeClient(
      baseHandlers({
        "GET /repos/{owner}/{repo}/contents/{path}": contentsOf(
          ["version: 2", "passes:", "  commit:", "    failOn: never"].join("\n"),
        ),
      }),
    );

    const outcome = await reviewPush(deps(client), job());
    expect(outcome.conclusion).toBe("success");
    expect(outcome.findings).toBeGreaterThan(0);

    const configReads = calls.filter((call) => call.route === "GET /repos/{owner}/{repo}/contents/{path}");
    expect(configReads.length).toBeGreaterThan(0);
    for (const read of configReads) expect(read.params.ref).toBe(firstSha);
  });

  it("does not run twice for the same commit", async () => {
    const store = memoryStore();
    const stored: StoredReview = {
      repositoryId: 42,
      installationId: 7,
      owner: "acme",
      repo: "api",
      pullNumber: null,
      headSha: secondSha,
      pass: "commit",
      ref: "refs/heads/main",
      commitSha: secondSha,
      agentAuthored: false,
      score: 100,
      conclusion: "success",
      counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      findings: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await store.saveReview(stored);

    const { client, calls } = fakeClient(baseHandlers());
    const outcome = await reviewPush(deps(client, store), job());

    expect(outcome.skipped).toBe("duplicate");
    expect(calls).toHaveLength(0);
  });

  it("publishes nothing when a newer push moved the branch", async () => {
    const { client, calls } = fakeClient(
      baseHandlers({
        "GET /repos/{owner}/{repo}/git/ref/{ref}": () => ({ data: { object: { sha: "cccc3333" } } }),
      }),
    );

    const outcome = await reviewPush(deps(client), job());
    expect(outcome.skipped).toBe("superseded");
    expect(completedChecks(calls)).toHaveLength(0);
  });

  it("comments on the introducing commit and opens one issue for a critical finding", async () => {
    const { client, calls } = fakeClient(baseHandlers());
    await reviewPush(deps(client), job());

    const comments = calls.filter(
      (call) => call.route === "POST /repos/{owner}/{repo}/commits/{commit_sha}/comments",
    );
    expect(comments).toHaveLength(1);
    expect(comments[0]?.params.commit_sha).toBe(secondSha);

    const issues = calls.filter((call) => call.route === "POST /repos/{owner}/{repo}/issues");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.params.title).toBe("Critical finding on main");
    expect(issues[0]?.params.labels).toEqual(["repo-doctor"]);
  });

  it("never reports the same fingerprint in the issue twice", async () => {
    const first = fakeClient(baseHandlers());
    await reviewPush(deps(first.client), job());
    const created = first.calls.find((call) => call.route === "POST /repos/{owner}/{repo}/issues");
    const body = String(created?.params.body ?? "");
    expect(body).toContain("repo-doctor:critical");

    const second = fakeClient(
      baseHandlers({
        "GET /repos/{owner}/{repo}/issues": () => ({
          data: [{ number: 5, title: "Critical finding on main", body, state: "open" }],
        }),
      }),
    );
    await reviewPush(deps(second.client), job());

    expect(second.calls.filter((call) => call.route === "POST /repos/{owner}/{repo}/issues")).toHaveLength(0);
    expect(second.calls.filter((call) => call.route === "PATCH /repos/{owner}/{repo}/issues/{issue_number}")).toHaveLength(
      0,
    );
  });

  it("publishes a check on every commit when perCommitChecks is on", async () => {
    const { client, calls } = fakeClient(
      baseHandlers({
        "GET /repos/{owner}/{repo}/contents/{path}": contentsOf(
          ["version: 2", "passes:", "  commit:", "    perCommitChecks: true"].join("\n"),
        ),
      }),
    );
    await reviewPush(deps(client), job());

    const published = completedChecks(calls);
    const shas = published.map((call) => call.params.head_sha);
    expect(shas).toContain(secondSha);
    expect(shas).toContain(firstSha);
  });

  it("analyzes a new branch against the commit it started from, with config from the default branch", async () => {
    const parent = "dddd4444444444444444444444444444444444dd";
    const { client, calls } = fakeClient(
      baseHandlers({
        "GET /repos/{owner}/{repo}/commits/{ref}": () => ({
          data: { ...commitDetail(secondSha, [addedFile("src/config.ts", ["x"])]), parents: [{ sha: parent }] },
        }),
      }),
    );
    const outcome = await reviewPush(
      deps(client),
      job({ before: null, created: true, commits: [job().commits[1]!], omittedCommits: 0 }),
    );

    expect(outcome.ok).toBe(true);
    const compare = calls.find((call) => call.route === "GET /repos/{owner}/{repo}/compare/{basehead}");
    expect(compare?.params.basehead).toBe(`${parent}...${secondSha}`);
    expect(calls.some((call) => call.params.ref === "main" && call.route.includes("/contents/"))).toBe(true);
    expect(completedChecks(calls)).toHaveLength(1);
  });

  it("builds a new branch's diff from its commits when it starts at a root commit", async () => {
    const { client, calls } = fakeClient(baseHandlers());
    const outcome = await reviewPush(
      deps(client),
      job({ before: null, created: true, commits: [job().commits[1]!], omittedCommits: 0 }),
    );

    expect(outcome.ok).toBe(true);
    expect(calls.some((call) => call.route === "GET /repos/{owner}/{repo}/compare/{basehead}")).toBe(false);
    expect(outcome.notes.join(" ")).toContain("starts at a root commit");
    expect(completedChecks(calls)).toHaveLength(1);
  });

  it("records an agent-authored push and says why", async () => {
    const { client, calls } = fakeClient(baseHandlers());
    const outcome = await reviewPush(
      deps(client),
      job({
        branch: "claude/add-config",
        defaultBranch: "main",
        commits: [
          {
            id: secondSha,
            message: "feat: add config\n\nCo-authored-by: Claude <noreply@anthropic.com>",
            author: "claude[bot]",
            committer: "claude[bot]",
            paths: ["src/config.ts"],
          },
        ],
        before: firstSha,
      }),
    );

    expect(outcome.ok).toBe(true);
    const summary = JSON.stringify(completedChecks(calls)[0]?.params.output);
    expect(summary).toContain("Agent-authored");
    expect(summary).toContain("bot");
  });

  it("notes the commits it did not analyze individually", async () => {
    const { client, calls } = fakeClient(baseHandlers());
    const outcome = await reviewPush(deps(client), job({ omittedCommits: 5 }));

    expect(outcome.notes.join(" ")).toContain("the earlier ones are covered by the aggregate diff");
    const summary = JSON.stringify(completedChecks(calls)[0]?.params.output);
    expect(summary).toContain("Only the last 2 of 7 commits");
  });
});

const WEBHOOK_SECRET = "test-webhook-secret";

function webhookEnv() {
  const map = new Map<string, string>();
  const sent: QueueJob[] = [];
  const env = {
    GITHUB_APP_ID: "1",
    GITHUB_PRIVATE_KEY: "key",
    GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    DEDUPE: {
      get: async (key: string) => map.get(key) ?? null,
      put: async (key: string, value: string) => void map.set(key, value),
      delete: async (key: string) => void map.delete(key),
    } as unknown as KVNamespace,
    REVIEW_QUEUE: {
      send: async (next: QueueJob) => {
        sent.push(next);
        return {} as never;
      },
    } as unknown as Queue<QueueJob>,
  } as Env;
  return { env, sent };
}

async function postPush(env: Env, body: unknown, delivery: string) {
  const raw = JSON.stringify(body);
  return createApp().fetch(
    new Request("http://worker.test/webhook", {
      method: "POST",
      body: raw,
      headers: {
        "content-type": "application/json",
        "x-github-event": "push",
        "x-github-delivery": delivery,
        "x-hub-signature-256": await signBody(WEBHOOK_SECRET, raw),
      },
    }),
    env,
  );
}

describe("push webhook", () => {
  it("queues a commit pass for a bot push and dedupes the delivery", async () => {
    const { env, sent } = webhookEnv();
    const payload = pushPayload({
      sender: { login: "claude[bot]", type: "Bot" },
      pusher: { name: "claude[bot]", email: "noreply@anthropic.com" },
    });

    const first = await postPush(env, payload, "push-1");
    const second = await postPush(env, payload, "push-1");

    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ ok: true, queued: "commit" });
    expect(await second.json()).toEqual({ ok: true, duplicate: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "push", after: payload.after });
  });

  it("ignores a branch deletion without queueing anything", async () => {
    const { env, sent } = webhookEnv();
    const response = await postPush(
      env,
      pushPayload({ deleted: true, after: "0".repeat(40), commits: [] }),
      "push-2",
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(sent).toHaveLength(0);
  });
});
