/** Everything the dashboard knows about the API. Two endpoints, no auth, no Supabase client. */

export interface RepositoryRef {
  owner: string;
  name: string;
  fullName: string;
}

export interface TrendPoint {
  createdAt: string;
  score: number;
  /** `null` for a commit pass, which scored a commit rather than a pull request. */
  pullNumber: number | null;
}

export interface RecentReview {
  pullNumber: number | null;
  score: number;
  conclusion: "success" | "failure" | "neutral";
  findings: number;
  createdAt: string;
}

export interface RepositorySummary {
  repository: { owner: string; name: string; fullName: string };
  latest:
    | {
        pullNumber: number;
        headSha: string;
        score: number;
        conclusion: "success" | "failure" | "neutral";
        counts: { critical: number; high: number; medium: number; low: number };
        findings: number;
        createdAt: string;
      }
    | null;
  trend: TrendPoint[];
  topRules: Array<{ rule: string; count: number }>;
  recent: RecentReview[];
  totals: { reviews: number; findings: number; critical: number; high: number; medium: number; low: number };
}

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new ApiError(`Request failed with ${response.status}`);
  return (await response.json()) as T;
}

export async function fetchRepositories(signal?: AbortSignal): Promise<RepositoryRef[]> {
  const data = await getJson<{ repositories?: RepositoryRef[] }>("/api/public/repos", signal);
  return data.repositories ?? [];
}

export async function fetchSummary(owner: string, name: string, signal?: AbortSignal): Promise<RepositorySummary> {
  return getJson<RepositorySummary>(`/api/public/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, signal);
}
