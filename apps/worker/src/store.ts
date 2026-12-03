/**
 * Storage contract. Only finding metadata is stored (rule, severity, path, line, title) — never the
 * line text, never a diff, never a file. The dashboard reads through the Worker, never Supabase.
 */

import type { Severity } from "@repo-doctor/core";
import type { Env } from "./env.js";
import { createSupabaseStore } from "./supabase-store.js";

export type Conclusion = "success" | "failure" | "neutral";

export interface StoredFinding {
  id: string;
  /** Permanent rule id (`SEC-001`). Column name kept for the D1 schema. */
  rule: string;
  severity: Severity;
  path: string;
  line: number;
  title: string;
}

export interface StoredReview {
  repositoryId: number;
  installationId: number;
  owner: string;
  repo: string;
  pullNumber: number;
  headSha: string;
  score: number;
  conclusion: Conclusion;
  counts: Record<Severity, number>;
  findings: StoredFinding[];
  createdAt: string;
}

export interface RepositoryRecord {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  installationId: number;
  isPrivate: boolean;
  isPublic: boolean;
}

export interface Store {
  saveReview(review: StoredReview): Promise<void>;
  getLatestReview(repositoryId: number, pullNumber?: number): Promise<StoredReview | null>;
  listReviews(repositoryId: number, limit: number): Promise<StoredReview[]>;
  listIgnores(repositoryId: number): Promise<string[]>;
  addIgnore(repositoryId: number, findingId: string, actor: string): Promise<void>;
  findRepository(fullName: string): Promise<RepositoryRecord | null>;
  upsertRepository(repository: RepositoryRecord): Promise<void>;
  listPublicRepositories(): Promise<RepositoryRecord[]>;
}

/** In-isolate store for `wrangler dev` and tests. Never used when Supabase is configured. */
export function memoryStore(): Store {
  const reviews = new Map<string, StoredReview>();
  const ignores = new Map<number, Set<string>>();
  const repositories = new Map<string, RepositoryRecord>();

  const keyOf = (review: StoredReview) => `${review.repositoryId}:${review.pullNumber}:${review.headSha}`;

  return {
    async saveReview(review) {
      reviews.set(keyOf(review), review);
    },
    async getLatestReview(repositoryId, pullNumber) {
      const matching = [...reviews.values()]
        .filter((review) => review.repositoryId === repositoryId)
        .filter((review) => pullNumber === undefined || review.pullNumber === pullNumber)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return matching[0] ?? null;
    },
    async listReviews(repositoryId, limit) {
      return [...reviews.values()]
        .filter((review) => review.repositoryId === repositoryId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    },
    async listIgnores(repositoryId) {
      return [...(ignores.get(repositoryId) ?? [])];
    },
    async addIgnore(repositoryId, findingId) {
      const set = ignores.get(repositoryId) ?? new Set<string>();
      set.add(findingId);
      ignores.set(repositoryId, set);
    },
    async findRepository(fullName) {
      return repositories.get(fullName.toLowerCase()) ?? null;
    },
    async upsertRepository(repository) {
      repositories.set(repository.fullName.toLowerCase(), repository);
    },
    async listPublicRepositories() {
      return [...repositories.values()].filter((repository) => repository.isPublic);
    },
  };
}

let fallback: Store | null = null;

export function createStore(env: Env): Store {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY) {
    return createSupabaseStore({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_KEY });
  }
  fallback ??= memoryStore();
  return fallback;
}
