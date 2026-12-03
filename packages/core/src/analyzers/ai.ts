
/**
 * AI risk analyzer. Flow: redact -> select -> prompt -> parse -> verify in code -> findings.
 * If the model is down or talks nonsense, the rule-based analyzers are unaffected and the summary
 * says what happened.
 */

import type { Analyzer, AnalyzerContext, AnalyzerResult, Finding, LlmClient } from "../types.js";
import { findingId } from "../id.js";
import { isIgnored } from "../globs.js";
import { legacyRuleSettings } from "../config.js";
import { redactDiff } from "../redact.js";
import { buildPrompt } from "../ai-prompt.js";
import { parseAiResponse, toRuleId, verifyAiFindings } from "../ai-verify.js";

const LLM_TIMEOUT_MS = 30_000;

async function callModel(llm: LlmClient, system: string, user: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("AI review timed out")), LLM_TIMEOUT_MS + 1_000);
  });
  try {
    return await Promise.race([llm.complete({ system, user, timeoutMs: LLM_TIMEOUT_MS }), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function analyzeAi(ctx: AnalyzerContext): Promise<AnalyzerResult> {
  const notes: string[] = [];
  const empty: Finding[] = [];

  const settings = legacyRuleSettings(ctx.config);
  if (!settings.aiReview.enabled) return { findings: empty, notes };

  if (!ctx.llm) {
    notes.push("AI review skipped: no LLM API key configured.");
    return { findings: empty, notes };
  }

  const candidates = ctx.files.filter((file) => !isIgnored(file.path, ctx.config.ignore.paths));
  const { files: redactedFiles, redactions } = redactDiff(candidates);
  const prompt = buildPrompt(redactedFiles, settings.aiReview.maxFiles);

  if (prompt.reviewed.length === 0) {
    return { findings: empty, notes: ["AI review skipped: no reviewable files in this pull request."] };
  }

  notes.push(
    `AI review covered ${prompt.reviewed.length} of ${candidates.length} changed files` +
      (prompt.skippedForBudget > 0 ? ` (${prompt.skippedForBudget} skipped for the prompt budget)` : "") +
      ".",
  );
  if (redactions.length > 0) {
    notes.push(`${redactions.length} secret${redactions.length === 1 ? "" : "s"} redacted before the AI review.`);
  }

  let response: string;
  try {
    response = await callModel(ctx.llm, prompt.system, prompt.user);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    notes.push(`AI review unavailable: ${detail}`);
    return { findings: empty, notes };
  }

  let parsed = parseAiResponse(response);
  if (!parsed.ok) {
    // One retry, as specified: models occasionally wrap JSON in prose.
    try {
      const retry = await callModel(
        ctx.llm,
        prompt.system,
        `${prompt.user}\n\nYour previous answer was rejected (${parsed.error}). Reply with JSON only.`,
      );
      parsed = parseAiResponse(retry);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      notes.push(`AI review unavailable: ${detail}`);
      return { findings: empty, notes };
    }
  }

  if (!parsed.ok) {
    notes.push(`AI review returned an unusable response (${parsed.error}); no suggestions were used.`);
    return { findings: empty, notes };
  }

  const verified = verifyAiFindings(parsed.findings, prompt.reviewed);
  if (verified.dropped > 0) {
    notes.push(
      `${verified.dropped} AI suggestion${verified.dropped === 1 ? "" : "s"} discarded after verification.`,
    );
  }

  const findings: Finding[] = [];
  for (const item of verified.findings) {
    const finding: Finding = {
      id: await findingId(toRuleId(item.rule), item.file, item.lineText),
      rule: toRuleId(item.rule),
      severity: item.severity,
      file: item.file,
      line: item.line,
      title: item.title,
      explanation: item.explanation,
      source: "ai",
    };
    if (item.replacement !== undefined) finding.fix = { replacement: item.replacement };
    findings.push(finding);
  }

  return { findings, notes };
}

export const aiAnalyzer: Analyzer = { name: "ai", run: analyzeAi };
