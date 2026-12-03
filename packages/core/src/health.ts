/**
 * The Repo Health Report: one issue that a scheduled scan keeps up to date.
 *
 * A scan has no pull request to comment on and no conversation to answer in, so it needs a place to
 * write that a maintainer will actually look at. It also needs memory: "is this getting worse?" is
 * the question a weekly report exists to answer, and an Action has no database between runs. Both
 * are solved the same way — the report carries its own previous state in a hidden marker, and the
 * next run reads it back out of the issue body.
 *
 * The marker is deliberately parseable rather than pretty: a score, the finding ids and a timestamp.
 * Comparing ids is what separates "new since the last scan" from "still there", which a count alone
 * cannot do.
 */

import type { Category, Finding, Severity } from "./types.js";
import { SEVERITIES } from "./types.js";
import { countBySeverity, sortFindings } from "./run.js";
import { conclusionLabel, type Conclusion } from "./score.js";
import { code, inline, truncate } from "./render.js";

/** The hidden line that identifies the health issue. Kept distinct from the comment marker. */
export const HEALTH_MARKER = "<!-- repo-doctor:health";
const HEALTH_VERSION = 1;
/** Ids are 16 hex characters; this caps the marker at a few kilobytes on a very noisy repository. */
const MAX_TRACKED_IDS = 500;
const MAX_REPORTED_FINDINGS = 10;

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

/** What one scan remembers for the next one. Stored inside the issue body. */
export interface HealthSnapshot {
  version: number;
  score: number;
  conclusion: Conclusion;
  total: number;
  bySeverity: Record<Severity, number>;
  byCategory: Partial<Record<Category, number>>;
  /** Finding ids, so the next scan can tell new findings from old ones. */
  ids: string[];
  headSha: string;
  /** ISO 8601, UTC. */
  at: string;
}

export function snapshotOf(input: {
  score: number;
  conclusion: Conclusion;
  findings: readonly Finding[];
  headSha: string;
  at: Date;
}): HealthSnapshot {
  const byCategory: Partial<Record<Category, number>> = {};
  for (const finding of input.findings) {
    byCategory[finding.category] = (byCategory[finding.category] ?? 0) + 1;
  }
  return {
    version: HEALTH_VERSION,
    score: input.score,
    conclusion: input.conclusion,
    total: input.findings.length,
    bySeverity: countBySeverity(input.findings),
    byCategory,
    ids: [...new Set(input.findings.map((finding) => finding.id))].slice(0, MAX_TRACKED_IDS),
    headSha: input.headSha,
    at: input.at.toISOString(),
  };
}

/**
 * Reads the snapshot back out of an issue body. Anything unexpected returns `null` rather than a
 * half-parsed object: a wrong trend is worse than a missing one, because it reads as fact.
 */
export function parseHealthSnapshot(body: string): HealthSnapshot | null {
  if (body === "") return null;
  const start = body.indexOf(HEALTH_MARKER);
  if (start === -1) return null;
  const open = body.indexOf("{", start);
  const close = body.indexOf("-->", open);
  if (open === -1 || close === -1) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(open, close).trim());
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const value = parsed as Partial<HealthSnapshot>;
  if (value.version !== HEALTH_VERSION) return null;
  if (typeof value.score !== "number" || !Number.isFinite(value.score)) return null;
  if (!Array.isArray(value.ids) || value.ids.some((id) => typeof id !== "string")) return null;
  if (typeof value.at !== "string" || Number.isNaN(Date.parse(value.at))) return null;

  return {
    version: HEALTH_VERSION,
    score: value.score,
    conclusion: value.conclusion ?? "success",
    total: typeof value.total === "number" ? value.total : value.ids.length,
    bySeverity: { ...countBySeverity([]), ...(value.bySeverity ?? {}) },
    byCategory: value.byCategory ?? {},
    ids: value.ids,
    headSha: typeof value.headSha === "string" ? value.headSha : "",
    at: value.at,
  };
}

export interface HealthInput {
  snapshot: HealthSnapshot;
  findings: readonly Finding[];
  previous: HealthSnapshot | null;
  notes: readonly string[];
  /** Link to the run that produced this report, so a reader can see the log behind a number. */
  runUrl?: string;
  /** The branch the scan read. Only shown when it is not the default branch. */
  branch?: string;
}

export interface HealthReport {
  title: string;
  body: string;
  /** The snapshot the next scan will read back. */
  snapshot: HealthSnapshot;
}

function delta(previous: HealthSnapshot | null, snapshot: HealthSnapshot): string {
  if (previous === null) return "no prior scan";
  const change = snapshot.score - previous.score;
  if (change === 0) return "unchanged since the last scan";
  const arrow = change > 0 ? "▲" : "▼";
  const amount = Math.abs(change);
  return `${arrow} ${change > 0 ? "+" : "-"}${amount} since the last scan`;
}

