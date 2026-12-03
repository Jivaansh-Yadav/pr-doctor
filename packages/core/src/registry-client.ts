/**
 * npm registry client. One question, asked of one URL: does this package exist, and when was it
 * published? That is everything `AGT-004` needs to tell a hallucinated dependency from a real one.
 *
 * The network lives here and nowhere else. Rules receive the `RegistryClient` interface, which is
 * why a fixture can answer "no such package" without a socket.
 */

import { z } from "zod";
import type { RegistryClient, RegistryPackage } from "./types.js";

const NPM_ENDPOINT = "https://registry.npmjs.org";

/**
 * Only the fields we read. The packument is huge, so the schema is `.passthrough()` and the parse
 * fails only when the document is not a package at all.
 */
const packumentSchema = z
  .object({
    name: z.string(),
    "dist-tags": z.object({ latest: z.string().optional() }).passthrough().optional(),
    time: z
      .object({
        created: z.string().optional(),
        modified: z.string().optional(),
      })
      .passthrough()
      .optional(),
    license: z
      .union([z.string(), z.object({ type: z.string().optional() }).passthrough()])
      .optional(),
    deprecated: z.string().optional(),
  })
  .passthrough();

export interface RegistryClientOptions {
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Answers are cached for the life of the process: one packument per package per run. */
  cache?: Map<string, RegistryPackage | null>;
}

/** `@scope/name` has to keep its `@` but escape the slash, or the registry answers 404 for a real package. */
export function registryPath(name: string): string {
  return name.startsWith("@") ? name.replace("/", "%2F") : encodeURIComponent(name);
}

export function createRegistryClient(options: RegistryClientOptions = {}): RegistryClient {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6000;
  const endpoint = (options.endpoint ?? NPM_ENDPOINT).replace(/\/+$/, "");
  const cache = options.cache ?? new Map<string, RegistryPackage | null>();
  const pending = new Map<string, Promise<RegistryPackage | null>>();

  /** The request itself, without the cache check: `getPackage` owns the lookup order. */
  async function load(key: string): Promise<RegistryPackage | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${endpoint}/${registryPath(key)}`, {
        // The abbreviated document is smaller but drops `time`, which is the field that makes a
        // freshly invented name suspicious. Ask for the full one.
        headers: { accept: "application/json" },
        signal: controller.signal,
      });

      if (response.status === 404) {
        cache.set(key, null);
        return null;
      }
      if (!response.ok) {
        throw new Error(`npm registry responded ${response.status} for ${key}`);
      }

      const parsed = packumentSchema.safeParse(await response.json());
      if (!parsed.success)
        throw new Error(`npm registry returned an unexpected payload for ${key}`);

      const license = parsed.data.license;
      const pkg: RegistryPackage = {
        exists: true,
        ...(parsed.data.time?.created ? { createdAt: parsed.data.time.created } : {}),
        ...(parsed.data["dist-tags"]?.latest ? { latest: parsed.data["dist-tags"].latest } : {}),
        ...(parsed.data.time?.modified ? { latestPublishedAt: parsed.data.time.modified } : {}),
        ...(parsed.data.deprecated ? { deprecated: parsed.data.deprecated } : {}),
        ...(typeof license === "string"
          ? { license }
          : license?.type
            ? { license: license.type }
            : {}),
      };
      cache.set(key, pkg);
      return pkg;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`npm registry request timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async getPackage(name: string): Promise<RegistryPackage | null> {
      const key = name.trim();
      if (key === "") return null;

      const cached = cache.get(key);
      if (cached !== undefined) return cached;

      // A second caller for the same name waits on the first request rather than opening another.
      const running = pending.get(key);
      if (running) return running;

      const task = load(key).finally(() => pending.delete(key));
      pending.set(key, task);
      return task;
    },
  };
}
