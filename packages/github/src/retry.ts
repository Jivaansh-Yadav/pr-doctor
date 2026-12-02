/**
 * Rate-limit aware retries. GitHub answers 403 (secondary limit) or 429 with `retry-after` or a
 * rate-limit reset timestamp; a plain 403 (missing permission) must not be retried.
 */

import type { GhClient, GhResponse } from "./types.js";
import { headerValue } from "./types.js";

export interface RetryOptions {
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxDelayMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function retryDelayMs(
  headers: Record<string, string>,
  now: number = Date.now(),
  maxDelayMs = 60_000,
): number {
  const retryAfter = headerValue(headers, "retry-after");
  if (retryAfter !== undefined && !Number.isNaN(Number(retryAfter))) {
    return Math.min(Math.max(0, Number(retryAfter) * 1000), maxDelayMs);
  }
  const reset = headerValue(headers, "x-ratelimit-reset");
  if (reset !== undefined && !Number.isNaN(Number(reset))) {
    return Math.min(Math.max(0, Number(reset) * 1000 - now), maxDelayMs);
  }
  return 1000;
}

function isRateLimited(response: GhResponse<unknown>): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  const remaining = headerValue(response.headers, "x-ratelimit-remaining");
  const retryAfter = headerValue(response.headers, "retry-after");
  return remaining === "0" || retryAfter !== undefined;
}

/** Wrap a client so rate-limited requests are retried a bounded number of times. */
export function withRetry(client: GhClient, options: RetryOptions = {}): GhClient {
  const maxRetries = options.maxRetries ?? 3;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  return {
    async request<T>(route: string, params?: Record<string, unknown>): Promise<GhResponse<T>> {
      let attempt = 0;
      for (;;) {
        const response = await client.request<T>(route, params);
        if (!isRateLimited(response) || attempt >= maxRetries) return response;
        await sleep(retryDelayMs(response.headers, now(), options.maxDelayMs ?? 60_000));
        attempt += 1;
      }
    },
  };
}
