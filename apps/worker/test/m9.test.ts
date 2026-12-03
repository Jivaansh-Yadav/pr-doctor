import { describe, expect, it } from "vitest";
import type { GhClient, GhResponse } from "@repo-doctor/github";
import { checkRateLimit, handleCommand, parseCommand } from "../src/commands.js";
import type { ReviewJob } from "../src/jobs.js";
import { memoryStore } from "../src/store.js";

const ID = "0123456789abcdef";

function fakeGh(): GhClient & { calls: Array<{ route: string; params?: Record<string, unknown> }> } {
  const calls: Array<{ route: string; params?: Record<string, unknown> }> = [];
  return {
    calls,
    async request<T>(route: string, params?: Record<string, unknown>): Promise<GhResponse<T>> {
      calls.push({ route, params });
      return { status: 201, data: {} as T, headers: {} };
    },
  };
}

function job(over: Partial<ReviewJob> = {}): ReviewJob {
  return {
    installationId: 7,
    repositoryId: 42,
    owner: "acme",
    repo: "api",
    pullNumber: 12,
    trigger: "command",
    deliveryId: "d-1",
    command: { name: "rerun", actor: "octocat", commentId: 1 },
    ...over,
  };
}

describe("parseCommand", () => {
  it("accepts the documented commands", () => {
    expect(parseCommand("/prdoctor rerun")).toEqual({ name: "rerun" });
    expect(parseCommand("  /prdoctor   rerun  ")).toEqual({ name: "rerun" });
    expect(parseCommand(`/prdoctor explain ${ID}`)).toEqual({ name: "explain", argument: ID });
    expect(parseCommand(`/prdoctor ignore ${ID}`)).toEqual({ name: "ignore", argument: ID });
  });

  it("is case insensitive and ignores trailing prose", () => {
    expect(parseCommand(`/PRDoctor Explain ${ID}\n\nThanks!`)).toEqual({ name: "explain", argument: ID });
  });

  it("returns help for a bare command, a missing argument or an unknown subcommand", () => {
    expect(parseCommand("/prdoctor")).toEqual({ name: "help" });
    expect(parseCommand("/prdoctor help")).toEqual({ name: "help" });
    expect(parseCommand("/prdoctor explain")).toEqual({ name: "help" });
    expect(parseCommand("/prdoctor deploy now")).toEqual({ name: "help", argument: "deploy now" });
  });

  it("ignores anything that is not a command", () => {
    expect(parseCommand("looks good")).toBeNull();
    expect(parseCommand("please /prdoctor rerun")).toBeNull();
    expect(parseCommand("@prdoctor rerun")).toBeNull();
    expect(parseCommand("")).toBeNull();
  });
});

describe("handleCommand", () => {
  it("re-enqueues a rerun and acknowledges it", async () => {
    const client = fakeGh();
    const enqueued: ReviewJob[] = [];
    await handleCommand(
      {
        client,
        store: memoryStore(),
        enqueue: async (next) => void enqueued.push(next),
        explain: async () => "unused",
      },
      job(),
    );

    expect(enqueued[0]).toMatchObject({ trigger: "rerun", pullNumber: 12 });
    expect(enqueued[0]?.command).toBeUndefined();
    expect(client.calls[0]?.route).toBe("POST /repos/{owner}/{repo}/issues/{issue_number}/comments");
    expect(String(client.calls[0]?.params?.body)).toContain("Re-running");
  });

  it("replies with the explanation for a valid id", async () => {
    const client = fakeGh();
    await handleCommand(
      {
        client,
        store: memoryStore(),
        enqueue: async () => undefined,
        explain: async (id) => `explanation for ${id}`,
      },
      job({ command: { name: "explain", argument: ID, actor: "octocat", commentId: 2 } }),
    );
    expect(String(client.calls[0]?.params?.body)).toBe(`explanation for ${ID}`);
  });

  it("refuses a malformed finding id instead of running", async () => {
    const client = fakeGh();
    let called = false;
    await handleCommand(
      {
        client,
        store: memoryStore(),
        enqueue: async () => undefined,
        explain: async () => {
          called = true;
          return "nope";
        },
      },
      job({ command: { name: "explain", argument: "../etc/passwd", actor: "octocat", commentId: 3 } }),
    );
    expect(called).toBe(false);
    expect(String(client.calls[0]?.params?.body)).toContain("does not look like a finding id");
  });

  it("stores an ignore for the repository", async () => {
    const store = memoryStore();
    const client = fakeGh();
    await handleCommand(
      { client, store, enqueue: async () => undefined, explain: async () => "" },
      job({ command: { name: "ignore", argument: ID, actor: "octocat", commentId: 4 } }),
    );

    expect(await store.listIgnores(42)).toEqual([ID]);
    expect(String(client.calls[0]?.params?.body)).toContain("now ignored");
  });

  it("does nothing when there is no command", async () => {
    const client = fakeGh();
    await handleCommand(
      { client, store: memoryStore(), enqueue: async () => undefined, explain: async () => "" },
      job({ command: undefined }),
    );
    expect(client.calls).toEqual([]);
  });
});

describe("checkRateLimit", () => {
  function fakeKv() {
    const map = new Map<string, string>();
    return {
      map,
      kv: {
        get: async (key: string) => map.get(key) ?? null,
        put: async (key: string, value: string) => void map.set(key, value),
      } as unknown as KVNamespace,
    };
  }

  it("allows up to the limit then refuses", async () => {
    const { kv } = fakeKv();
    expect(await checkRateLimit(kv, "k", 2)).toBe(true);
    expect(await checkRateLimit(kv, "k", 2)).toBe(true);
    expect(await checkRateLimit(kv, "k", 2)).toBe(false);
  });

  it("counts each key separately", async () => {
    const { kv } = fakeKv();
    expect(await checkRateLimit(kv, "a", 1)).toBe(true);
    expect(await checkRateLimit(kv, "b", 1)).toBe(true);
  });
});
