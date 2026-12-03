/**
 * AGT-002 — characters a human cannot see.
 *
 * Trojan-source is the shape to worry about: a bidi override makes a line render in an order that
 * has nothing to do with the bytes the interpreter runs, so `access = user.admin` can be read while
 * something else executes. Zero-width characters do the same job more quietly — they split an
 * identifier, hide a condition, or make a string that looks constant not be one.
 *
 * The rule names the code point instead of quoting it. A finding that copies the character into the
 * pull request would fight the reader's renderer on the same terms as the attack.
 */

import type { DraftFinding, Rule, Severity } from "@repo-doctor/core";
import { filesToScan } from "../files.js";

interface Invisible {
  name: string;
  severity: Severity;
  /** A BOM on line 1 is a file-encoding artefact, not a trick: skip it there. */
  bom?: boolean;
}

const INVISIBLE = new Map<number, Invisible>([
  [0x200b, { name: "ZERO WIDTH SPACE", severity: "medium" }],
  [0x200c, { name: "ZERO WIDTH NON-JOINER", severity: "medium" }],
  [0x200d, { name: "ZERO WIDTH JOINER", severity: "medium" }],
  [0x200e, { name: "LEFT-TO-RIGHT MARK", severity: "medium" }],
  [0x200f, { name: "RIGHT-TO-LEFT MARK", severity: "medium" }],
  [0x202a, { name: "LEFT-TO-RIGHT EMBEDDING", severity: "critical" }],
  [0x202b, { name: "RIGHT-TO-LEFT EMBEDDING", severity: "critical" }],
  [0x202c, { name: "POP DIRECTIONAL FORMATTING", severity: "critical" }],
  [0x202d, { name: "LEFT-TO-RIGHT OVERRIDE", severity: "critical" }],
  [0x202e, { name: "RIGHT-TO-LEFT OVERRIDE", severity: "critical" }],
  [0x2060, { name: "WORD JOINER", severity: "medium" }],
  [0x2061, { name: "FUNCTION APPLICATION", severity: "medium" }],
  [0x2062, { name: "INVISIBLE TIMES", severity: "medium" }],
  [0x2063, { name: "INVISIBLE SEPARATOR", severity: "medium" }],
  [0x2064, { name: "INVISIBLE PLUS", severity: "medium" }],
  [0x2066, { name: "LEFT-TO-RIGHT ISOLATE", severity: "critical" }],
  [0x2067, { name: "RIGHT-TO-LEFT ISOLATE", severity: "critical" }],
  [0x2068, { name: "FIRST STRONG ISOLATE", severity: "critical" }],
  [0x2069, { name: "POP DIRECTIONAL ISOLATE", severity: "critical" }],
  [0xfeff, { name: "ZERO WIDTH NO-BREAK SPACE", severity: "medium", bom: true }],
]);

/** U+E0000–U+E007F: the "tag" block. Invisible in every renderer and ignored by every parser. */
const TAG_START = 0xe0000;
const TAG_END = 0xe007f;

function invisibleAt(codePoint: number): Invisible | null {
  const known = INVISIBLE.get(codePoint);
  if (known) return known;
  if (codePoint >= TAG_START && codePoint <= TAG_END) {
    return { name: "TAG CHARACTER", severity: "critical" };
  }
  return null;
}

