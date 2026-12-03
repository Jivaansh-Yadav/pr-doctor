/**
 * Redaction. Any text a secret pattern matches is replaced with `[REDACTED:<rule>]` before it can
 * reach an LLM prompt, a log line or a check summary. This is deliberately broader than detection:
 * losing a few characters of context is cheaper than leaking a key.
 *
 * Lives with the rules, not in core, because it is the same table that decides what a secret is —
 * two tables would drift, and the one that drifted would be the one leaking.
 */

import type { DiffFile } from "@repo-doctor/core";
import { looksLikePlaceholder, shannonEntropy } from "@repo-doctor/core";
import { findEntropyMatch, PATTERN_BY_ID, SECRET_PATTERNS } from "./sec/table.js";

export interface Redaction {
  file: string;
  line: number;
  rule: string;
}

export interface RedactResult {
  files: DiffFile[];
  redactions: Redaction[];
}

interface TextRedaction {
  text: string;
  rules: string[];
}

type Pattern = (typeof SECRET_PATTERNS)[number];

function redactPattern(text: string, pattern: Pattern): TextRedaction {
  const group = pattern.valueGroup ?? 0;
  let output = "";
  let cursor = 0;
  const rules: string[] = [];

  for (const match of text.matchAll(pattern.re)) {
    const range = match.indices?.[group];
    if (!range) continue;
    const value = text.slice(range[0], range[1]);
    if (pattern.accept && !pattern.accept(value)) continue;
    output += text.slice(cursor, range[0]);
    output += `[REDACTED:${pattern.id}]`;
    cursor = range[1];
    rules.push(pattern.id);
  }

  if (rules.length === 0) return { text, rules };
  return { text: output + text.slice(cursor), rules };
}

/** Redact a single line. Used by the AI rule before anything is sent to a model. */
export function redactText(text: string): TextRedaction {
  let working = text;
  const rules: string[] = [];

  for (const pattern of SECRET_PATTERNS) {
    if (pattern.id === "SEC-011") continue; // contextual, handled below
    const result = redactPattern(working, pattern);
    working = result.text;
    rules.push(...result.rules);
  }

  // The entropy pattern is contextual, so it runs on the already-redacted text.
  const entropy = PATTERN_BY_ID.get("SEC-011");
  if (entropy) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const match = findEntropyMatch(working, shannonEntropy, looksLikePlaceholder);
      if (!match) break;
      working = `${working.slice(0, match.start)}[REDACTED:${entropy.id}]${working.slice(match.end)}`;
      rules.push(entropy.id);
    }
  }

  return { text: working, rules };
}

/** True when the text still carries something a secret pattern recognises. */
export function containsSecret(text: string): boolean {
  return redactText(text).rules.length > 0;
}

function redactPatch(patch: string): string {
  return patch
    .split("\n")
    .map((line) => redactText(line).text)
    .join("\n");
}

/** Redact every added line (and the raw patch) of a change. */
export function redactDiff(files: readonly DiffFile[]): RedactResult {
  const redactions: Redaction[] = [];

  const redacted = files.map((file) => {
    const additions = file.additions.map((addition) => {
      const result = redactText(addition.text);
      for (const rule of result.rules) {
        redactions.push({ file: file.path, line: addition.line, rule });
      }
      return { line: addition.line, text: result.text };
    });

    const next: DiffFile = { path: file.path, status: file.status, additions };
    if (file.patch !== undefined) next.patch = redactPatch(file.patch);
    return next;
  });

  return { files: redacted, redactions };
}
