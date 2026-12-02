/** Everything that turns findings into text GitHub understands: check summaries, annotations, review comments. */

import type { Config, Finding, ReviewStats, Severity } from "./types.js";
import { SEVERITIES } from "./types.js";
import { countBySeverity, sortFindings } from "./runner.js";
import { conclusionLabel, type Conclusion } from "./score.js";

export const MARKER = "<!-- pr-doctor -->";
export const MAX_ANNOTATIONS_PER_REQUEST = 50;
export const MAX_REVIEW_COMMENTS = 30;
const MAX_SUMMARY = 60_000;

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export interface SummaryInput {
  score: number;
  findings: readonly Finding[];
  notes: readonly string[];
  failOn: Config["failOn"];
  conclusion: Conclusion;
  stats?: ReviewStats;
  maxFindings?: number;
  /** False when rendering from the action, where the /prdoctor App commands are unavailable. */
  commands?: boolean;
}

function blankLine(lines: string[]): void {
  if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
}

function findingsSection(findings: readonly Finding[], max: number): string[] {
  if (findings.length === 0) return [];
  const shown = findings.slice(0, max);
  const lines = ["### Findings", ""];

  shown.forEach((finding, index) => {
    lines.push(
      `${index + 1}. **${SEVERITY_LABEL[finding.severity]}** — ${finding.title}`,
      `   \`${finding.file}:${finding.line}\` · \`${finding.rule}\` · id \`${finding.id}\``,
    );
  });

  if (findings.length > shown.length) {
    lines.push("", `…and ${findings.length - shown.length} more, shown as inline annotations.`);
  }
  return lines;
}

/** The Check Run summary. Deterministic: same input, same markdown. */
export function renderSummary(input: SummaryInput): string {
  const findings = sortFindings(input.findings);
  const counts = countBySeverity(findings);
  const maxFindings = input.maxFindings ?? 5;

  const lines: string[] = [
    `## PR Doctor — ${input.score}/100 · ${conclusionLabel(input.conclusion)}`,
    "",
  ];

  const meta: string[] = [];
  if (input.stats) meta.push(`Reviewed **${input.stats.filesReviewed} of ${input.stats.filesTotal}** changed files`);
  meta.push(
    findings.length === 0
      ? "No findings on the added lines."
      : `**${findings.length}** finding${findings.length === 1 ? "" : "s"} on the added lines.`,
  );
  lines.push(meta.join(" · "), "");

  lines.push("| Severity | Count |", "| :-- | --: |");
  for (const severity of SEVERITIES) {
    lines.push(`| ${SEVERITY_LABEL[severity]} | ${counts[severity]} |`);
  }
  lines.push("");

  lines.push(...findingsSection(findings, maxFindings));

  const notes = [...new Set([...input.notes, ...(input.stats?.notes ?? [])])];
  if (notes.length > 0) {
    blankLine(lines);
    lines.push("### Notes", "");
    for (const note of notes) lines.push(`- ${note}`);
  }

  blankLine(lines);
  lines.push(
    "---",
    input.commands === false
      ? `<sub>Analyzed added lines only · \`failOn: ${input.failOn}\`</sub>`
      : `<sub>Analyzed added lines only · \`failOn: ${input.failOn}\` · ` +
        "ignore a finding with `/prdoctor ignore <id>` · rerun with `/prdoctor rerun`</sub>",
  );

  return truncate(lines.join("\n"), MAX_SUMMARY);
}

/** Text used when the job crashed: the pull request must never be left without an explanation. */
export function renderErrorSummary(message: string): string {
  return [
    "## PR Doctor — review failed",
    "",
    `The review did not finish: \`${truncate(message, 400)}\``,
    "",
    "No conclusion was drawn about this pull request. Re-run the check with `/prdoctor rerun`.",
  ].join("\n");
}

export interface Annotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: "notice" | "warning" | "failure";
  title: string;
  message: string;
}

function annotationLevel(severity: Severity): Annotation["annotation_level"] {
  if (severity === "critical" || severity === "high") return "failure";
  if (severity === "medium") return "warning";
  return "notice";
}

