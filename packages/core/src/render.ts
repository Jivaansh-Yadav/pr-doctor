/** Everything that turns findings into text GitHub understands: check summaries, annotations, review comments. */

import type { FailOn, Finding, ReviewStats, Severity } from "./types.js";
import { SEVERITIES } from "./types.js";
import { countBySeverity, sortFindings } from "./run.js";
import { conclusionLabel, type Conclusion } from "./score.js";

/**
 * Hidden marker that identifies a repo-doctor comment. The value stays `pr-doctor` on purpose: it is
 * how existing reviews on open pull requests are found and superseded, so renaming it would leave
 * every old review orphaned and post a duplicate on the next run.
 */
export const MARKER = "<!-- pr-doctor -->";
export const MAX_ANNOTATIONS_PER_REQUEST = 50;
export const MAX_REVIEW_COMMENTS = 30;
const MAX_SUMMARY = 60_000;

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * One line of text from a pull request or a model: newlines and control characters are collapsed so
 * a filename or an AI-written title cannot break the layout of the summary it lands in.
 */
export function inline(text: string, max = 200): string {
  let cleaned = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    cleaned += code < 0x20 || code === 0x7f ? " " : char;
  }
  return truncate(cleaned.trim(), max);
}

/**
 * A code span that cannot be escaped by its own content. A path may legally contain backticks, so
 * the fence is always longer than the longest run inside it, and it is padded when the value starts
 * or ends with one (a CommonMark requirement for those code spans).
 */
