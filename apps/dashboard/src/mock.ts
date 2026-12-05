/**
 * Sample data for `vite dev` without a Worker, and for the public preview.
 *
 * Deterministic: one seed per repository, one clock captured at module load. Reloading the page gives
 * the same charts, and a screenshot in a test matches the next screenshot.
 */

import type { Finding, ReportReview, RepositoryListItem, RepositoryReport, Severity } from "./api.js";
import { RULES, type RuleMeta } from "./catalog.js";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const NOW = Date.UTC(2026, 11, 5, 9, 0, 0);
const WEEKS = 26;

function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function rng(seed: number): () => number {
  let state = seed || 1;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sha(seed: string): string {
  let value = hashSeed(seed);
  let out = "";
  for (let index = 0; index < 40; index += 1) {
    value = (Math.imul(value, 48271) + 11) >>> 0;
    out += (value % 16).toString(16);
  }
  return out;
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** A rule and a file that a finding of that rule plausibly lives in. */
const PATHS: Readonly<Record<string, readonly string[]>> = {
  secrets: ["src/config/env.ts", "src/integrations/stripe.ts", "scripts/deploy.sh", ".env.example", "src/lib/recaptcha.ts"],
  "agent-safety": ["AGENTS.md", "CLAUDE.md", ".cursor/rules/security.mdc", ".github/copilot-instructions.md"],
  "test-integrity": ["test/checkout.test.ts", "e2e/smoke.spec.ts", "test/api.test.ts", "test/billing.test.ts"],
  verify: [".github/workflows/ci.yml", "package.json", "turbo.json", "Makefile"],
  supabase: ["supabase/migrations/20260112_policies.sql", "supabase/migrations/20251203_orders.sql", "supabase/seed.sql"],
  dependencies: ["package.json", "pnpm-lock.yaml", "requirements.txt"],
  cicd: [".github/workflows/release.yml", ".github/workflows/pr.yml", ".github/workflows/deploy.yml"],
  containers: ["Dockerfile", "docker-compose.yml", "deploy/api.Dockerfile", "deploy/worker.Dockerfile"],
};

const RULES_BY_CATEGORY: ReadonlyMap<string, readonly RuleMeta[]> = new Map(
  [...new Set(RULES.map((rule) => rule.category))].map((category) => [
    category,
    RULES.filter((rule) => rule.category === category).sort(
      (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id),
    ),
  ]),
);

interface Profile {
  owner: string;
  name: string;
  private: boolean;
  /** Relative weight per category; they do not have to sum to one. */
  weights: Readonly<Record<string, number>>;
  /** How many findings are open at the start and at the end of the window. */
  from: number;
  to: number;
  /** A repository that keeps picking up criticals. */
  risky: boolean;
  unscanned?: boolean;
}

const PROFILES: readonly Profile[] = [
  {
    owner: "northwind",
    name: "payments-api",
    private: false,
    from: 9,
    to: 5,
    risky: true,
    weights: { supabase: 0.34, secrets: 0.2, cicd: 0.16, dependencies: 0.14, verify: 0.1, "agent-safety": 0.06 },
  },
  {
    owner: "northwind",
    name: "web-storefront",
    private: false,
    from: 7,
    to: 2,
    risky: false,
    weights: { cicd: 0.24, "test-integrity": 0.24, secrets: 0.18, dependencies: 0.18, verify: 0.16 },
  },
  {
    owner: "northwind",
    name: "mobile-android",
    private: true,
    from: 6,
    to: 4,
    risky: false,
    weights: { dependencies: 0.32, secrets: 0.24, cicd: 0.2, verify: 0.14, "test-integrity": 0.1 },
  },
  {
    owner: "northwind",
    name: "infra",
    private: true,
    from: 10,
    to: 8,
    risky: true,
    weights: { containers: 0.4, cicd: 0.26, secrets: 0.2, dependencies: 0.14 },
  },
  {
    owner: "northwind",
    name: "design-system",
    private: false,
    from: 2,
    to: 1,
    risky: false,
    weights: { cicd: 0.4, dependencies: 0.3, verify: 0.3 },
  },
  {
    owner: "northwind",
    name: "data-pipeline",
    private: true,
    from: 8,
    to: 5,
    risky: false,
    weights: { dependencies: 0.3, secrets: 0.26, verify: 0.18, "test-integrity": 0.14, "agent-safety": 0.12 },
  },
  {
    owner: "northwind",
    name: "edge-workers",
    private: false,
    from: 5,
    to: 3,
    risky: false,
    weights: { cicd: 0.3, supabase: 0.26, secrets: 0.22, verify: 0.22 },
  },
  {
    owner: "northwind",
    name: "legacy-billing",
    private: true,
    from: 11,
    to: 8,
    risky: true,
    weights: { secrets: 0.34, supabase: 0.24, dependencies: 0.2, cicd: 0.12, "test-integrity": 0.1 },
  },
  {
    owner: "northwind",
    name: "docs-site",
    private: false,
    from: 1,
    to: 0,
    risky: false,
    weights: { cicd: 0.5, dependencies: 0.3, verify: 0.2 },
  },
  {
    owner: "northwind",
    name: "labs-playground",
    private: true,
    from: 0,
    to: 0,
    risky: false,
    unscanned: true,
    weights: { secrets: 1 },
  },
];

function weightedCategory(random: () => number, weights: Readonly<Record<string, number>>): string {
  const entries = Object.entries(weights).filter(([category]) => (RULES_BY_CATEGORY.get(category)?.length ?? 0) > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let ticket = random() * total;
  for (const [category, weight] of entries) {
    ticket -= weight;
    if (ticket <= 0) return category;
  }
  return entries[0]?.[0] ?? "secrets";
}

function makeFinding(random: () => number, category: string, seed: string): Finding {
  const pool = RULES_BY_CATEGORY.get(category) ?? [];
  const rule = pool[Math.floor(random() * pool.length)] ?? RULES[0];
  const paths = PATHS[category] ?? ["src/index.ts"];
  const path = paths[Math.floor(random() * paths.length)] ?? "src/index.ts";
  const line = 3 + Math.floor(random() * 180);
  return {
    id: `fp${hashSeed(`${seed}:${rule?.id}:${path}:${line}`).toString(16)}`,
    rule: rule?.id ?? "SEC-001",
    severity: rule?.severity ?? "medium",
    path,
    line,
    title: rule?.title ?? "Finding",
  };
}

function exposureOf(finding: Finding): number {
  return finding.severity === "critical" ? 25 : finding.severity === "high" ? 10 : finding.severity === "medium" ? 3 : 1;
}

function scoreFrom(findings: readonly Finding[], random: () => number): number {
  const exposure = findings.reduce((sum, finding) => sum + exposureOf(finding), 0);
  const jitter = Math.round(random() * 3);
  return Math.max(24, Math.min(100, Math.round(100 - exposure * 0.62 - jitter)));
}

function at(base: number, week: number, dayOffset: number, hour: number): string {
  const stamp = base + week * WEEK + dayOffset * DAY + hour * 3_600_000;
  // A pull request in the last week can land a few days past the clock: keep it in the window
  // instead of stacking several reviews on the same minute.
  return new Date(stamp > NOW ? stamp - WEEK : stamp).toISOString();
}

function buildReviews(profile: Profile): ReportReview[] {
  if (profile.unscanned) return [];
  const random = rng(hashSeed(`${profile.owner}/${profile.name}`));
  const windowStart = NOW - (WEEKS - 1) * WEEK;
  const reviews: ReportReview[] = [];
  const open: Finding[] = [];
  let pullNumber = 120 + Math.floor(random() * 200);

  // Each team runs its weekly scan on its own day, one to four days before the clock, so the
  // newest scan is recent without ever landing in the future.
  const scanDay = -(1 + (hashSeed(profile.name) % 4));
  const criticalCap = profile.risky ? 1 : 0;
  const highCap = profile.risky ? 3 : 2;

  /** Pick a finding that respects the severity mix a team of this quality would tolerate. */
  const addFinding = (seed: string, allowCritical = false): Finding => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const category = weightedCategory(random, profile.weights);
      const candidate = makeFinding(random, category, `${seed}:${attempt}`);
      const criticals = open.filter((finding) => finding.severity === "critical").length;
      const highs = open.filter((finding) => finding.severity === "high").length;
      if (candidate.severity === "critical" && (!allowCritical || criticals >= criticalCap)) continue;
      if (candidate.severity === "high" && highs >= highCap) continue;
      return candidate;
    }
    return makeFinding(random, "test-integrity", seed);
  };

  for (let index = 0; index < profile.from; index += 1) {
    open.push(addFinding(`${profile.name}:seed:${index}`));
  }

  for (let week = 0; week < WEEKS; week += 1) {
    const progress = week / (WEEKS - 1);
    const target = Math.round(profile.from + (profile.to - profile.from) * progress);

    // Remediation is bursty: a team does nothing for a while, then closes four in one sprint.
    if (random() < 0.3) {
      const burst = 2 + Math.floor(random() * 2);
      for (let index = 0; index < burst && open.length > 1; index += 1) {
        const removable = open.findIndex((finding) => finding.severity !== "critical");
        if (removable === -1) break;
        open.splice(removable, 1);
      }
    }
    while (open.length > target) {
      const removable = open.findIndex((finding) => finding.severity !== "critical");
      if (removable === -1) break;
      open.splice(removable, 1);
    }
    // A regression lands: a dependency, a workflow or a config change brings something back.
    if (random() < (profile.risky ? 0.45 : 0.28)) {
      open.push(addFinding(`${profile.name}:week:${week}`, random() < 0.2));
    }
    while (open.length < target) open.push(addFinding(`${profile.name}:fill:${week}:${open.length}`));

    // One critical stays alive on the bad repositories, which is the story the page is telling.
    if (profile.risky && !open.some((finding) => finding.severity === "critical")) {
      open.push(addFinding(`${profile.name}:critical:${week}`, true));
    }

    const scanAt = at(windowStart, week, scanDay, 6);
    const scanFindings = open.map((finding) => ({ ...finding }));
    reviews.push({
      pullNumber: null,
      headSha: sha(`${profile.name}:${scanAt}:head`),
      commitSha: sha(`${profile.name}:${scanAt}`),
      pass: "scheduled",
      ref: "refs/heads/main",
      agentAuthored: false,
      score: scoreFrom(scanFindings, random),
      conclusion: scanFindings.some((finding) => finding.severity === "critical") ? "failure" : "neutral",
      counts: countOf(scanFindings),
      createdAt: scanAt,
      findings: scanFindings,
    });

    // Pull requests through the week: mostly clean diffs, occasionally one finding.
    const pullCount = 2 + Math.floor(random() * 4);
    for (let pull = 0; pull < pullCount; pull += 1) {
      pullNumber += 1;
      const createdAt = at(windowStart, week, 1 + Math.floor(random() * 4), 9 + Math.floor(random() * 8));
      const findingCount = random() < 0.72 ? 0 : 1;
      const findings: Finding[] = [];
      for (let index = 0; index < findingCount; index += 1) {
        const category = weightedCategory(random, profile.weights);
        findings.push(makeFinding(random, category, `${profile.name}:pr:${pullNumber}:${index}`));
      }
      reviews.push({
        pullNumber,
        headSha: sha(`${profile.name}:${pullNumber}:head`),
        commitSha: sha(`${profile.name}:${pullNumber}:${createdAt}`),
        pass: "pr",
        ref: `refs/pull/${pullNumber}/head`,
        agentAuthored: random() < 0.35,
        score: findings.length === 0 ? 96 + Math.floor(random() * 4) : Math.min(99, scoreFrom(findings, random) + 8),
        conclusion: findings.some((finding) => finding.severity === "critical") ? "failure" : "neutral",
        counts: countOf(findings),
        createdAt,
        findings,
      });
    }

    // Every few weeks a push to main is scored as a commit pass.
    if (week % 3 === 2) {
      const createdAt = at(windowStart, week, 5, 14);
      const findings: Finding[] = [];
      if (random() < 0.5) {
        findings.push(makeFinding(random, weightedCategory(random, profile.weights), `${profile.name}:push:${week}`));
      }
      reviews.push({
        pullNumber: null,
        headSha: sha(`${profile.name}:push:${week}:head`),
        commitSha: sha(`${profile.name}:push:${week}`),
        pass: "commit",
        ref: "refs/heads/main",
        agentAuthored: random() < 0.2,
        score: findings.length === 0 ? 100 : Math.min(99, scoreFrom(findings, random) + 10),
        conclusion: "neutral",
        counts: countOf(findings),
        createdAt,
        findings,
      });
    }
  }

  return reviews.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function countOf(findings: readonly Finding[]): ReportReview["counts"] {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

const reports = new Map<string, RepositoryReport>();

function reportFor(profile: Profile): RepositoryReport {
  const reviews = buildReviews(profile);
  return {
    repository: {
      owner: profile.owner,
      name: profile.name,
      fullName: `${profile.owner}/${profile.name}`,
      isPrivate: profile.private,
    },
    reviews,
    generatedAt: new Date(NOW).toISOString(),
  };
}

function profileFor(fullName: string, input: string): Profile {
  return {
    owner: fullName.split("/")[0] ?? "northwind",
    name: fullName.split("/")[1] ?? "repository",
    private: false,
    from: 2 + (hashSeed(input) % 5),
    to: 2 + (hashSeed(input) % 3),
    risky: false,
    weights: { secrets: 0.24, cicd: 0.24, dependencies: 0.2, "test-integrity": 0.16, verify: 0.16 },
  };
}

export function mockReport(fullName: string): RepositoryReport {
  const cached = reports.get(fullName.toLowerCase());
  if (cached) return cached;

  const profile = PROFILES.find((candidate) => `${candidate.owner}/${candidate.name}` === fullName) ??
    profileFor(fullName, fullName);
  const report = reportFor(profile);
  reports.set(fullName.toLowerCase(), report);
  return report;
}

function latestOf(review: ReportReview | null | undefined): RepositoryListItem["latest"] {
  if (!review) return null;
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

export const MOCK_REPOSITORIES: RepositoryListItem[] = PROFILES.map((profile) => {
  const report = mockReport(`${profile.owner}/${profile.name}`);
  return {
    owner: profile.owner,
    name: profile.name,
    fullName: `${profile.owner}/${profile.name}`,
    isPrivate: profile.private,
    latest: latestOf(report.reviews[0]),
    latestScan: latestOf(
      report.reviews.find((review) => review.pass === "scheduled" || review.pass === "manual" || review.pass === "local"),
    ),
  };
});

/** A list row for a repository that is not in the sample estate (added by hand in sample mode). */
export function mockListItem(fullName: string, isPrivate = false): RepositoryListItem {
  const report = mockReport(fullName);
  return {
    owner: fullName.split("/")[0] ?? "northwind",
    name: fullName.split("/")[1] ?? "repository",
    fullName,
    isPrivate,
    latest: latestOf(report.reviews[0]),
    latestScan: latestOf(
      report.reviews.find((review) => review.pass === "scheduled" || review.pass === "manual" || review.pass === "local"),
    ),
  };
}

export const MOCK_NOW = NOW;
