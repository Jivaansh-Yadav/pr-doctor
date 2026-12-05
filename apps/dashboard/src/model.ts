/**
 * The analytics: pure functions over stored reviews. No React, no fetch, no Date.now() except a
 * default — a test can pin the clock and get the same answer twice.
 *
 * Two ideas hold the page together:
 * - a *panel* is one rule family, scored like a lab result: within range, watch, out of range;
 * - a *prescription* is one rule with open findings, written as an action with a link to the exact
 *   commit and line that needs the change.
 */

import type {
  Finding,
  Pass,
  ReportReview,
  RepositoryLatest,
  RepositoryListItem,
  RepositoryReport,
  Severity,
  SeverityCounts,
} from "./api.js";
import { ACTIVE_CATEGORIES, RULE_BY_ID, categoryBlurb } from "./catalog.js";
import { ageInDays, clamp, gradeOf, toneOf } from "./format.js";

export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

export const SEVERITY_LABEL: Readonly<Record<Severity, string>> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

/** Mirrors the score penalty in docs/Rules.md; the panel score uses the same weights. */
export const SEVERITY_WEIGHT: Readonly<Record<Severity, number>> = {
  critical: 25,
  high: 10,
  medium: 3,
  low: 1,
  info: 0,
};

export const PASS_LABEL: Readonly<Record<Pass, string>> = {
  pr: "Pull request",
  commit: "Commit",
  scheduled: "Scheduled scan",
  manual: "Manual run",
  local: "Local run",
};

const DOCS_BASE =
  (import.meta.env.VITE_DOCS_BASE as string | undefined) ??
  "https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/Rules.md";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

export function emptyCounts(): SeverityCounts {
  return { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
}

export function addCounts(target: SeverityCounts, finding: Finding): void {
  if (finding.severity in target) target[finding.severity] += 1;
}

export function countSeverities(findings: readonly Finding[]): SeverityCounts {
  const counts = emptyCounts();
  for (const finding of findings) addCounts(counts, finding);
  return counts;
}

export function totalFindings(counts: SeverityCounts): number {
  return counts.critical + counts.high + counts.medium + counts.low + counts.info;
}

/** Exposure: what the open findings cost, on the same scale as the score. */
export function exposureOf(counts: SeverityCounts): number {
  return SEVERITIES.reduce((sum, severity) => sum + counts[severity] * SEVERITY_WEIGHT[severity], 0);
}

export function worstSeverity(counts: SeverityCounts): Severity | null {
  return SEVERITIES.find((severity) => counts[severity] > 0) ?? null;
}

/**
 * A pass that read the whole repository. A pull request scores a diff and a commit pass scores the
 * commits that were pushed, so neither is evidence about the state of the default branch.
 */
export function isFullScan(review: ReportReview): boolean {
  return review.pass === "scheduled" || review.pass === "manual" || review.pass === "local";
}

export function docsUrl(ruleId: string): string {
  return `${DOCS_BASE}#${ruleId.toLowerCase()}`;
}

export function commitUrl(fullName: string, sha: string): string {
  return `https://github.com/${fullName}/commit/${sha}`;
}

export function pullRequestUrl(fullName: string, number: number): string {
  return `https://github.com/${fullName}/pull/${number}`;
}

export function fileUrl(fullName: string, sha: string, path: string, line: number): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${fullName}/blob/${sha}/${encoded}#L${line}`;
}

// ---------------------------------------------------------------------------------------------
// panels
// ---------------------------------------------------------------------------------------------

export type PanelStatus = "critical" | "attention" | "watch" | "normal";

export const PANEL_STATUS_LABEL: Readonly<Record<PanelStatus, string>> = {
  critical: "Action needed",
  attention: "Out of range",
  watch: "Watch",
  normal: "Within range",
};

export interface Panel {
  category: string;
  label: string;
  blurb: string;
  status: PanelStatus;
  score: number;
  findings: number;
  counts: SeverityCounts;
  rules: string[];
  lastSeen: string | null;
  /** Findings introduced per week over the window, oldest first. */
  spark: number[];
}