export function hex(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * A joiner inside a non-Latin word is how the script is written: Persian and Devanagari use ZWNJ,
 * and an emoji sequence is glued with ZWJ. Neither is hiding anything from a reader, so a joiner
 * whose neighbour is outside the Latin block is left alone.
 */
function isJoinerInNativeText(codePoint: number, before: number, after: number): boolean {
  if (codePoint !== 0x200c && codePoint !== 0x200d) return false;
  const nonLatin = (cp: number): boolean => cp >= 0x0530;
  return nonLatin(before) || nonLatin(after);
}

interface Occurrence {
  codePoint: number;
  name: string;
  severity: Severity;
}

/** Every invisible character on one line, plus the line with them replaced by their names. */
export function inspectLine(
  text: string,
  options: { firstLine: boolean },
): { found: Occurrence[]; masked: string } {
  const found: Occurrence[] = [];
  let masked = "";
  let before = 0;

  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index) ?? 0;
    const width = codePoint > 0xffff ? 2 : 1;
    const after = text.codePointAt(index + width) ?? 0;
    const invisible = invisibleAt(codePoint);
    const isBom = invisible?.bom === true && options.firstLine && index === 0;
    const nativeText = isJoinerInNativeText(codePoint, before, after);
    if (invisible && !isBom && !nativeText) {
      found.push({ codePoint, name: invisible.name, severity: invisible.severity });
      masked += `<${hex(codePoint)}>`;
    } else {
      masked += text.slice(index, index + width);
    }
    before = codePoint;
    index += width;
  }

  return { found, masked };
}

function countByCodePoint(
  occurrences: readonly Occurrence[],
): Array<{ codePoint: number; name: string; count: number }> {
  const counts = new Map<number, { codePoint: number; name: string; count: number }>();
  for (const occurrence of occurrences) {
    const entry = counts.get(occurrence.codePoint);
    if (entry) entry.count += 1;
    else
      counts.set(occurrence.codePoint, {
        codePoint: occurrence.codePoint,
        name: occurrence.name,
        count: 1,
      });
  }
  return [...counts.values()].sort((a, b) => a.codePoint - b.codePoint);
}

const SEVERITY_ORDER: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

function worst(occurrences: readonly Occurrence[]): Severity {
  for (const severity of SEVERITY_ORDER) {
    if (occurrences.some((occurrence) => occurrence.severity === severity)) return severity;
  }
  return "medium";
}

export const AGT_002: Rule = {
  id: "AGT-002",
  slug: "agent/hidden-unicode",
  title: "Invisible Unicode character in the change",
  category: "agent-safety",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "manual", "scheduled", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches:
      "A zero-width, bidirectional or tag code point that changes how code reads without changing how it runs",
    fix: "Delete the character. If a string genuinely needs a zero-width joiner, build it from an escape (`\\u200d`) so the source shows what it holds.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await filesToScan(ctx)) {
      const occurrences: Occurrence[] = [];
      let firstLine: number | null = null;
      let firstMasked = "";

      for (const addition of file.lines) {
        const result = inspectLine(addition.text, {
          firstLine: addition.line === 1 && file.lines[0] === addition,
        });
        if (result.found.length === 0) continue;
        occurrences.push(...result.found);
        if (firstLine === null) {
          firstLine = addition.line;
          firstMasked = result.masked.trim();
        }
      }

      if (firstLine === null) continue;

      const listed = countByCodePoint(occurrences);
      const names = listed.slice(0, 3).map((entry) => `${hex(entry.codePoint)} ${entry.name}`);
      const extra = listed.length > 3 ? `, and ${listed.length - 3} more` : "";
      const severity = worst(occurrences);
      const bidi = occurrences.some((occurrence) => occurrence.severity === "critical");

      findings.push({
        ruleId: "AGT-002",
        legacyId: "agent/hidden-unicode",
        category: "agent-safety",
        severity,
        confidence: "high",
        file: file.path,
        line: firstLine,
        title: `Invisible Unicode: ${names.join(", ")}${extra}`,
        why:
          `${occurrences.length} invisible code point${occurrences.length === 1 ? "" : "s"} in this file ` +
          `(${names.join(", ")}${extra}). ` +
          (bidi
            ? "A bidirectional control reverses how the rest of the line renders, so the code a reviewer reads is not the code that runs; a tag character is invisible in every editor and meaningless to a compiler that does not strip it."
            : "A zero-width character splits an identifier or hides a condition: `admin` and `adm\\u200bin` can look identical on screen and be different strings."),
        fixHint:
          "Delete the character. If a string genuinely needs one — an emoji sequence, a Persian or Devanagari word — " +
          "write it as an escape (`\\u200d`) so the source shows what it holds.",
        lineText: firstMasked,
        fingerprintExtra: "hidden-unicode",
      });
    }

    return findings;
  },
};
