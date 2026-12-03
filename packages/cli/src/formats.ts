/**
 * Rendering. Five formats, one shape underneath.
 *
 * `agent` exists because the default reader of a pre-commit check is a model, not a person: compact
 * JSON, ASCII only, stable keys, and every finding carries the fix text it needs to act. `text` is
 * for the human watching the terminal, `json` for a script that wants everything, `md` for a job
 * summary, `sarif` for code scanning.
 */

import {
  SEVERITY_RANK,
  toSarif,
  type FailOn,
  type Finding,
  type Pass,
  type PassResult,
  type Severity,
} from "@repo-doctor/core";

export const FORMATS = ["text", "json", "agent", "sarif", "md"] as const;
export type Format = (typeof FORMATS)[number];

export interface Report {
  result: PassResult;
  pass: Pass;
  gate: FailOn;
  /** Config and view notes: what could not be read, which config was used, whether it was agent-authored. */
  notes: string[];
  configSource: string;
  agentAuthored: boolean;
  version: string;
}

const SEVERITY_LABEL: Readonly<Record<Severity, string>> = {
  critical: "CRITICAL",
  high: "HIGH",
  medium: "MEDIUM",
  low: "LOW",
  info: "INFO",
};

const COLOURS: Readonly<Record<string, string>> = {
  critical: "\u001b[1;31m",
  high: "\u001b[31m",
  medium: "\u001b[33m",
  low: "\u001b[36m",
  info: "\u001b[90m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  red: "\u001b[31m",
  reset: "\u001b[0m",
};

function paint(text: string, colour: string | undefined, enabled: boolean): string {
  if (!enabled || colour === undefined) return text;
  return `${COLOURS[colour] ?? ""}${text}${COLOURS.reset ?? ""}`;
}

export function countsBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

function countText(counts: Record<Severity, number>): string {
  const parts = (["critical", "high", "medium", "low", "info"] as const)
    .filter((severity) => counts[severity] > 0)
    .map((severity) => `${counts[severity]} ${severity}`);
  return parts.length === 0 ? "no findings" : parts.join(", ");
}

function gateVerb(pass: Pass): string {
  if (pass === "pr") return "merging";
  if (pass === "scheduled" || pass === "manual") return "the scan";
  return "committing";
}

/** One sentence an agent can act on: what is blocking, and what to run next. */
export function agentSummary(report: Report): string {
  const counts = countsBySeverity(report.result.fresh);
  if (report.result.conclusion === "failure") {
    return `${countText(counts)}. Fix the ${report.gate}-or-above findings before ${gateVerb(report.pass)}.`;
  }
  if (report.result.fresh.length > 0) {
    return `${countText(counts)}, all below the ${report.gate} gate. Nothing blocks ${gateVerb(report.pass)}.`;
  }
  return "No findings.";
}

export function statusOf(report: Report): "pass" | "warn" | "fail" {
  if (report.result.conclusion === "failure") return "fail";
  return report.result.fresh.length > 0 ? "warn" : "pass";
}

function nextStep(report: Report): string {
  if (statusOf(report) === "fail") {
    return `Fix the findings above, then run \`repo-doctor check --staged --format agent\` again.`;
  }
  if (statusOf(report) === "warn") {
    return "Nothing blocks this change. Fix the findings above when it is cheap, or commit as is.";
  }
  return "Nothing to fix.";
}

function findingLine(finding: Finding, colour: boolean, width: number): string {
  const severity = paint(SEVERITY_LABEL[finding.severity].padEnd(8), finding.severity, colour);
  const location = `${finding.file}:${finding.line}`;
  const rule = paint(finding.ruleId, "dim", colour);
  return `  ${severity} ${location.padEnd(width)}  ${rule}  ${finding.title}`;
}

function wrap(text: string, indent: string, width = 96): string[] {
  if (text.length <= width) return [`${indent}${text}`];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= width) line = `${line} ${word}`;
    else {
      lines.push(`${indent}${line}`);
      line = word;
    }
  }
  if (line !== "") lines.push(`${indent}${line}`);
  return lines;
}