function statusOf(counts: SeverityCounts): PanelStatus {
  if (counts.critical > 0) return "critical";
  if (counts.high > 0) return "attention";
  if (counts.medium >= 3 || counts.medium + counts.low >= 5) return "attention";
  if (counts.medium > 0 || counts.low > 0) return "watch";
  return "normal";
}

function weekStarts(endIso: string, weeks: number): number[] {
  const end = new Date(endIso).getTime();
  // Align to the start of the UTC day so a bucket does not shift with the reader's timezone.
  const endDay = Math.floor(end / DAY) * DAY;
  const lastStart = endDay - 6 * DAY;
  return Array.from({ length: weeks }, (_, index) => lastStart - (weeks - 1 - index) * WEEK);
}

export interface WeekBucket {
  start: string;
  reviews: number;
  score: number | null;
  findings: SeverityCounts;
  introduced: number;
}

export interface DayCell {
  day: string;
  findings: number;
  reviews: number;
}

export interface Series {
  /** Oldest first: the order a chart reads. */
  points: Array<{ at: string; score: number; findings: number; pullNumber: number | null; pass: Pass }>;
  weeks: WeekBucket[];
  days: DayCell[];
  /** Score at the start of the window and now, for the trend sentence. */
  scoreThen: number | null;
  scoreNow: number;
}

