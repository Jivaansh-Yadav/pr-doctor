/**
 * The AI review rule: redact, select, prompt, parse, verify in code, then report. A model that is
 * down or talks nonsense costs its own suggestions and nothing else; the note says what happened.
 *
 * This is the one rule with `needs: ["llm"]`: without a key the framework skips it, which is the
 * honest answer, rather than reporting that the diff is clean.
 */

import type { DraftFinding, LlmClient, Rule } from "@repo-doctor/core";
import {
  buildPrompt,
  changedFiles,
  isIgnored,
  parseAiResponse,
  verifyAiFindings,
} from "@repo-doctor/core";
import { redactDiff } from "../redact.js";

const LLM_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_FILES = 15;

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

function maxFilesOf(options: Readonly<Record<string, unknown>>): number {
  const value = options.maxFiles;
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_MAX_FILES;
}

export const AIR_RULES: readonly Rule[] = [
  {
    id: "AIR-001",
    slug: "ai/review",
    title: "AI review of the change",
    category: "agent-safety",
    severity: "medium",
    confidence: "medium",
    // The slowest rule by far, and the one most likely to be unavailable: pull requests only.
    passes: ["pr", "manual", "scheduled"],
    scope: "changed-files",
    cost: "slow",
    needs: ["llm"],
    tier: 1,
    docs: {
      catches:
        "Risky logic a regex cannot see: missing authorization, unsanitised input, a swallowed error",
      fix: "Read the finding, then apply or reject the suggestion on the added line.",
    },
    async detect(ctx) {
      const llm = ctx.clients.llm;
      if (!llm) {
        ctx.note("AI review skipped: no LLM client configured");
        return [];
      }

      const files = await changedFiles(ctx.view);
      const candidates = files.filter((file) => !isIgnored(file.path, ctx.config.ignore.paths));
      const { files: redacted, redactions } = redactDiff(candidates);
      const prompt = buildPrompt(redacted, maxFilesOf(ctx.options()));

      if (prompt.reviewed.length === 0) {
        ctx.note("AI review skipped: no reviewable files in this change");
        return [];
      }

      ctx.note(
        `AI review covered ${prompt.reviewed.length} of ${candidates.length} changed files` +
          (prompt.skippedForBudget > 0
            ? ` (${prompt.skippedForBudget} skipped for the prompt budget)`
            : ""),
      );
      if (redactions.length > 0) {
        ctx.note(
          `${redactions.length} secret${redactions.length === 1 ? "" : "s"} redacted before the AI review`,
        );
      }

      let response: string;
      try {
        response = await callModel(llm, prompt.system, prompt.user);
      } catch (error) {
        ctx.note(
          `AI review unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }

      let parsed = parseAiResponse(response);
      if (!parsed.ok) {
        // One retry, as specified: models occasionally wrap JSON in prose.
        try {
          parsed = parseAiResponse(
            await callModel(
              llm,
              prompt.system,
              `${prompt.user}\n\nYour previous answer was rejected (${parsed.error}). Reply with JSON only.`,
            ),
          );
        } catch (error) {
          ctx.note(
            `AI review unavailable: ${error instanceof Error ? error.message : String(error)}`,
          );
          return [];
        }
      }

      if (!parsed.ok) {
        ctx.note(
          `AI review returned an unusable response (${parsed.error}); no suggestions were used`,
        );
        return [];
      }

      const verified = verifyAiFindings(parsed.findings, prompt.reviewed);
      if (verified.dropped > 0) {
        ctx.note(
          `${verified.dropped} AI suggestion${verified.dropped === 1 ? "" : "s"} discarded after verification`,
        );
      }

      const findings: DraftFinding[] = [];
      for (const item of verified.findings) {
        const finding: DraftFinding = {
          ruleId: "AIR-001",
          legacyId: "ai/review",
          category: "agent-safety",
          severity: item.severity,
          confidence: "medium",
          file: item.file,
          line: item.line,
          title: item.title,
          why: item.explanation,
          fixHint: "Confirm the risk, then apply the suggested replacement on that line.",
          lineText: item.lineText,
        };
        if (item.replacement !== undefined) {
          finding.fix = {
            safety: "review",
            edits: [{ file: item.file, line: item.line, replacement: item.replacement }],
          };
        }
        findings.push(finding);
      }

      return findings;
    },
  },
];