function renderText(report: Report, colour: boolean): string {
  const { result, pass, gate } = report;
  const lines: string[] = [];
  const scoreColour = result.score >= 90 ? "green" : result.score >= 70 ? "yellow" : "red";
  const files = result.stats.filesReviewed;

  lines.push(
    `${paint("repo-doctor", "bold", colour)} · ${pass} pass · ${files} file${files === 1 ? "" : "s"} · ${paint(`${result.score}/100`, scoreColour, colour)}`,
  );
  lines.push("");

  const width = Math.min(
    48,
    Math.max(0, ...result.findings.map((finding) => `${finding.file}:${finding.line}`.length)),
  );

  if (result.findings.length === 0) {
    lines.push(paint("  No findings.", "green", colour));
  } else {
    for (const finding of result.findings) {
      lines.push(findingLine(finding, colour, width));
      for (const why of wrap(finding.why, "            ")) lines.push(paint(why, "dim", colour));
      for (const fix of wrap(`Fix: ${finding.fixHint}`, "            ")) lines.push(fix);
      const tags: string[] = [];
      if (finding.baselined === true) tags.push("baselined");
      if (finding.introducedIn !== undefined) tags.push(`introduced in ${finding.introducedIn.slice(0, 7)}`);
      if (finding.fix !== undefined) tags.push(`autofix: ${finding.fix.safety}`);
      if (tags.length > 0) lines.push(paint(`            ${tags.join(" · ")}`, "dim", colour));
      lines.push("");
    }
  }

  const counts = countsBySeverity(result.fresh);
  const verdict =
    result.conclusion === "failure"
      ? paint(`failed`, "red", colour)
      : result.fresh.length > 0
        ? paint("passed with findings below the gate", "yellow", colour)
        : paint("passed", "green", colour);
  lines.push(`${countText(counts)} · gate: ${gate} · ${verdict}`);

  if (result.baselined.length > 0) {
    lines.push(paint(`  ${result.baselined.length} known finding(s) suppressed by the baseline`, "dim", colour));
  }
  for (const note of report.notes) {
    for (const line of wrap(`note: ${note}`, "")) lines.push(paint(line, "dim", colour));
  }

  return lines.join("\n");
}

function renderJson(report: Report): string {
  const { result } = report;
  return JSON.stringify(
    {
      tool: "repo-doctor",
      version: report.version,
      status: statusOf(report),
      pass: report.pass,
      score: result.score,
      conclusion: result.conclusion,
      gate: report.gate,
      agentAuthored: report.agentAuthored,
      config: report.configSource,
      findings: result.findings,
      counts: {
        fresh: result.fresh.length,
        baselined: result.baselined.length,
        reportOnly: result.reportOnly.length,
      },
      stats: result.stats,
      ran: result.ran,
      notes: report.notes,
    },
    null,
    2,
  );
}

/**
 * The agent format from the build guide: no ANSI, stable keys, one `fix` string per finding. It
 * deliberately has no `endLine`, no `confidence` and no `category` — an agent deciding what to do
 * needs the location, the reason and the fix, and every extra key is a token it will read.
 */
export function toAgentReport(report: Report): Record<string, unknown> {
  return {
    status: statusOf(report),
    pass: report.pass,
    score: report.result.score,
    summary: agentSummary(report),
    findings: report.result.findings.map((finding) => ({
      id: finding.id,
      rule: finding.ruleId,
      severity: finding.severity,
      file: finding.file,
      line: finding.line,
      why: finding.why,
      fix: finding.fixHint,
      autofix: finding.fix?.safety === "safe",
      ...(finding.baselined === true ? { baselined: true } : {}),
    })),
    next: nextStep(report),
  };
}

function renderAgent(report: Report): string {
  return JSON.stringify(toAgentReport(report), null, 2);
}

function renderMarkdown(report: Report): string {
  const { result, pass, gate } = report;
  const counts = countsBySeverity(result.fresh);
  const lines = [
    `## repo-doctor: ${result.score}/100 (${result.conclusion})`,
    "",
    `${pass} pass · gate \`${gate}\` · ${result.stats.filesReviewed} file(s) · ${countText(counts)}`,
    "",
  ];

  if (result.findings.length === 0) {
    lines.push("No findings.", "");
  } else {
    lines.push("| Severity | Location | Rule | Finding |", "|---|---|---|---|");
    for (const finding of [...result.findings].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])) {
      const title = finding.title.replace(/\|/g, "\\|");
      lines.push(
        `| ${finding.severity} | \`${finding.file}:${finding.line}\` | ${finding.ruleId} | ${title} |`,
      );
    }
    lines.push("");
  }

  if (report.notes.length > 0) {
    lines.push("<details><summary>Notes</summary>", "");
    for (const note of report.notes) lines.push(`- ${note}`);
    lines.push("", "</details>", "");
  }

  return lines.join("\n");
}

export function renderReport(report: Report, format: Format, colour: boolean): string {
  switch (format) {
    case "json":
      return renderJson(report);
    case "agent":
      return renderAgent(report);
    case "md":
      return renderMarkdown(report);
    case "sarif":
      return `${JSON.stringify(toSarif(report.result.findings), null, 2)}\n`;
    case "text":
    default:
      return renderText(report, colour);
  }
}
