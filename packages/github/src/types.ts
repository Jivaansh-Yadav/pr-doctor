/** The only thing the GitHub helpers know about Octokit: a narrow request function tests can fake. */

export interface GhResponse<T> {
  status: number;
  data: T;
  headers: Record<string, string>;
}

export interface GhClient {
  request<T = unknown>(route: string, params?: Record<string, unknown>): Promise<GhResponse<T>>;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface PullRef extends RepoRef {
  pullNumber: number;
}

export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}
