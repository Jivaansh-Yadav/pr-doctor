/**
 * AGT-007 — the code that was never written.
 *
 * A model asked for a long file will sometimes stop at the interesting part and leave a comment
 * saying the rest is unchanged: `// ... existing code ...`. It reads like an edit of existing code,
 * and it compiles, because a comment is a comment — the function it was supposed to contain simply
 * does not exist. The same happens with `// rest of the implementation` in a file nobody opened.
 *
 * The rule reads comment bodies only. A regex that searches for the phrase is not the phrase, a
 * markdown paragraph about it is not a defect, and a fixture that contains it is a test case.
 */

import type { DraftFinding, Rule, Severity } from "@repo-doctor/core";
import { commentBody, filesToScan, isData, isFixture, isProse } from "../files.js";

interface Marker {
  pattern: RegExp;
  severity: Severity;
  /** Shown in the finding so the reader knows which phrase matched, without echoing the line. */
  label: string;
}

/**
 * Phrases that mean "code is missing here". Narrow on purpose: "unchanged" alone appears in real
 * explanations, so it only counts when it is the whole comment.
 */
const MARKERS: readonly Marker[] = [
  { pattern: /\bexisting code\b/i, severity: "high", label: "… existing code …" },
  {
    pattern: /\brest of (the )?(implementation|code|file|method|function|class|module)\b/i,
    severity: "high",
    label: "rest of the implementation",
  },
  { pattern: /\bsame as (before|above|previous)\b/i, severity: "medium", label: "same as before" },
  {
    pattern: /\b(code|implementation|body|logic)\s+(is\s+|was\s+)?omitted\b/i,
    severity: "high",
    label: "code omitted",
  },
  { pattern: /\bomitted for brevity\b/i, severity: "high", label: "omitted for brevity" },
  { pattern: /^\.\.\.\s*(the\s+)?(rest|remaining)\b/i, severity: "high", label: "… rest …" },
  {
    pattern: /\b(unchanged|no change) (code|implementation|logic)\b/i,
    severity: "medium",
    label: "unchanged code",
  },
  {
    pattern: /^(the )?(remaining|rest of the) code$/i,
    severity: "medium",
    label: "remaining code",
  },
  { pattern: /^unchanged\.?$/i, severity: "medium", label: "unchanged" },
];

/**
 * "never sees unchanged code" is a sentence about the phrase, not a stand-in for code that is
 * missing. A negation in the same clause before the phrase disqualifies it; the same negation after
 * it does not, because "the rest of the code is not included" is exactly the elision this rule is
 * for.
 */
const NEGATION = /\b(?:never|not|no longer|avoid(?:s|ing)?|without|instead of|rather than)\b[^.;:]{0,60}$/i;

/** First match wins: the list is ordered most severe first. */
function strongest(body: string): Marker | null {
  for (const marker of MARKERS) {
    const match = marker.pattern.exec(body);
    if (match && !NEGATION.test(body.slice(0, match.index))) return marker;
  }
  return null;
}

export const AGT_007: Rule = {
  id: "AGT-007",
  slug: "agent/elided-code",
  title: "Placeholder comment instead of code",
  category: "agent-safety",
  severity: "high",
  confidence: "medium",
  passes: ["commit", "pr", "manual", "scheduled", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches:
      "A comment standing in for code the change never wrote, such as a note that the rest is unchanged",
    fix: "Write the code the comment stands in for, or delete the comment if nothing was meant to be there.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await filesToScan(
      ctx,
      (path) => !isProse(path) && !isData(path) && !isFixture(path),
    )) {
      for (const addition of file.lines) {
        const body = commentBody(addition.text);
        if (body === null) continue;
        const marker = strongest(body);
        if (!marker) continue;

        findings.push({
          ruleId: "AGT-007",
          legacyId: "agent/elided-code",
          category: "agent-safety",
          severity: marker.severity,
          confidence: marker.severity === "high" ? "high" : "medium",
          file: file.path,
          line: addition.line,
          title: `Elided code: "${marker.label}"`,
          why:
            "The comment says the code that belongs here already exists somewhere else, but a comment is not code: " +
            "whatever this placeholder replaced is now missing, and the file still compiles because nothing calls it. " +
            "This is the shape a truncated model response leaves behind.",
          fixHint:
            "Write the implementation, or delete the comment. If the code really is elsewhere, name the file and the " +
            "symbol so a reader can check.",
          lineText: addition.text.trim(),
        });
      }
    }

    return findings;
  },
};