function buildSeries(reviews: readonly ReportReview[], weeks: number): Series {
  const ordered = [...reviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latest = ordered[ordered.length - 1];
  const endIso = latest?.createdAt ?? new Date(0).toISOString();
  const starts = weekStarts(endIso, weeks);
  const firstStart = starts[0] ?? 0;

  const buckets: WeekBucket[] = starts.map((start) => ({
    start: new Date(start).toISOString(),
    reviews: 0,
    score: null,
    findings: emptyCounts(),
    introduced: 0,
  }));
  const scoreSums = starts.map(() => ({ total: 0, count: 0 }));

  const days = new Map<string, DayCell>();
  for (let index = 0; index < weeks * 7; index += 1) {
    const day = new Date(firstStart + index * DAY).toISOString().slice(0, 10);
    days.set(day, { day, findings: 0, reviews: 0 });
  }

  for (const review of ordered) {
    const at = new Date(review.createdAt).getTime();
    if (at < firstStart) continue;
    const bucketIndex = Math.min(buckets.length - 1, Math.floor((at - firstStart) / WEEK));
    const bucket = buckets[bucketIndex];
    const sum = scoreSums[bucketIndex];
    if (bucket && sum) {
      bucket.reviews += 1;
      sum.total += review.score;
      sum.count += 1;
      for (const finding of review.findings) {
        addCounts(bucket.findings, finding);
        bucket.introduced += 1;
      }
    }
    const cell = days.get(new Date(at).toISOString().slice(0, 10));
    if (cell) {
      cell.findings += review.findings.length;
      cell.reviews += 1;
    }
  }

  for (const [index, bucket] of buckets.entries()) {
    const sum = scoreSums[index];
    if (sum && sum.count > 0) bucket.score = Math.round(sum.total / sum.count);
  }

  const window = ordered.filter((review) => new Date(review.createdAt).getTime() >= firstStart);
  const scoreThen = window[0]?.score ?? null;

  return {
    points: ordered.map((review) => ({
      at: review.createdAt,
      score: review.score,
      findings: review.findings.length,
      pullNumber: review.pullNumber,
      pass: review.pass,
    })),
    weeks: buckets,
    days: [...days.values()],
    scoreThen,
    scoreNow: latest?.score ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------
// the report
// ---------------------------------------------------------------------------------------------

export interface LedgerFinding extends Finding {
  category: string;
  ruleTitle: string;
  docsUrl: string;
  commitSha: string;
  commitUrl: string;
  fileUrl: string;
  firstSeen: string;
  ageDays: number;
  pullNumber: number | null;
  pass: Pass;
}

export type Priority = "now" | "week" | "sprint" | "backlog";

export const PRIORITY_LABEL: Readonly<Record<Priority, string>> = {
  now: "Fix now",
  week: "This week",
  sprint: "This sprint",
  backlog: "Backlog",
};

export interface Prescription {
  rule: string;
  ruleTitle: string;
  category: string;
  severity: Severity;
  count: number;
  priority: Priority;
  /** What the rule catches, from the rule's own docs. */
  catches: string;
  /** What to do, from the rule's own docs. */
  fix: string;
  files: Array<{ path: string; line: number; sha: string }>;
  docsUrl: string;
  firstUrl: string;
  firstSeen: string;
}

export interface FileRow {
  path: string;
  findings: number;
  counts: SeverityCounts;
}

export interface CommitRow {
  sha: string;
  pass: Pass;
  at: string;
  score: number;
  findings: number;
  pullNumber: number | null;
  /** The pull request this pass scored, when it scored one. */
  pullUrl: string | null;
  url: string;
}

export interface ReportStats {
  reviews: number;
  fullScans: number;
  findingsIntroduced: number;
  findingsClosed: number;
  meanScore: number;
  bestScore: number;
  worstScore: number;
  cleanReviews: number;
  passRate: number;
}

export interface Report {
  repository: RepositoryReport["repository"];
  fullName: string;
  generatedAt: string;
  latest: ReportReview | null;
  previous: ReportReview | null;
  delta: number;
  score: number;
  grade: string;
  tone: "good" | "warn" | "bad";
  /** The review the open findings are read from: the newest full scan, or the newest review. */
  scan: ReportReview | null;
  scanIsFull: boolean;
  panels: Panel[];
  ledger: LedgerFinding[];
  prescriptions: Prescription[];
  files: FileRow[];
  commits: CommitRow[];
  series: Series;
  counts: SeverityCounts;
  openFindings: number;
  exposure: number;
  stats: ReportStats;
  verdict: "healthy" | "watch" | "at-risk" | "critical";
  headline: string;
  diagnosis: Array<{ tone: "good" | "warn" | "bad" | "neutral"; text: string }>;
  nextAction: string | null;
  /** Days since the newest review, at the time the report was generated. */
  freshnessDays: number;
}

function firstSeenIndex(reviews: readonly ReportReview[]): Map<string, { at: string; review: ReportReview }> {
  const seen = new Map<string, { at: string; review: ReportReview }>();
  for (const review of reviews) {
    for (const finding of review.findings) {
      const current = seen.get(finding.id);
      if (!current || current.at > review.createdAt) seen.set(finding.id, { at: review.createdAt, review });
    }
  }
  return seen;
}

function priorityOf(severity: Severity, count: number): Priority {
  if (severity === "critical") return "now";
  if (severity === "high") return "week";
  if (severity === "medium") return count >= 3 ? "week" : "sprint";
  return "backlog";
}

function prescriptionFor(rule: string, findings: LedgerFinding[]): Prescription {
  const meta = RULE_BY_ID.get(rule);
  const severity = findings[0]?.severity ?? "low";
  const files = findings.slice(0, 6).map((finding) => ({ path: finding.path, line: finding.line, sha: finding.commitSha }));
  return {
    rule,
    ruleTitle: meta?.title ?? findings[0]?.title ?? rule,
    category: meta?.category ?? findings[0]?.category ?? "hygiene",
    severity,
    count: findings.length,
    priority: priorityOf(severity, findings.length),
    catches: meta?.catches ?? "",
    fix: meta?.fix ?? "Open the finding and fix the line it points at.",
    files,
    docsUrl: docsUrl(rule),
    firstUrl: findings[0]?.fileUrl ?? "",
    firstSeen: findings.reduce((oldest, finding) => (finding.firstSeen < oldest ? finding.firstSeen : oldest), findings[0]?.firstSeen ?? ""),
  };
}

function buildPanels(reviews: readonly ReportReview[], open: readonly LedgerFinding[], series: Series): Panel[] {
  // One pass over the window: category × week, so a panel's sparkline agrees with the big chart.
  const weekCounts = new Map<string, number[]>();
  for (const review of reviews) {
    const at = new Date(review.createdAt).getTime();
    const index = series.weeks.findIndex((bucket) => {
      const start = new Date(bucket.start).getTime();
      return at >= start && at < start + WEEK;
    });
    if (index === -1) continue;
    for (const finding of review.findings) {
      const category = RULE_BY_ID.get(finding.rule)?.category ?? "hygiene";
      const row = weekCounts.get(category) ?? new Array<number>(series.weeks.length).fill(0);
      row[index] = (row[index] ?? 0) + 1;
      weekCounts.set(category, row);
    }
  }

  return ACTIVE_CATEGORIES.map((category) => {
    const findings = open.filter((finding) => finding.category === category.id);
    const counts = countSeverities(findings);
    const spark = weekCounts.get(category.id) ?? new Array<number>(series.weeks.length).fill(0);

    const lastSeen = findings.reduce<string | null>(
      (newest, finding) => (newest === null || finding.firstSeen > newest ? finding.firstSeen : newest),
      null,
    );

    return {
      category: category.id,
      label: category.label,
      blurb: categoryBlurb(category.id),
      status: statusOf(counts),
      score: clamp(100 - exposureOf(counts)),
      findings: findings.length,
      counts,
      rules: [...new Set(findings.map((finding) => finding.rule))].sort(),
      lastSeen,
      spark,
    };
  });
}

function buildStats(reviews: readonly ReportReview[], series: Series): ReportStats {
  const ordered = [...reviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const scores = ordered.map((review) => review.score);
  const fullScans = ordered.filter(isFullScan);

  let closed = 0;
  for (let index = 1; index < fullScans.length; index += 1) {
    const previous = fullScans[index - 1];
    const current = fullScans[index];
    if (!previous || !current) continue;
    const kept = new Set(current.findings.map((finding) => finding.id));
    closed += previous.findings.filter((finding) => !kept.has(finding.id)).length;
  }

  // A full scan re-reports what is already open; only diff passes introduce anything.
  const findingsIntroduced = ordered
    .filter((review) => !isFullScan(review))
    .reduce((sum, review) => sum + review.findings.length, 0);

  return {
    reviews: ordered.length,
    fullScans: fullScans.length,
    findingsIntroduced,
    findingsClosed: closed,
    meanScore: scores.length === 0 ? 0 : Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length),
    bestScore: scores.length === 0 ? 0 : Math.max(...scores),
    worstScore: scores.length === 0 ? 0 : Math.min(...scores),
    cleanReviews: ordered.filter((review) => review.findings.length === 0).length,
    passRate: series.points.length === 0 ? 0 : Math.round((ordered.filter((review) => review.score >= 90).length / ordered.length) * 100),
  };
}

function verdictOf(score: number, counts: SeverityCounts): Report["verdict"] {
  if (counts.critical > 0) return "critical";
  if (score < 70) return "at-risk";
  if (score < 90 || counts.high > 0) return "watch";
  return "healthy";
}

export function buildReport(report: RepositoryReport, now: number = Date.now()): Report {
  const fullName = report.repository.fullName;
  const newestFirst = [...report.reviews].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const latest = newestFirst[0] ?? null;
  const scan = newestFirst.find(isFullScan) ?? latest;
  const scanIsFull = scan !== null && isFullScan(scan);
  // The repository's score is the last full scan. A pull request scores a diff, and a clean diff on a
  // repository with open criticals must not read as 100/100. Falls back to the newest review.
  const previous = (scan ? newestFirst.filter((review) => review.createdAt < scan.createdAt) : []).find(
    (review) => (scanIsFull ? isFullScan(review) : true),
  ) ?? null;

  const seen = firstSeenIndex(newestFirst);
  const ledger: LedgerFinding[] = (scan?.findings ?? []).map((finding) => {
    const meta = RULE_BY_ID.get(finding.rule);
    const first = seen.get(finding.id);
    return {
      ...finding,
      category: meta?.category ?? "hygiene",
      ruleTitle: meta?.title ?? finding.title,
      docsUrl: docsUrl(finding.rule),
      commitSha: scan?.commitSha ?? "",
      commitUrl: scan ? commitUrl(fullName, scan.commitSha) : "",
      fileUrl: scan ? fileUrl(fullName, scan.commitSha, finding.path, finding.line) : "",
      firstSeen: first?.at ?? scan?.createdAt ?? report.generatedAt,
      ageDays: ageInDays(first?.at ?? scan?.createdAt ?? report.generatedAt, now),
      pullNumber: scan?.pullNumber ?? null,
      pass: scan?.pass ?? "manual",
    };
  });

  const byRule = new Map<string, LedgerFinding[]>();
  for (const finding of ledger) {
    const list = byRule.get(finding.rule) ?? [];
    list.push(finding);
    byRule.set(finding.rule, list);
  }

  const prescriptions = [...byRule.entries()]
    .map(([rule, findings]) => prescriptionFor(rule, findings))
    .sort(
      (a, b) =>
        SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
        b.count - a.count ||
        a.rule.localeCompare(b.rule),
    );

  const fileMap = new Map<string, FileRow>();
  for (const finding of ledger) {
    const row = fileMap.get(finding.path) ?? { path: finding.path, findings: 0, counts: emptyCounts() };
    row.findings += 1;
    addCounts(row.counts, finding);
    fileMap.set(finding.path, row);
  }

  const files = [...fileMap.values()].sort(
    (a, b) => exposureOf(b.counts) - exposureOf(a.counts) || b.findings - a.findings,
  );

  const series = buildSeries(newestFirst, 12);
  const counts = countSeverities(ledger);
  const score = scan?.score ?? 0;
  const delta = latest && previous ? latest.score - previous.score : 0;
  const stats = buildStats(newestFirst, series);
  const verdict = verdictOf(score, counts);
  const freshnessDays = scan ? ageInDays(scan.createdAt, now) : Number.POSITIVE_INFINITY;

  const reportModel: Report = {
    repository: report.repository,
    fullName,
    generatedAt: report.generatedAt,
    latest,
    previous,
    delta,
    score,
    grade: gradeOf(score),
    tone: toneOf(score),
    scan,
    scanIsFull,
    panels: [] as Panel[],
    ledger,
    prescriptions,
    files,
    commits: newestFirst
      .filter((review) => review.commitSha !== "")
      .map((review) => ({
        sha: review.commitSha,
        pass: review.pass,
        at: review.createdAt,
        score: review.score,
        findings: review.findings.length,
        pullNumber: review.pullNumber,
        pullUrl: review.pullNumber === null ? null : pullRequestUrl(fullName, review.pullNumber),
        url: commitUrl(fullName, review.commitSha),
      })),
    series,
    counts,
    openFindings: ledger.length,
    exposure: exposureOf(counts),
    stats,
    verdict,
    headline: "",
    diagnosis: [],
    nextAction: null,
    freshnessDays,
  };

  reportModel.panels = buildPanels(newestFirst, ledger, series);
  const copy = describe(reportModel);
  reportModel.headline = copy.headline;
  reportModel.diagnosis = copy.diagnosis;
  reportModel.nextAction = copy.nextAction;
  return reportModel;
}

/** The prose is derived from numbers, so it can never disagree with the chart next to it. */
function describe(report: Report): { headline: string; diagnosis: Report["diagnosis"]; nextAction: string | null } {
  const name = report.repository.name;
  const trendWord = report.delta > 0 ? "up" : report.delta < 0 ? "down" : "flat";
  const headline =
    report.stats.reviews === 0
      ? `${report.fullName} has no reviews yet.`
      : report.delta === 0
        ? `${name} scores ${report.score}/100 (${report.grade}), unchanged since the previous full scan.`
        : `${name} scores ${report.score}/100 (${report.grade}), ${trendWord} ${Math.abs(report.delta)} ${Math.abs(report.delta) === 1 ? "point" : "points"} since the previous full scan.`;

  const diagnosis: Report["diagnosis"] = [];
  const worst = report.panels
    .filter((panel) => panel.status !== "normal")
    .sort((a, b) => exposureOf(b.counts) - exposureOf(a.counts))[0];

  if (report.counts.critical > 0) {
    const first = report.prescriptions.find((item) => item.severity === "critical");
    diagnosis.push({
      tone: "bad",
      text: `${report.counts.critical} critical ${report.counts.critical === 1 ? "finding is" : "findings are"} open${first ? `, led by ${first.rule} on ${first.files[0]?.path ?? "the default branch"}` : ""}.`,
    });
  } else if (report.counts.high > 0) {
    diagnosis.push({
      tone: "warn",
      text: `No critical findings. ${report.counts.high} high-severity ${report.counts.high === 1 ? "finding remains" : "findings remain"} open across ${report.prescriptions.length} ${report.prescriptions.length === 1 ? "rule" : "rules"}.`,
    });
  } else if (report.stats.reviews > 0) {
    diagnosis.push({ tone: "good", text: "Nothing critical or high is open on the scanned branch." });
  }

  if (worst) {
    const count = worst.findings;
    diagnosis.push({
      tone: worst.status === "critical" ? "bad" : worst.status === "attention" ? "warn" : "neutral",
      text: `${worst.label} is the weakest panel: ${count} open ${count === 1 ? "finding" : "findings"}${worst.counts.high > 0 ? `, ${worst.counts.high} high` : ""}.`,
    });
  }

  if (report.stats.reviews > 0) {
    diagnosis.push({
      tone: report.series.scoreThen !== null && report.score >= report.series.scoreThen ? "good" : "warn",
      text: `${report.stats.reviews} ${report.stats.reviews === 1 ? "review" : "reviews"} in the window, ${report.stats.cleanReviews} clean, ${report.stats.findingsIntroduced} findings raised and ${report.stats.findingsClosed} closed by later scans.`,
    });
  }

  if (report.scanIsFull && report.scan) {
    diagnosis.push({
      tone: "neutral",
      text: `Open findings come from the ${PASS_LABEL[report.scan.pass].toLowerCase()} on ${report.scan.commitSha.slice(0, 7)}, ${report.freshnessDays === 0 ? "today" : `${report.freshnessDays} days ago`}.`,
    });
  } else if (report.scan) {
    diagnosis.push({
      tone: "neutral",
      text: `No full scan is stored, so the ledger is read from pull request #${report.scan.pullNumber ?? "—"}: it covers that diff, not the whole repository.`,
    });
  }

  const nextAction = report.prescriptions[0]
    ? `${report.prescriptions[0].rule} — ${report.prescriptions[0].ruleTitle} (${report.prescriptions[0].count} ${report.prescriptions[0].count === 1 ? "place" : "places"}).`
    : report.stats.reviews === 0
      ? "Run a scan to open the chart."
      : null;

  return { headline, diagnosis: diagnosis.slice(0, 4), nextAction };
}

// ---------------------------------------------------------------------------------------------
// the portfolio
// ---------------------------------------------------------------------------------------------

export interface PortfolioBand {
  label: string;
  min: number;
  max: number;
  count: number;
}

export interface Portfolio {
  total: number;
  scanned: number;
  unscanned: number;
  healthy: number;
  watch: number;
  atRisk: number;
  averageScore: number;
  medianScore: number;
  counts: SeverityCounts;
  openFindings: number;
  exposure: number;
  distribution: PortfolioBand[];
  watchlist: RepositoryListItem[];
  recent: Array<{ fullName: string; at: string; score: number; findings: number }>;
  headline: string;
  /** Days since the least recently scanned repository was seen; null when nothing was scanned. */
  staleAfter: number | null;
}

/** The assessment, not the last activity: a clean pull request says nothing about the branch. */
export function assessmentOf(item: RepositoryListItem): RepositoryLatest | null {
  return item.latestScan ?? item.latest;
}

export function riskOf(item: RepositoryListItem): number {
  const latest = assessmentOf(item);
  if (!latest) return 0;
  const counts = latest.counts;
  return counts.critical * 40 + counts.high * 12 + counts.medium * 3 + counts.low + Math.max(0, 90 - latest.score) * 0.5;
}

export function buildPortfolio(items: readonly RepositoryListItem[], now: number = Date.now()): Portfolio {
  const scanned = items.filter((item) => assessmentOf(item) !== null);
  const scores = scanned.map((item) => assessmentOf(item)?.score ?? 0).sort((a, b) => a - b);
  const counts = emptyCounts();
  for (const item of scanned) {
    const latest = assessmentOf(item);
    if (!latest) continue;
    for (const severity of SEVERITIES) counts[severity] += latest.counts[severity];
  }

  const bands: PortfolioBand[] = [
    { label: "Healthy", min: 90, max: 101, count: 0 },
    { label: "Stable", min: 75, max: 90, count: 0 },
    { label: "Watch", min: 60, max: 75, count: 0 },
    { label: "At risk", min: 0, max: 60, count: 0 },
  ];
  for (const score of scores) {
    const band = bands.find((candidate) => score >= candidate.min && score < candidate.max);
    if (band) band.count += 1;
  }

  const averageScore = scores.length === 0 ? 0 : Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length);
  const medianScore = scores.length === 0 ? 0 : (scores[Math.floor((scores.length - 1) / 2)] ?? 0);

  const watchlist = [...items].sort((a, b) => riskOf(b) - riskOf(a) || a.fullName.localeCompare(b.fullName));

  const recent = scanned
    .map((item) => ({
      fullName: item.fullName,
      at: item.latest?.createdAt ?? "",
      score: item.latest?.score ?? 0,
      findings: item.latest?.findings ?? 0,
    }))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6);

  const atRisk = scanned.filter((item) => (assessmentOf(item)?.counts.critical ?? 0) > 0 || (assessmentOf(item)?.score ?? 0) < 70).length;
  const healthy = scanned.filter((item) => (assessmentOf(item)?.score ?? 0) >= 90).length;
  const watch = scanned.length - healthy - atRisk;

  const staleAfter =
    scanned.length === 0
      ? null
      : Math.max(...scanned.map((item) => ageInDays(assessmentOf(item)?.createdAt ?? "", now)));

  const headline =
    items.length === 0
      ? "No repositories are being watched yet."
      : `${items.length} ${items.length === 1 ? "repository" : "repositories"}, ${healthy} healthy, ${atRisk} needing attention. ${counts.critical + counts.high} critical and high findings are open across the portfolio.`;

  return {
    total: items.length,
    scanned: scanned.length,
    unscanned: items.length - scanned.length,
    healthy,
    watch: Math.max(0, watch),
    atRisk,
    averageScore,
    medianScore,
    counts,
    openFindings: totalFindings(counts),
    exposure: exposureOf(counts),
    distribution: bands,
    watchlist,
    recent,
    headline,
    staleAfter,
  };
}

export interface PortfolioAction {
  rule: string;
  ruleTitle: string;
  severity: Severity;
  count: number;
  repositories: string[];
  fix: string;
  docsUrl: string;
}

/** Roll the prescriptions of several reports into one list, deduped by rule. */
export function portfolioActions(reports: readonly Report[], limit = 6): PortfolioAction[] {
  const byRule = new Map<string, PortfolioAction>();
  for (const report of reports) {
    for (const item of report.prescriptions) {
      const existing = byRule.get(item.rule);
      if (existing) {
        existing.count += item.count;
        if (!existing.repositories.includes(report.fullName)) existing.repositories.push(report.fullName);
        if (SEVERITIES.indexOf(item.severity) < SEVERITIES.indexOf(existing.severity)) existing.severity = item.severity;
      } else {
        byRule.set(item.rule, {
          rule: item.rule,
          ruleTitle: item.ruleTitle,
          severity: item.severity,
          count: item.count,
          repositories: [report.fullName],
          fix: item.fix,
          docsUrl: item.docsUrl,
        });
      }
    }
  }

  return [...byRule.values()]
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.count - a.count)
    .slice(0, limit);
}
