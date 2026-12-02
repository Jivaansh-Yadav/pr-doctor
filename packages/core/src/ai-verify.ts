/**
 * Verification of model output. Nothing the model says is trusted until it is checked against the
 * diff we actually sent: real file, real added line, allowed severity, single-line fix.
 */

import { z } from "zod";
import type { DiffFile, Severity } from "./types.js";

export const aiFindingSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(["critical", "high", "medium", "low"]),
  rule: z.string().min(1).max(80),
  title: z.string().min(3).max(200),
  explanation: z.string().min(1).max(600),
  replacement: z.string().optional(),
});

export type AiFinding = z.infer<typeof aiFindingSchema>;

export const aiResponseSchema = z.object({ findings: z.array(aiFindingSchema) });

export type ParseResult =
  | { ok: true; findings: AiFinding[] }
  | { ok: false; error: string };

/** Strip an optional ```json fence, then validate with zod. */
export function parseAiResponse(raw: string): ParseResult {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, error: "response was not valid JSON" };
  }

  const result = aiResponseSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") ?? "findings";
    return { ok: false, error: `response did not match the schema at ${path}` };
  }
  return { ok: true, findings: result.data.findings };
}

export interface VerifiedFinding {
  file: string;
  line: number;
  lineText: string;
  severity: Exclude<Severity, "critical">;
  rule: string;
  title: string;
  explanation: string;
  replacement?: string;
}

export interface VerificationResult {
  findings: VerifiedFinding[];
  dropped: number;
}

function addedLinesOf(file: DiffFile): Map<number, string> {
  return new Map(file.additions.map((addition) => [addition.line, addition.text]));
}

/**
 * Keep a finding only when every claim in it can be checked against the diff. A bad `replacement`
 * is stripped rather than dropping the whole finding; anything else invalidates it.
 */
export function verifyAiFindings(raw: readonly AiFinding[], reviewed: readonly DiffFile[]): VerificationResult {
  const files = new Map(reviewed.map((file) => [file.path, addedLinesOf(file)]));
  const findings: VerifiedFinding[] = [];
  let dropped = 0;

  for (const finding of raw) {
    const lines = files.get(finding.file);
    const lineText = lines?.get(finding.line);
    if (lines === undefined || lineText === undefined) {
      dropped += 1;
      continue;
    }
    if (finding.explanation.trim().length === 0 || finding.explanation.length > 600) {
      dropped += 1;
      continue;
    }

    const severity: Exclude<Severity, "critical"> = finding.severity === "critical" ? "high" : finding.severity;
    const verified: VerifiedFinding = {
      file: finding.file,
      line: finding.line,
      lineText,
      severity,
      rule: finding.rule,
      title: finding.title,
      explanation: finding.explanation,
    };

    if (finding.replacement !== undefined) {
      const singleLine = !finding.replacement.includes("\n") && !finding.replacement.includes("\r");
      if (singleLine && finding.replacement !== lineText && finding.replacement.trim().length > 0) {
        verified.replacement = finding.replacement;
      }
      // A multi-line or no-op replacement is stripped; the finding itself is still valid.
    }

    findings.push(verified);
  }

  return { findings, dropped };
}

/** `AI Reported /SQL Injection!` -> `ai/sql-injection` */
export function toRuleId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/^ai\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `ai/${slug || "finding"}`;
}
