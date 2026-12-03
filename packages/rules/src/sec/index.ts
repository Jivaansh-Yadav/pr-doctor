/**
 * Secret rules. The detection lives in `scan.ts`; this file only turns one pattern into one rule,
 * so that an id in `.repo-doctor.yml` addresses exactly one thing and the docs table stays honest.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { maskedEvidence, scanSecrets, suggestionFor } from "./scan.js";
import { SECRET_PATTERNS, type SecretPattern } from "./table.js";

/** A rule needs both of these to be complete, per AGENTS.md: fixtures and docs. */
function secretRule(pattern: SecretPattern): Rule {
  return {
    id: pattern.id,
    slug: pattern.slug,
    title: pattern.title,
    category: "secrets",
    severity: pattern.severity,
    confidence: "high",
    // A secret is worth catching before it is pushed, not only when a pull request opens.
    passes: ["commit", "pr", "manual", "local", "scheduled"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 1,
    agentSensitive: true,
    docs: {
      catches: pattern.title,
      fix: pattern.fixHint,
    },
    async detect(ctx) {
      const hits = await scanSecrets(ctx);
      const findings: DraftFinding[] = [];

      for (const hit of hits) {
        if (hit.pattern.id !== pattern.id) continue;

        const finding: DraftFinding = {
          ruleId: pattern.id,
          legacyId: pattern.slug,
          category: "secrets",
          severity: pattern.severity,
          confidence: "high",
          file: hit.file,
          line: hit.line,
          title: pattern.title,
          why: `${pattern.why} ${maskedEvidence(hit.value)}`,
          fixHint: pattern.fixHint,
          lineText: hit.lineText,
        };

        const fix = suggestionFor(hit.file, hit.line, hit.lineText, hit.value, hit.identifier);
        if (fix) finding.fix = fix;
        findings.push(finding);
      }

      return findings;
    },
  };
}

export const SEC_RULES: readonly Rule[] = SECRET_PATTERNS.map(secretRule);
