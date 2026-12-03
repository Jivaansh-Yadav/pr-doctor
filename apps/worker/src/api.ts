/** Public dashboard payloads. Pure transforms over stored metadata; no GitHub calls, no source code. */

import type { Conclusion, RepositoryRecord, StoredReview } from "./store.js";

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

export interface RepositorySummary {
  repository: { owner: string; name: string; fullName: string };
  latest:
    | {
        pullNumber: number | null;
        headSha: string;
        score: number;
        conclusion: Conclusion;
        counts: StoredReview["counts"];
        findings: number;
        createdAt: string;
      }
    | null;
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

const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

export function isSafeName(value: string): boolean {
  return NAME_PATTERN.test(value);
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
    .slice(0, 6);

  return {
    repository: { owner: repository.owner, name: repository.name, fullName: repository.fullName },
    latest: latest
      ? {
          pullNumber: latest.pullNumber,
          headSha: latest.headSha,
          score: latest.score,
          conclusion: latest.conclusion,
          counts: latest.counts,
          findings: latest.findings.length,
          createdAt: latest.createdAt,
        }
      : null,
    trend: [...reviews].reverse().map((review) => ({
      createdAt: review.createdAt,
      score: review.score,
      pullNumber: review.pullNumber,
    })),
    topRules,
    recent: reviews.slice(0, 8).map((review) => ({
      pullNumber: review.pullNumber,
      score: review.score,
      conclusion: review.conclusion,
      findings: review.findings.length,
      createdAt: review.createdAt,
    })),
    totals,
  };
}
