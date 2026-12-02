/**
 * A tolerant SQL reader. Not a parser: it splits added lines into statements while respecting
 * strings, dollar quoting and comments so that `;` inside a body does not split a statement.
 * Everything keeps its offset, which is what lets us report the real new-file line number.
 */

import type { AddedLine } from "./types.js";

export interface SqlStatement {
  /** Statement text without the trailing semicolon. */
  text: string;
  /** Offset of the first non-whitespace character in the joined source. */
  offset: number;
}

export interface SqlChunk {
  statements: SqlStatement[];
  /** 1-based new-file line for a character offset in the joined source. */
  lineAt(offset: number): number;
  length: number;
}

const IDENT = `(?:"(?:[^"]|"")*"|[A-Za-z_][\\w$]*)`;
const QUALIFIED = `(${IDENT}(?:\\s*\\.\\s*${IDENT})?)`;

function skipString(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === quote) {
      if (text[i + 1] === quote) {
        i += 2; // doubled quote inside a string
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

function skipDollarQuote(text: string, start: number): number {
  const tagMatch = /^\$[A-Za-z_]*\$/.exec(text.slice(start));
  if (!tagMatch) return start + 1;
  const tag = tagMatch[0];
  const end = text.indexOf(tag, start + tag.length);
  return end === -1 ? text.length : end + tag.length;
}

/** Split added lines into statements, tracking where each one starts. */
export function splitSql(additions: readonly AddedLine[]): SqlChunk {
  const text = additions.map((addition) => addition.text).join("\n");
  const lineStarts: Array<{ offset: number; line: number }> = [];
  let cursor = 0;
  for (const addition of additions) {
    lineStarts.push({ offset: cursor, line: addition.line });
    cursor += addition.text.length + 1;
  }

  const statements: SqlStatement[] = [];
  let statementStart = 0;

  const push = (end: number) => {
    // Skip whitespace and leading comments so the statement starts at its first keyword.
    let start = statementStart;
    while (start < end) {
      const char = text[start];
      if (char === " " || char === "\t" || char === "\n" || char === "\r") {
        start += 1;
      } else if (char === "-" && text[start + 1] === "-") {
        const newline = text.indexOf("\n", start);
        start = newline === -1 || newline > end ? end : newline + 1;
      } else if (char === "/" && text[start + 1] === "*") {
        const close = text.indexOf("*/", start + 2);
        start = close === -1 || close > end ? end : close + 2;
      } else {
        break;
      }
    }

    const raw = text.slice(start, end);
    if (raw.trim().length > 0) {
      statements.push({ text: raw.trim(), offset: start });
    }
    statementStart = end + 1;
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "'") {
      i = skipString(text, i, "'");
    } else if (char === '"') {
      i = skipString(text, i, '"');
    } else if (char === "$") {
      i = skipDollarQuote(text, i);
    } else if (char === "-" && text[i + 1] === "-") {
      const newline = text.indexOf("\n", i);
      i = newline === -1 ? text.length : newline + 1;
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (char === ";") {
      push(i);
      i += 1;
    } else {
      i += 1;
    }
  }
  if (statementStart < text.length) push(text.length);

  return {
    statements,
    length: text.length,
    lineAt(offset: number): number {
      let line = lineStarts[0]?.line ?? 1;
      for (const entry of lineStarts) {
        if (entry.offset <= offset) line = entry.line;
        else break;
      }
      return line;
    },
  };
}

/**
 * Blank out the parts of a statement that PostgreSQL never executes: string literals,
 * dollar-quoted bodies and comments. Patterns run against the masked text so a `create table`
 * inside a log message or a migration helper function is not mistaken for a real one, and an
 * `enable row level security` buried in a function body does not silence a missing one.
 * Quoted identifiers survive, since they name objects, and the length is unchanged so every
 * offset from a match still points at the same place in the original text.
 */
export function maskSql(text: string): string {
  const out = text.split("");

  const blank = (from: number, to: number) => {
    for (let i = from; i < to && i < out.length; i += 1) {
      if (out[i] !== "\n") out[i] = " ";
    }
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];

    if (char === "-" && text[i + 1] === "-") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (char === "'") {
      const stop = skipString(text, i, "'");
      blank(i, stop);
      i = stop;
    } else if (char === "$") {
      const stop = skipDollarQuote(text, i);
      if (stop === i + 1) {
        i += 1; // a lone `$`, e.g. inside a parameter name
      } else {
        blank(i, stop);
        i = stop;
      }
    } else {
      i += 1;
    }
  }

  return out.join("");
}

export interface TableName {
  schema: string;
  name: string;
  /** `schema.name`, lowercased and unquoted — the identity used for matching. */
  key: string;
  /** Readable form for messages, e.g. `public.orders`. */
  display: string;
}

function unquote(identifier: string): string {
  const trimmed = identifier.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  return trimmed.replace(/"/g, "");
}

export function parseTableName(raw: string): TableName {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i];
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if (char === "." && !inQuotes) {
      parts.push(current);
      current = "";
    } else if (char !== undefined) {
      current += char;
    }
  }
  parts.push(current);

  const cleaned = parts.map((part) => unquote(part).trim()).filter(Boolean);
  const name = cleaned[cleaned.length - 1] ?? "";
  const schema = cleaned.length > 1 ? (cleaned[cleaned.length - 2] ?? "public") : "public";
  return {
    schema: schema.toLowerCase(),
    name: name.toLowerCase(),
    key: `${schema.toLowerCase()}.${name.toLowerCase()}`,
    display: `${schema.toLowerCase()}.${name.toLowerCase()}`,
  };
}

export const SQL_PATTERNS = {
  createTable: new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${QUALIFIED}`,
    "i",
  ),
  enableRls: new RegExp(
    `alter\\s+table\\s+(?:only\\s+)?${QUALIFIED}\\s+enable\\s+row\\s+level\\s+security`,
    "i",
  ),
  createPolicy: new RegExp(
    `create\\s+policy\\s+(?:if\\s+not\\s+exists\\s+)?(?:"(?:[^"]|"")*"|[A-Za-z_][\\w$]*)\\s+on\\s+${QUALIFIED}`,
    "i",
  ),
  grant: /grant\s+([\s\S]*?)\s+on\s+([\s\S]*?)\s+to\s+([\s\S]*)/i,
  openPolicy: /(?:using|with\s+check)\s*\(\s*true\s*\)/i,
  bucketInsert: /insert\s+into\s+storage\s*\.\s*buckets\b/i,
} as const;