function ago(previous: HealthSnapshot | null, snapshot: HealthSnapshot): string {
  if (previous === null) return "";
  const then = Date.parse(previous.at);
  const now = Date.parse(snapshot.at);
  if (Number.isNaN(then) || Number.isNaN(now) || now < then) return "";
  const days = Math.floor((now - then) / 86_400_000);
  if (days === 0) return "earlier today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function categoryTable(snapshot: HealthSnapshot): string[] {
  const rows = Object.entries(snapshot.byCategory).sort(
    (a, b) => (b[1] ?? 0) - (a[1] ?? 0) || a[0].localeCompare(b[0]),
  );
  if (rows.length === 0) return [];
  const lines = ["### Findings by category", "", "| Category | Count |", "| :-- | --: |"];
  for (const [category, count] of rows) lines.push(`| ${category} | ${count ?? 0} |`);
  return [...lines, ""];
}

function findingsTable(findings: readonly Finding[], previous: HealthSnapshot | null): string[] {
  const shown = sortFindings(findings).slice(0, MAX_REPORTED_FINDINGS);
  if (shown.length === 0) return ["No findings. Nothing to fix this week.", ""];
  const known = new Set(previous?.ids ?? []);
  const lines = [
    "### Top findings",
    "",
    "| Severity | Rule | Location | Finding | Since |",
    "| :-- | :-- | :-- | :-- | :-- |",
  ];
  for (const finding of shown) {
    const since =
      previous === null
        ? finding.baselined === true
          ? "baselined"
          : "new"
        : known.has(finding.id)
          ? "known"
          : "new";
    lines.push(
      `| ${SEVERITY_LABEL[finding.severity]} | ${code(finding.ruleId, 40)} | ${code(`${finding.file}:${finding.line}`, 120)} | ${inline(finding.title, 120)} | ${since} |`,
    );
  }
  if (findings.length > shown.length) {
    lines.push(
      "",
      `…and ${findings.length - shown.length} more. Fix the top rows first; the rest rarely change the score.`,
    );
  }
  return [...lines, ""];
}

/**
 * The report a maintainer reads, and the title that makes the trend visible from the issue list
 * without opening anything: `Repo health: 87/100 (▲ +3)`.
 */
export function renderHealthReport(input: HealthInput): HealthReport {
  const { snapshot, findings, previous } = input;
  const trend = delta(previous, snapshot);
  const title = `Repo health: ${snapshot.score}/100 (${trend})`;

  const newIds = new Set(snapshot.ids);
  const known = new Set(previous?.ids ?? []);
  const fixed = previous === null ? 0 : previous.ids.filter((id) => !newIds.has(id)).length;
  const added = previous === null ? 0 : snapshot.ids.filter((id) => !known.has(id)).length;

  const counts = snapshot.bySeverity;
  const lines: string[] = [
    `## Repo health: ${snapshot.score}/100 · ${conclusionLabel(snapshot.conclusion)}`,
    "",
    `**${trend}**${previous === null ? "" : ` (last scan ${ago(previous, snapshot)})`} · ${snapshot.total} finding${snapshot.total === 1 ? "" : "s"} in the repository.`,
  ];

  if (previous !== null) {
    lines.push(
      "",
      `| New since last scan | Fixed since last scan |`,
      `| --: | --: |`,
      `| ${added} | ${fixed} |`,
    );
  }

  lines.push(
    "",
    "| Severity | Count |",
    "| :-- | --: |",
    ...SEVERITIES.map((severity) => `| ${SEVERITY_LABEL[severity]} | ${counts[severity]} |`),
    "",
    ...categoryTable(snapshot),
    ...findingsTable(findings, previous),
  );

  if (input.notes.length > 0) {
    lines.push("### Notes", "");
    for (const note of input.notes) lines.push(`- ${inline(note, 500)}`);
    lines.push("");
  }

  lines.push("---");
  const where = input.branch === undefined ? "" : ` on ${code(input.branch, 80)}`;
  const run = input.runUrl === undefined ? "" : ` · [Run log](${input.runUrl})`;
  lines.push(
    `<sub>Scanned ${code(snapshot.headSha.slice(0, 7) || "HEAD")}${where} at ${snapshot.at}${run}. ` +
      "This issue is updated by the scheduled repo-doctor scan; edits are overwritten.</sub>",
    "",
    `${HEALTH_MARKER} ${JSON.stringify(snapshot)} -->`,
  );

  return { title: truncate(title, 240), body: lines.join("\n"), snapshot };
}

/**
 * shields.io's endpoint format. Written to a data branch so a repository can embed
 * `https://img.shields.io/endpoint?url=…` in its README without anyone maintaining a number.
 */
export interface BadgeJson {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
}

export function badgeFor(score: number): BadgeJson {
  const color =
    score >= 90
      ? "brightgreen"
      : score >= 80
        ? "green"
        : score >= 70
          ? "yellowgreen"
          : score >= 60
            ? "yellow"
            : score >= 40
              ? "orange"
              : "red";
  return {
    schemaVersion: 1,
    label: "repo-doctor",
    message: `${Math.round(score)}/100`,
    color,
  };
}

/** The badge file's contents, newline-terminated the way a text file should be. */
export function renderBadge(score: number): string {
  return `${JSON.stringify(badgeFor(score), null, 2)}\n`;
}