export function code(text: string, max = 200): string {
  const value = inline(text, max);
  let longest = 0;
  for (const run of value.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1);
  const pad = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${fence}${pad}${value}${pad}${fence}`;
}

/** Fence long enough to hold `text`: a replacement containing ``` must not end its own block. */
function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** The replacement a single-edit fix offers, or undefined when the fix is not one line. */
export function fixReplacement(finding: Finding): string | undefined {
  if (!finding.fix || finding.fix.edits.length !== 1) return undefined;
  return finding.fix.edits[0]?.replacement;
}

export interface SummaryInput {
  score: number;
  findings: readonly Finding[];
  notes: readonly string[];
  failOn: FailOn;
  conclusion: Conclusion;
  stats?: ReviewStats;
  maxFindings?: number;
  /** False when rendering from the action, where the /repodoctor App commands are unavailable. */
  commands?: boolean;
  /** Commit passes name the commit that introduced each finding; a PR pass has nothing to name. */
  showCommits?: boolean;
  /**
   * What was analyzed. A diff pass only sees added lines; a scan reads the repository, so the same
   * wording would be a lie there.
   */
  scope?: "diff" | "repo";
}

function blankLine(lines: string[]): void {
  if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
}

function findingsSection(findings: readonly Finding[], max: number, showCommits: boolean): string[] {
  if (findings.length === 0) return [];
  const shown = findings.slice(0, max);
  const lines = ["### Findings", ""];

  shown.forEach((finding, index) => {
    const commit =
      showCommits && finding.introducedIn !== undefined
        ? ` · commit ${code(finding.introducedIn.slice(0, 7), 12)}`
        : "";
    lines.push(
      `${index + 1}. **${SEVERITY_LABEL[finding.severity]}** — ${inline(finding.title, 240)}`,
      `   ${code(`${finding.file}:${finding.line}`, 300)} · ${code(finding.ruleId, 80)} · id ${code(finding.id, 64)}${commit}`,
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
    `## repo-doctor — ${input.score}/100 · ${conclusionLabel(input.conclusion)}`,
    "",
  ];

  const scope = input.scope ?? "diff";
  const meta: string[] = [];
  if (input.stats && scope === "repo") meta.push(`Scanned **${input.stats.filesTotal}** files`);
  else if (input.stats) meta.push(`Reviewed **${input.stats.filesReviewed} of ${input.stats.filesTotal}** changed files`);
  const where = scope === "repo" ? "in the repository" : "on the added lines";
  meta.push(
    findings.length === 0
      ? `No findings ${where}.`
      : `**${findings.length}** finding${findings.length === 1 ? "" : "s"} ${where}.`,
  );
  lines.push(meta.join(" · "), "");

  lines.push("| Severity | Count |", "| :-- | --: |");
  for (const severity of SEVERITIES) {
    lines.push(`| ${SEVERITY_LABEL[severity]} | ${counts[severity]} |`);
  }
  lines.push("");

  lines.push(...findingsSection(findings, maxFindings, input.showCommits === true));

  const notes = [...new Set([...input.notes, ...(input.stats?.notes ?? [])])];
  if (notes.length > 0) {
    blankLine(lines);
    lines.push("### Notes", "");
    for (const note of notes) lines.push(`- ${inline(note, 500)}`);
  }

  blankLine(lines);
  const analyzed = scope === "repo" ? "Analyzed the whole repository" : "Analyzed added lines only";
  lines.push(
    "---",
    input.commands === false
      ? `<sub>${analyzed} · \`failOn: ${input.failOn}\`</sub>`
      : `<sub>${analyzed} · \`failOn: ${input.failOn}\` · ` +
        "ignore a finding with `/repodoctor ignore <id>` · rerun with `/repodoctor rerun`</sub>",
  );

  return truncate(lines.join("\n"), MAX_SUMMARY);
}

/** Text used when the job crashed: the pull request must never be left without an explanation. */
export function renderErrorSummary(message: string): string {
  return [
    "## repo-doctor — review failed",
    "",
    `The review did not finish: ${code(message, 400)}`,
    "",
    "No conclusion was drawn about this pull request. Re-run the check with `/repodoctor rerun`.",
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
    message: truncate(`${finding.why}\n\nFix: ${finding.fixHint}\n\nRule: ${finding.ruleId} · Finding: ${finding.id}`, 4000),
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
    `**${SEVERITY_LABEL[finding.severity].toUpperCase()}** · ${code(finding.ruleId, 80)}`,
    "",
    truncate(finding.why, 1500),
    "",
    `**Fix:** ${inline(finding.fixHint, 400)}`,
  ];

  const replacement = fixReplacement(finding);
  if (replacement !== undefined) {
    const single = replacement.replace(/[\r\n]+/g, " ").trimEnd();
    // GitHub ends a suggestion block at the first line holding only three backticks, so a
    // replacement that contains a fence cannot be offered as a one-click suggestion.
    if (single.includes("```")) {
      const fence = fenceFor(single);
      parts.push("", "Suggested replacement (apply by hand):", "", fence, single, fence);
    } else {
      parts.push("", "```suggestion", single, "```");
    }
  }

  parts.push(
    "",
    options.commands === false
      ? `<sub>Finding ${code(finding.id, 64)} · fix it on the added line above</sub>`
      : `<sub>Finding ${code(finding.id, 64)} · ${code(`/repodoctor ignore ${finding.id}`, 80)} to suppress it</sub>`,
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

/** One-line description of a finding, used by the dashboard and by `/repodoctor explain`. */
export function describeFinding(finding: Finding): string {
  return `${SEVERITY_LABEL[finding.severity]} · ${finding.title} (${finding.file}:${finding.line})`;
}

export interface ReviewBodyInput {
  score: number;
  conclusion: Conclusion;
  findings: readonly Finding[];
  notes: readonly string[];
  maxFindings?: number;
  /** False when rendering from the action, where the /repodoctor App commands are unavailable. */
  commands?: boolean;
  /** Commit passes name the commit that introduced each finding; a PR pass has nothing to name. */
  showCommits?: boolean;
  /**
   * What was analyzed. A diff pass only sees added lines; a scan reads the repository, so the same
   * wording would be a lie there.
   */
  scope?: "diff" | "repo";
}

/**
 * The PR review body. The check summary carries the full detail; this stays short so a pull request
 * does not get two copies of the same wall of text.
 */
export function renderReviewBody(input: ReviewBodyInput): string {
  const findings = sortFindings(input.findings);
  const counts = countBySeverity(findings);
  const maxFindings = input.maxFindings ?? 3;
  const lines: string[] = [`## repo-doctor — ${input.score}/100 · ${conclusionLabel(input.conclusion)}`, ""];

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
        `${index + 1}. **${SEVERITY_LABEL[finding.severity].toUpperCase()}** · ${code(finding.ruleId, 80)} at ` +
        `${code(`${finding.file}:${finding.line}`, 300)} · id ${code(finding.id, 64)}`,
      );
    }
    if (findings.length > maxFindings) {
      lines.push("", `…and ${findings.length - maxFindings} more in the check summary.`);
    }
  }

  if (input.notes.length > 0) {
    lines.push(
      "",
      "<details><summary>Review notes</summary>",
      "",
      ...input.notes.map((note) => `- ${inline(note, 500)}`),
      "",
      "</details>",
    );
  }

  lines.push(
    "",
    input.commands === false
      ? "<sub>repo-doctor reviews the lines this pull request adds. Open the `repo-doctor` check for the full report and fixes.</sub>"
      : "<sub>repo-doctor reviews added lines only. `/repodoctor rerun`, `/repodoctor explain <id>` and `/repodoctor ignore <id>` are available to maintainers.</sub>",
  );
  return lines.join("\n");
}

/**
 * A comment on the commit that introduced a critical finding.
 *
 * It is posted on a commit, not on a pull request, so it has no `/repodoctor` commands: those are
 * read from issue comments, and a commit comment is not one. It points at the config file instead.
 */
export function renderCommitComment(input: {
  finding: Finding;
  branch: string;
  score: number;
  introducedIn: string;
}): string {
  const { finding } = input;
  return [
    `## repo-doctor — ${SEVERITY_LABEL[finding.severity].toLowerCase()} finding on ${code(input.branch, 200)}`,
    "",
    `**${inline(finding.title, 240)}**`,
    "",
    `${code(`${finding.file}:${finding.line}`, 300)} · ${code(finding.ruleId, 80)} · id ${code(finding.id, 64)}`,
    "",
    inline(finding.why, 1_200),
    "",
    `**Fix:** ${inline(finding.fixHint, 600)}`,
    "",
    `Commit ${code(input.introducedIn.slice(0, 7), 12)} · score ${input.score}/100 for the push.`,
    "",
    "<sub>Only added lines are analyzed. To excuse this finding, put " +
      `\`repo-doctor-ignore ${finding.ruleId}: <reason>\` on the line above it, or lower the gate in ` +
      "`.repo-doctor.yml`.</sub>",
  ].join("\n");
}

/** The repository-level issue for critical findings on the default branch. Deduped by fingerprint. */
export function renderCriticalIssue(input: {
  branch: string;
  ref: string;
  findings: readonly Finding[];
}): string {
  const rows = input.findings.map((finding) => {
    const commit = finding.introducedIn === undefined ? "" : code(finding.introducedIn.slice(0, 7), 12);
    return `| ${SEVERITY_LABEL[finding.severity]} | ${code(finding.ruleId, 80)} | ${code(
      `${finding.file}:${finding.line}`,
      300,
    )} | ${commit} | ${inline(finding.title, 240)} | ${code(finding.id, 64)} |`;
  });

  return [
    "<!-- repo-doctor:critical -->",
    `## Critical findings on ${code(input.branch, 200)}`,
    "",
    "repo-doctor found critical issues on the default branch. Each one is listed with the commit that " +
      "introduced it, so the fix can start from the line that needs it.",
    "",
    "| Severity | Rule | Location | Commit | Finding | Fingerprint |",
    "| :-- | :-- | :-- | :-- | :-- | :-- |",
    ...rows,
    "",
    "<sub>This issue is updated rather than duplicated: a fingerprint that is already listed here is " +
      "never reported again. Closing it is respected until a new critical finding arrives.</sub>",
  ].join("\n");
}
