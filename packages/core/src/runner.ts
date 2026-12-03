/**
 * The runner: analyzers are independent and one of them failing (an LLM timeout, an OSV outage)
 * must never take the review down. Failures become notes in the check summary.
 */

import type { Analyzer, AnalyzerContext, AnalyzerResult, Finding, Severity } from "./types.js";
import { SEVERITY_RANK } from "./types.js";
import { isIgnored } from "./globs.js";

const LABELS: Record<Finding["source"], string> = {
  secrets: "Secrets check",
  supabase: "Supabase check",
  deps: "Dependency check",
  ai: "AI review",
};

function reasonToText(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === "string") return reason;
  return "unknown error";
}

export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.rule.localeCompare(b.rule),
  );
}

export function countBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/** Run every analyzer in parallel, dedupe by id, drop ignored and suppressed findings. */
export async function runAnalyzers(
  ctx: AnalyzerContext,
  analyzers: readonly Analyzer[],
): Promise<AnalyzerResult> {
  const settled = await Promise.allSettled(analyzers.map((analyzer) => analyzer.run(ctx)));
  const notes: string[] = [];
  const seen = new Set<string>();
  const findings: Finding[] = [];
  let suppressed = 0;

  settled.forEach((result, index) => {
    const analyzer = analyzers[index];
    if (!analyzer) return;

    if (result.status === "rejected") {
      notes.push(`${LABELS[analyzer.name]} unavailable: ${reasonToText(result.reason)}`);
      return;
    }

    const output = result.value;
    const produced = Array.isArray(output) ? output : output.findings;
    if (!Array.isArray(output)) notes.push(...output.notes);

    for (const finding of produced) {
      if (seen.has(finding.id)) continue;
      if (isIgnored(finding.file, ctx.config.ignore.paths)) continue;
      if (isIgnored(finding.rule, ctx.config.ignore.rules)) {
        suppressed += 1;
        continue;
      }
      if (ctx.ignores?.has(finding.id)) continue;
      seen.add(finding.id);
      findings.push(finding);
    }
  });

  if (suppressed > 0) {
    notes.push(
      `${suppressed} finding${suppressed === 1 ? "" : "s"} suppressed by \`ignore.rules\` in \`.repo-doctor.yml\`.`,
    );
  }

  return { findings: sortFindings(findings), notes };
}
