/** Sample data for `vite dev` without a Worker, and for the public preview. Clearly labelled in the UI. */

import type { RepositoryRef, RepositorySummary } from "./api.js";

const now = Date.now();
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

export const MOCK_REPOSITORIES: RepositoryRef[] = [
  { owner: "acme", name: "storefront", fullName: "acme/storefront" },
  { owner: "acme", name: "billing-api", fullName: "acme/billing-api" },
];

export const MOCK_SUMMARY: RepositorySummary = {
  repository: { owner: "acme", name: "storefront", fullName: "acme/storefront" },
  latest: {
    pullNumber: 148,
    headSha: "9f2c1ab",
    score: 78,
    conclusion: "failure",
    counts: { critical: 1, high: 1, medium: 2, low: 1 },
    findings: 5,
    createdAt: hoursAgo(0.4),
  },
  trend: [
    { createdAt: hoursAgo(96), score: 92, pullNumber: 131 },
    { createdAt: hoursAgo(72), score: 88, pullNumber: 134 },
    { createdAt: hoursAgo(48), score: 95, pullNumber: 139 },
    { createdAt: hoursAgo(26), score: 84, pullNumber: 143 },
    { createdAt: hoursAgo(9), score: 81, pullNumber: 145 },
    { createdAt: hoursAgo(0.4), score: 78, pullNumber: 148 },
  ],
  topRules: [
    { rule: "secrets/aws-access-key", count: 2 },
    { rule: "supabase/rls-missing", count: 2 },
    { rule: "deps/osv", count: 1 },
    { rule: "ai/missing-auth", count: 1 },
    { rule: "supabase/policy-open", count: 1 },
  ],
  recent: [
    { pullNumber: 148, score: 78, conclusion: "failure", findings: 5, createdAt: hoursAgo(0.4) },
    { pullNumber: 145, score: 81, conclusion: "failure", findings: 3, createdAt: hoursAgo(9) },
    { pullNumber: 143, score: 84, conclusion: "neutral", findings: 2, createdAt: hoursAgo(26) },
    { pullNumber: 139, score: 95, conclusion: "neutral", findings: 1, createdAt: hoursAgo(48) },
    { pullNumber: 134, score: 88, conclusion: "neutral", findings: 2, createdAt: hoursAgo(72) },
    { pullNumber: 131, score: 92, conclusion: "neutral", findings: 1, createdAt: hoursAgo(96) },
  ],
  totals: { reviews: 6, findings: 14, critical: 2, high: 4, medium: 6, low: 2 },
};
