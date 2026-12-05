/**
 * Public dashboard payloads. Pure transforms over stored metadata; no GitHub calls, no source code.
 *
 * Two shapes, on purpose:
 * - the repository list is cheap and answers "how is everything doing?" (latest score, latest counts);
 * - one report per repository carries the ledger the report page needs (per-review findings, commits,
 *   timestamps) and is fetched only when someone opens that repository.
 */

import type { Conclusion, RepositoryRecord, StoredPass, StoredReview } from "./store.js";
import type { Severity } from "@repo-doctor/core";

export interface TrendPoint {
  createdAt: string;
  score: number;
  /** `null` for a commit pass, which scored a commit rather than a pull request. */
  pullNumber: number | null;
}

export interface RecentReview {
  pullNumber: number | null;
  score: number;
  conclusion: Conclusion;
  findings: number;
  createdAt: string;
}

export interface RuleCount {
  rule: string;
  count: number;
}

export interface RepositoryLatest {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: StoredPass;
  score: number;
  conclusion: Conclusion;
  counts: Record<Severity, number>;
  findings: number;
  createdAt: string;
}

export interface RepositorySummary {
  repository: { owner: string; name: string; fullName: string };
  latest: RepositoryLatest | null;
  trend: TrendPoint[];
  topRules: RuleCount[];
  recent: RecentReview[];
  totals: {
    reviews: number;
    findings: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
}

/** One row of the repository list: enough for a portfolio without opening each repository. */
export interface RepositoryListItem {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  latest: RepositoryLatest | null;
  /** The newest whole-repository pass. The portfolio reads this, because a pull request scores a diff. */
  latestScan: RepositoryLatest | null;
}

/** A stored review as the report page reads it: the pass, the commit, and the findings. */
export interface ReportReview {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: StoredPass;
  ref: string;
  agentAuthored: boolean;
  score: number;
  conclusion: Conclusion;
  counts: Record<Severity, number>;
  createdAt: string;
  findings: StoredReview["findings"];
}

export interface RepositoryReport {
  repository: { owner: string; name: string; fullName: string; isPrivate: boolean };
  /** Newest first. Bounded by `REPORT_LIMIT`; the dashboard never asks for more. */
  reviews: ReportReview[];
  generatedAt: string;
}

export const REPORT_LIMIT = 120;
export const LIST_LIMIT = 100;

const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

export function isSafeName(value: string): boolean {
  return NAME_PATTERN.test(value);
}

function latestOf(review: StoredReview | null): RepositoryLatest | null {
  if (review === null) return null;
  return {
    pullNumber: review.pullNumber,
    headSha: review.headSha,
    commitSha: review.commitSha,
    pass: review.pass,
    score: review.score,
    conclusion: review.conclusion,
    counts: review.counts,
    findings: review.findings.length,
    createdAt: review.createdAt,
  };
}

/** Newest first in, dashboard shape out. Deterministic: the same rows always produce the same JSON. */
export function summarizeRepository(
  repository: RepositoryRecord,
  reviewsNewestFirst: readonly StoredReview[],
  limit = 30,
): RepositorySummary {
  const reviews = reviewsNewestFirst.slice(0, limit);
  const latest = reviews[0] ?? null;

  const ruleCounts = new Map<string, number>();
  const totals = { reviews: reviews.length, findings: 0, critical: 0, high: 0, medium: 0, low: 0 };
  for (const review of reviews) {
    totals.findings += review.findings.length;
    totals.critical += review.counts.critical;
    totals.high += review.counts.high;
    totals.medium += review.counts.medium;
    totals.low += review.counts.low;
    for (const finding of review.findings) {
      ruleCounts.set(finding.rule, (ruleCounts.get(finding.rule) ?? 0) + 1);
    }
  }

  const topRules: RuleCount[] = [...ruleCounts.entries()]
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule))
    .slice(0, 8);

  // Oldest first on the chart: time reads left to right.
  const trend = [...reviews]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((review) => ({ createdAt: review.createdAt, score: review.score, pullNumber: review.pullNumber }));

  return {
    repository: { owner: repository.owner, name: repository.name, fullName: repository.fullName },
    latest: latestOf(latest),
    trend,
    topRules,
    recent: reviews.map((review) => ({
      pullNumber: review.pullNumber,
      score: review.score,
      conclusion: review.conclusion,
      findings: review.findings.length,
      createdAt: review.createdAt,
    })),
    totals,
  };
}

/** The list keeps the repository order the store returned so the dashboard's default is stable. */
export function listRepositories(
  repositories: readonly RepositoryRecord[],
  latest: ReadonlyMap<number, StoredReview | null>,
  scans: ReadonlyMap<number, StoredReview | null> = new Map(),
): RepositoryListItem[] {
  return repositories.slice(0, LIST_LIMIT).map((repository) => ({
    owner: repository.owner,
    name: repository.name,
    fullName: repository.fullName,
    isPrivate: repository.isPrivate,
    latest: latestOf(latest.get(repository.id) ?? null),
    latestScan: latestOf(scans.get(repository.id) ?? null),
  }));
}

export function reportFor(
  repository: RepositoryRecord,
  reviewsNewestFirst: readonly StoredReview[],
  generatedAt: string,
): RepositoryReport {
  return {
    repository: {
      owner: repository.owner,
      name: repository.name,
      fullName: repository.fullName,
      isPrivate: repository.isPrivate,
    },
    reviews: reviewsNewestFirst.slice(0, REPORT_LIMIT).map((review) => ({
      pullNumber: review.pullNumber,
      headSha: review.headSha,
      commitSha: review.commitSha,
      pass: review.pass,
      ref: review.ref,
      agentAuthored: review.agentAuthored,
      score: review.score,
      conclusion: review.conclusion,
      counts: review.counts,
      createdAt: review.createdAt,
      findings: review.findings,
    })),
    generatedAt,
  };
}
