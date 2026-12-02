/**
 * Redaction. Any text that a secret rule matches is replaced with `[REDACTED:<rule>]` before it can
 * reach an LLM prompt, a log line or a check summary. This is deliberately broader than detection:
 * losing a few characters of context is cheaper than leaking a key.
 */

import type { DiffFile } from "./types.js";
import { SECRET_RULES, findEntropyMatch, type SecretRule } from "./secret-rules.js";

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

function redactRule(text: string, rule: SecretRule): TextRedaction {
  const group = rule.valueGroup ?? 0;
  let output = "";
  let cursor = 0;
  const rules: string[] = [];

  for (const match of text.matchAll(rule.re)) {
    const range = match.indices?.[group];
    if (!range) continue;
    const value = text.slice(range[0], range[1]);
    if (rule.accept && !rule.accept(value)) continue;
    output += text.slice(cursor, range[0]);
    output += `[REDACTED:${rule.id}]`;
    cursor = range[1];
    rules.push(rule.id);
  }

  if (rules.length === 0) return { text, rules };
  return { text: output + text.slice(cursor), rules };
}

/** Redact a single line. Used by the AI analyzer before anything is sent to a model. */
export function redactText(text: string): TextRedaction {
  let working = text;
  const rules: string[] = [];

  for (const rule of SECRET_RULES) {
    const result = redactRule(working, rule);
    working = result.text;
    rules.push(...result.rules);
  }

  // The entropy rule is contextual, so it runs on the already-redacted text.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const match = findEntropyMatch(working);
    if (!match) break;
    working = `${working.slice(0, match.start)}[REDACTED:${match.rule.id}]${working.slice(match.end)}`;
    rules.push(match.rule.id);
  }

  return { text: working, rules };
}

/** True when the text still carries something a secret rule recognises. */
export function containsSecret(text: string): boolean {
  return redactText(text).rules.length > 0;
}

function redactPatch(patch: string): string {
  return patch
    .split("\n")
    .map((line) => redactText(line).text)
    .join("\n");
}

/** Redact every added line (and the raw patch) of a diff. */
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