/** Checks API accepts at most 50 annotations per request, so callers send chunks. */
export function toAnnotations(
  findings: readonly Finding[],
  chunkSize = MAX_ANNOTATIONS_PER_REQUEST,
): Annotation[][] {
  const annotations = sortFindings(findings).map((finding) => ({
    path: finding.file,
    start_line: finding.line,
    end_line: finding.line,
    annotation_level: annotationLevel(finding.severity),
    title: truncate(`${SEVERITY_LABEL[finding.severity]}: ${finding.title}`, 200),
    message: truncate(`${finding.explanation}\n\nRule: ${finding.rule} · Finding: ${finding.id}`, 4000),
  }));

  const chunks: Annotation[][] = [];
  for (let i = 0; i < annotations.length; i += chunkSize) {
    chunks.push(annotations.slice(i, i + chunkSize));
  }
  return chunks;
}

export interface ReviewComment {
  path: string;
  line: number;
  side: "RIGHT";
  body: string;
}

/** Inline comment body, including the suggestion block when a single-line fix exists. */
export function commentBody(finding: Finding, options: { commands?: boolean } = {}): string {
  const parts = [
    MARKER,
    `**${SEVERITY_LABEL[finding.severity].toUpperCase()}** · \`${finding.rule}\``,
    "",
    truncate(finding.explanation, 1500),
  ];

  if (finding.fix) {
    parts.push("", "```suggestion", finding.fix.replacement.replace(/\n/g, " "), "```");
  }

  parts.push(
    "",
    options.commands === false
      ? `<sub>Finding \`${finding.id}\` · fix it on the added line above</sub>`
      : `<sub>Finding \`${finding.id}\` · \`/prdoctor ignore ${finding.id}\` to suppress it</sub>`,
  );
  return parts.join("\n");
}

/** Highest severity first, capped so a noisy PR does not produce fifty comments. */
export function toReviewComments(
  findings: readonly Finding[],
  max = MAX_REVIEW_COMMENTS,
  options: { commands?: boolean } = {},
): ReviewComment[] {
  return sortFindings(findings)
    .slice(0, max)
    .map((finding) => ({
      path: finding.file,
      line: finding.line,
      side: "RIGHT" as const,
      body: commentBody(finding, options),
    }));
}

/** One-line description of a finding, used by the dashboard and by `/prdoctor explain`. */
export function describeFinding(finding: Finding): string {
  return `${SEVERITY_LABEL[finding.severity]} · ${finding.title} (${finding.file}:${finding.line})`;
}

export interface ReviewBodyInput {
  score: number;
  conclusion: Conclusion;
  findings: readonly Finding[];
  notes: readonly string[];
  maxFindings?: number;
  /** False when rendering from the action, where the /prdoctor App commands are unavailable. */
  commands?: boolean;
}

/**
 * The PR review body. The check summary carries the full detail; this stays short so a pull request
 * does not get two copies of the same wall of text.
 */
export function renderReviewBody(input: ReviewBodyInput): string {
  const findings = sortFindings(input.findings);
  const counts = countBySeverity(findings);
  const maxFindings = input.maxFindings ?? 3;
  const lines: string[] = [`## PR Doctor — ${input.score}/100 · ${conclusionLabel(input.conclusion)}`, ""];

  if (findings.length === 0) {
    lines.push("No leaked secrets, unsafe SQL or vulnerable dependencies were added by this pull request.");
  } else {
    lines.push(
      "| Critical | High | Medium | Low |",
      "| --- | --- | --- | --- |",
      `| ${counts.critical} | ${counts.high} | ${counts.medium} | ${counts.low} |`,
      "",
      "### Top findings",
      "",
    );
    for (const [index, finding] of findings.slice(0, maxFindings).entries()) {
      lines.push(
        `${index + 1}. **${SEVERITY_LABEL[finding.severity].toUpperCase()}** · \`${finding.rule}\` at \`${finding.file}:${finding.line}\` · id \`${finding.id}\``,
      );
    }
    if (findings.length > maxFindings) {
      lines.push("", `…and ${findings.length - maxFindings} more in the check summary.`);
    }
  }

  if (input.notes.length > 0) {
    lines.push("", "<details><summary>Review notes</summary>", "", ...input.notes.map((note) => `- ${note}`), "", "</details>");
  }

  lines.push(
    "",
    input.commands === false
      ? "<sub>PR Doctor reviews the lines this pull request adds. Open the `PR Doctor` check for the full report and fixes.</sub>"
      : "<sub>PR Doctor reviews added lines only. `/prdoctor rerun`, `/prdoctor explain <id>` and `/prdoctor ignore <id>` are available to maintainers.</sub>",
  );
  return lines.join("\n");
}
