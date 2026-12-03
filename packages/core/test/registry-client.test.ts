import { describe, expect, it } from "vitest";
import { createRegistryClient, registryPath } from "@repo-doctor/core";

interface Call {
  url: string;
  signal?: AbortSignal | null;
}

function responder(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  calls: Call[] = [],
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, signal: init?.signal });
    return handler(url, init);
  }) as typeof fetch;
}

const packument = (overrides: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      name: "left-pad",
      "dist-tags": { latest: "1.3.0" },
      time: { created: "2014-02-06T00:00:00.000Z", modified: "2022-01-09T10:11:12.000Z" },
      license: "MIT",
      ...overrides,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

describe("registryPath", () => {
  it("escapes the slash of a scoped name but keeps the at sign", () => {
    expect(registryPath("@types/node")).toBe("@types%2Fnode");
  });

  it("leaves a plain name readable", () => {
    expect(registryPath("left-pad")).toBe("left-pad");
  });
});

describe("createRegistryClient", () => {
  it("reads the fields a caller asks about", async () => {
    const client = createRegistryClient({ fetchImpl: responder(() => packument()) });
    const pkg = await client.getPackage("left-pad");
    expect(pkg).toEqual({
      exists: true,
      createdAt: "2014-02-06T00:00:00.000Z",
      latest: "1.3.0",
      latestPublishedAt: "2022-01-09T10:11:12.000Z",
      license: "MIT",
    });
  });

  it("turns a 404 into null instead of an error", async () => {
    const client = createRegistryClient({
      fetchImpl: responder(() => new Response("not found", { status: 404 })),
    });
    await expect(client.getPackage("leftpatch")).resolves.toBeNull();
  });

  it("asks for the full document, not the abbreviated one", async () => {
    const calls: Call[] = [];
    const client = createRegistryClient({
      fetchImpl: responder(() => packument(), calls),
    });
    await client.getPackage("@scope/thing");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://registry.npmjs.org/@scope%2Fthing");
  });

  it("honours a custom endpoint and strips a trailing slash", async () => {
    const calls: Call[] = [];
    const client = createRegistryClient({
      endpoint: "https://npm.example.test/mirror/",
      fetchImpl: responder(() => packument(), calls),
    });
    await client.getPackage("left-pad");
    expect(calls[0]?.url).toBe("https://npm.example.test/mirror/left-pad");
  });

  it("reads a licence given as an object", async () => {
    const client = createRegistryClient({
      fetchImpl: responder(() => packument({ license: { type: "Apache-2.0", url: "x" } })),
    });
    const pkg = await client.getPackage("left-pad");
    expect(pkg?.license).toBe("Apache-2.0");
  });

  it("keeps a deprecation notice", async () => {
    const client = createRegistryClient({
      fetchImpl: responder(() => packument({ deprecated: "use something else" })),
    });
    const pkg = await client.getPackage("left-pad");
    expect(pkg?.deprecated).toBe("use something else");
  });

  it("rejects a payload that is not a package", async () => {
    const client = createRegistryClient({
      fetchImpl: responder(
        () => new Response(JSON.stringify({ message: "nope" }), { status: 200 }),
      ),
    });
    await expect(client.getPackage("left-pad")).rejects.toThrow(/unexpected payload/);
  });

  it("reports a server error with the status, not a null", async () => {
    const client = createRegistryClient({
      fetchImpl: responder(() => new Response("boom", { status: 503 })),
    });
    await expect(client.getPackage("left-pad")).rejects.toThrow(/503/);
  });

  it("gives up after the timeout and says so", async () => {
    const client = createRegistryClient({
      timeoutMs: 5,
      fetchImpl: responder(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            });
          }),
      ),
    });
    await expect(client.getPackage("left-pad")).rejects.toThrow(/timed out after 5ms/);
  });

  it("asks the registry once per package per run", async () => {
    const calls: Call[] = [];
    const client = createRegistryClient({ fetchImpl: responder(() => packument(), calls) });
    await Promise.all([client.getPackage("left-pad"), client.getPackage("left-pad")]);
    await client.getPackage("left-pad");
    expect(calls).toHaveLength(1);
  });

  it("remembers a miss too, so a missing name costs one request", async () => {
    const calls: Call[] = [];
    const client = createRegistryClient({
      fetchImpl: responder(() => new Response("", { status: 404 }), calls),
    });
    await client.getPackage("leftpatch");
    await client.getPackage("leftpatch");
    expect(calls).toHaveLength(1);
  });

  it("does not cache a failure: the next run deserves a real answer", async () => {
    const calls: Call[] = [];
    const client = createRegistryClient({
      fetchImpl: responder(() => {
        if (calls.length === 1) return new Response("boom", { status: 500 });
        return packument();
      }, calls),
    });
    await expect(client.getPackage("left-pad")).rejects.toThrow();
    await expect(client.getPackage("left-pad")).resolves.toMatchObject({ exists: true });
  });

  it("returns null for an empty name without asking anyone", async () => {
    const calls: Call[] = [];
    const client = createRegistryClient({ fetchImpl: responder(() => packument(), calls) });
    await expect(client.getPackage("   ")).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("accepts an injected cache, so two clients share one answer set", async () => {
    const calls: Call[] = [];
    const cache = new Map();
    const fetchImpl = responder(() => packument(), calls);
    await createRegistryClient({ cache, fetchImpl }).getPackage("left-pad");
    await createRegistryClient({ cache, fetchImpl }).getPackage("left-pad");
    expect(calls).toHaveLength(1);
  });
});
