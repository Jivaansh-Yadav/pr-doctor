/**
 * PostgREST-backed store. The service key lives only in the Worker; Postgres RLS is enabled on every
 * table and only `select` is granted to the anon role, so a leaked anon key still reads nothing.
 */

import type { Severity } from "@repo-doctor/core";
import type { RepositoryRecord, Store, StoredReview } from "./store.js";

interface SupabaseConfig {
  url: string;
  key: string;
  fetchImpl?: typeof fetch;
}

interface ReviewRow {
  repository_id: number;
  installation_id: number;
  owner: string;
  repo: string;
  pull_number: number | null;
  head_sha: string;
  /** Added by migration 0003. Absent on rows written before it, which were all pull request passes. */
  pass?: string | null;
  ref?: string | null;
  commit_sha?: string | null;
  agent_authored?: boolean | null;
  score: number;
  conclusion: string;
  counts: Record<string, number> | null;
  findings: unknown;
  created_at: string;
}

interface RepositoryRow {
  id: number;
  owner: string;
  name: string;
  full_name: string;
  installation_id: number;
  is_private: boolean;
  is_public: boolean;
}

const SEVERITY_KEYS: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

function countsOf(row: ReviewRow): Record<Severity, number> {
  const raw = row.counts ?? {};
  return {
    critical: Number(raw.critical ?? 0),
    high: Number(raw.high ?? 0),
    medium: Number(raw.medium ?? 0),
    low: Number(raw.low ?? 0),
    info: Number(raw.info ?? 0),
  };
}

function findingsOf(row: ReviewRow): StoredReview["findings"] {
  if (!Array.isArray(row.findings)) return [];
  return row.findings
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .map((entry) => ({
      id: String(entry.id ?? ""),
      rule: String(entry.rule ?? ""),
      severity: SEVERITY_KEYS.includes(entry.severity as Severity) ? (entry.severity as Severity) : "low",
      path: String(entry.path ?? ""),
      line: Number(entry.line ?? 0),
      title: String(entry.title ?? ""),
    }));
}

function toReview(row: ReviewRow): StoredReview {
  return {
    repositoryId: row.repository_id,
    installationId: row.installation_id,
    owner: row.owner,
    repo: row.repo,
    pullNumber: row.pull_number === null || row.pull_number === 0 ? null : row.pull_number,
    headSha: row.head_sha,
    pass: row.pass === "commit" || row.pass === "scheduled" || row.pass === "manual" || row.pass === "local"
      ? row.pass
      : "pr",
    ref: row.ref ?? (row.pull_number === null ? "" : `refs/pull/${row.pull_number}/head`),
    commitSha: row.commit_sha ?? row.head_sha,
    agentAuthored: row.agent_authored === true,
    score: row.score,
    conclusion: row.conclusion === "failure" || row.conclusion === "success" ? row.conclusion : "neutral",
    counts: countsOf(row),
    findings: findingsOf(row),
    createdAt: row.created_at,
  };
}

function toRepository(row: RepositoryRow): RepositoryRecord {
  return {
    id: row.id,
    owner: row.owner,
    name: row.name,
    fullName: row.full_name,
    installationId: row.installation_id,
    isPrivate: row.is_private,
    isPublic: row.is_public,
  };
}

export function createSupabaseStore(config: SupabaseConfig): Store {
  const base = config.url.replace(/\/+$/, "");
  const fetchImpl = config.fetchImpl ?? fetch;

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetchImpl(`${base}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: config.key,
        authorization: `Bearer ${config.key}`,
        "content-type": "application/json",
        accept: "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`supabase ${init.method ?? "GET"} ${path} failed (${response.status}): ${detail}`);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    async saveReview(review) {
      await request("reviews?on_conflict=repository_id,pass,commit_sha,pull_number", {
        method: "POST",
        headers: { prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          repository_id: review.repositoryId,
          installation_id: review.installationId,
          owner: review.owner,
          repo: review.repo,
          // 0 rather than null: the column is `not null` and the unique key names it directly.
          pull_number: review.pullNumber ?? 0,
          head_sha: review.headSha,
          pass: review.pass,
          ref: review.ref,
          commit_sha: review.commitSha,
          agent_authored: review.agentAuthored,
          score: review.score,
          conclusion: review.conclusion,
          counts: review.counts,
          findings: review.findings,
          created_at: review.createdAt,
        }),
      });
    },

    async findReview(repositoryId, pass, commitSha) {
      const rows = await request<ReviewRow[]>(
        `reviews?repository_id=eq.${repositoryId}&pass=eq.${pass}&commit_sha=eq.${encodeURIComponent(commitSha)}&select=*&limit=1`,
      );
      return rows[0] ? toReview(rows[0]) : null;
    },

    async getLatestReview(repositoryId, pullNumber) {
      const filter = pullNumber === undefined ? "" : `&pull_number=eq.${pullNumber}`;
      const rows = await request<ReviewRow[]>(
        `reviews?repository_id=eq.${repositoryId}${filter}&select=*&order=created_at.desc&limit=1`,
      );
      return rows[0] ? toReview(rows[0]) : null;
    },

    async listReviews(repositoryId, limit) {
      const rows = await request<ReviewRow[]>(
        `reviews?repository_id=eq.${repositoryId}&select=*&order=created_at.desc&limit=${Math.max(1, Math.min(limit, 100))}`,
      );
      return rows.map(toReview);
    },

    async getLatestScan(repositoryId) {
      const rows = await request<ReviewRow[]>(
        `reviews?repository_id=eq.${repositoryId}&pass=in.(scheduled,manual,local)&select=*&order=created_at.desc&limit=1`,
      );
      return rows[0] ? toReview(rows[0]) : null;
    },

    async listIgnores(repositoryId) {
      const rows = await request<Array<{ finding_id: string }>>(
        `ignores?repository_id=eq.${repositoryId}&select=finding_id`,
      );
      return rows.map((row) => row.finding_id);
    },

    async addIgnore(repositoryId, findingId, actor) {
      await request("ignores?on_conflict=repository_id,finding_id", {
        method: "POST",
        headers: { prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify({ repository_id: repositoryId, finding_id: findingId, actor }),
      });
    },

    async findRepository(fullName) {
      const rows = await request<RepositoryRow[]>(
        `repositories?full_name=eq.${encodeURIComponent(fullName)}&select=*&limit=1`,
      );
      return rows[0] ? toRepository(rows[0]) : null;
    },

    async upsertRepository(repository) {
      await request("repositories?on_conflict=id", {
        method: "POST",
        headers: { prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          id: repository.id,
          owner: repository.owner,
          name: repository.name,
          full_name: repository.fullName,
          installation_id: repository.installationId,
          is_private: repository.isPrivate,
          is_public: repository.isPublic,
        }),
      });
    },

    async listPublicRepositories() {
      const rows = await request<RepositoryRow[]>(
        "repositories?is_public=eq.true&select=*&order=full_name.asc",
      );
      return rows.map(toRepository);
    },
  };
}
