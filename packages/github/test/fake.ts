import type { GhClient, GhResponse } from "../src/types.js";

export interface RecordedCall {
  route: string;
  params?: Record<string, unknown>;
}

export type Handler = (route: string, params: Record<string, unknown> | undefined, callIndex: number) => Partial<GhResponse<unknown>> | undefined;

export interface FakeGh extends GhClient {
  calls: RecordedCall[];
}

/** A tiny Octokit stand-in: records calls, answers from a handler, defaults to 200 `{}`. */
export function fakeGh(handler: Handler = () => undefined): FakeGh {
  const calls: RecordedCall[] = [];
  return {
    calls,
    async request<T>(route: string, params?: Record<string, unknown>): Promise<GhResponse<T>> {
      const index = calls.length;
      calls.push({ route, params });
      const result = handler(route, params, index);
      return {
        status: result?.status ?? 200,
        data: (result?.data ?? {}) as T,
        headers: result?.headers ?? {},
      };
    },
  };
}

export function callsTo(client: FakeGh, fragment: string): RecordedCall[] {
  return client.calls.filter((call) => call.route.includes(fragment));
}
