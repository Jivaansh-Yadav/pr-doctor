/**
 * Everything the dashboard knows about the API.
 *
 * Two endpoints and one optional GitHub call made by the browser with the reader's own token:
 * the token is never sent to our Worker, never stored on the server and never logged.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Conclusion = "success" | "failure" | "neutral";
export type Pass = "pr" | "commit" | "scheduled" | "manual" | "local";

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

export interface Finding {
  id: string;
  rule: string;
  severity: Severity;
  path: string;
  line: number;
  title: string;
}

export interface RepositoryLatest {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: Pass;
  score: number;
  conclusion: Conclusion;
  counts: SeverityCounts;
  findings: number;
  createdAt: string;
}

export interface RepositoryListItem {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  /** Newest review of any pass: the "last activity" line. */
  latest: RepositoryLatest | null;
  /** Newest whole-repository pass. Absent from older payloads, so readers fall back to `latest`. */
  latestScan?: RepositoryLatest | null;
}

export interface ReportReview {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: Pass;
  ref: string;
  agentAuthored: boolean;
  score: number;
  conclusion: Conclusion;
  counts: SeverityCounts;
  createdAt: string;
  findings: Finding[];
}

export interface RepositoryReport {
  repository: { owner: string; name: string; fullName: string; isPrivate: boolean };
  reviews: ReportReview[];
  generatedAt: string;
}

export interface GitHubRepository {
  fullName: string;
  private: boolean;
  pushedAt: string | null;
  language: string | null;
  stars: number;
}

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new ApiError(`Request failed with ${response.status}`, response.status);
  return (await response.json()) as T;
}

export async function fetchRepositories(signal?: AbortSignal): Promise<RepositoryListItem[]> {
  const data = await getJson<{ repositories?: RepositoryListItem[] }>("/api/public/repos", signal);
  return data.repositories ?? [];
}

export async function fetchReport(owner: string, name: string, signal?: AbortSignal): Promise<RepositoryReport> {
  return getJson<RepositoryReport>(
    `/api/public/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/report`,
    signal,
  );
}

/** `owner/name`, trimmed, with no protocol and no trailing slash. Returns null for anything else. */
export function parseFullName(input: string): string | null {
  const cleaned = input
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  if (!/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * The reader's own repositories, read straight from GitHub in the browser.
 * `affiliation` covers repositories they own, collaborate on, or reach through an organisation.
 */
export async function fetchGitHubRepositories(token: string, signal?: AbortSignal): Promise<GitHubRepository[]> {
  const response = await fetch(
    "https://api.github.com/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
    {
      signal,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
    },
  );
  if (response.status === 401) throw new ApiError("GitHub rejected the token.", 401);
  if (!response.ok) throw new ApiError(`GitHub answered ${response.status}.`, response.status);
  const rows = (await response.json()) as Array<{
    full_name: string;
    private: boolean;
    pushed_at: string | null;
    language: string | null;
    stargazers_count: number;
  }>;
  return rows.map((row) => ({
    fullName: row.full_name,
    private: row.private,
    pushedAt: row.pushed_at,
    language: row.language,
    stars: row.stargazers_count,
  }));
}
