/**
 * The secrets scan. Rules read added lines through `RepoView`, so the scan is expressed over the
 * view; the result is memoised per context because eleven rules ask the same question and the
 * answer cannot change inside one pass.
 *
 * Two behaviours are inherited from the v1 analyzer on purpose, because both were there to stop
 * noise rather than to save work: only the first matching pattern on a line wins (one finding per
 * line), and a markdown example that mentions "example" / "placeholder" is not a finding.
 */

import type { AddedLine, RuleContext } from "@repo-doctor/core";
import {
  isIgnored,
  looksLikePlaceholder,
  maskValue,
  shannonEntropy,
  toEnvName,
} from "@repo-doctor/core";
import type { Fix } from "@repo-doctor/core";
import { findEntropyMatch, PATTERN_BY_ID, SECRET_PATTERNS, type SecretPattern } from "./table.js";

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "composer.lock",
  "poetry.lock",
  "Cargo.lock",
  "go.sum",
  "Gemfile.lock",
]);

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);

export function isSecretScannableFile(path: string, ignorePaths: readonly string[]): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (LOCKFILES.has(base)) return false;
  if (/\.(min\.js|map|lock|png|jpe?g|gif|svg|ico|woff2?|ttf|pdf|zip|wasm)$/i.test(path))
    return false;
  if (isIgnored(path, ignorePaths)) return false;
  return true;
}

// A URL is never the word "example", even when its host is `db.example.com`.
const URL_IN_TEXT = /[a-z][a-z0-9+.-]*:\/\/\S+/gi;

function mentionsExample(text: string): boolean {
  return /example|placeholder|sample|fake/i.test(text.replace(URL_IN_TEXT, " "));
}

function isMarkdownExample(path: string, line: string, history: readonly string[]): boolean {
  if (!/\.(md|mdx)$/i.test(path)) return false;
  return mentionsExample(line) || history.slice(-10).some(mentionsExample);
}

function inferIdentifier(line: string): string | undefined {
  const declaration = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/.exec(line);
  if (declaration?.[1]) return declaration[1];
  const assignment = /^\s*([A-Za-z_$][\w$]*)\s*[:=]/.exec(line);
  return assignment?.[1];
}

/**
 * A `process.env.*` suggestion, only when the rewrite cannot be wrong: a plain quoted literal on
 * one line, in a code file, for a variable we can name. `.env` files get no suggestion — there is
 * no code alternative there.
 */
function suggestionFor(
  file: string,
  lineNumber: number,
  line: string,
  value: string,
  identifier?: string,
): Fix | undefined {
  if (/(^|\/)\.env(\.|$)/.test(file)) return undefined;
  const dot = file.lastIndexOf(".");
  if (dot < 0 || !CODE_EXTENSIONS.has(file.slice(dot))) return undefined;

  const name = identifier ?? inferIdentifier(line);
  if (!name) return undefined;

  const at = line.indexOf(value);
  const quoteBefore = at > 0 ? line[at - 1] : undefined;
  const quoteAfter = line[at + value.length];
  if (quoteBefore !== '"' && quoteBefore !== "'") return undefined;
  if (quoteAfter !== quoteBefore) return undefined;

  const replacement = line.replace(
    `${quoteBefore}${value}${quoteAfter}`,
    `process.env.${toEnvName(name)}`,
  );
  if (replacement === line || replacement.includes("\n")) return undefined;
  return { safety: "review", edits: [{ file, line: lineNumber, replacement }] };
}

export interface SecretHit {
  file: string;
  line: number;
  lineText: string;
  pattern: SecretPattern;
  value: string;
  identifier?: string;
}

const cache = new WeakMap<RuleContext, Promise<SecretHit[]>>();

async function scan(ctx: RuleContext): Promise<SecretHit[]> {
  const hits: SecretHit[] = [];
  const files = await ctx.view.files();

  for (const info of files) {
    if (!isSecretScannableFile(info.path, ctx.config.ignore.paths)) continue;

    const additions = await ctx.view.added(info.path);
    if (additions.length === 0) continue;

    // Only the last ten lines matter to the markdown-example check. Keeping every line of the file
    // here made the loop quadratic on large additions.
    const recent: string[] = [];
    const remember = (text: string) => {
      recent.push(text);
      if (recent.length > 10) recent.shift();
    };

    for (const addition of additions) {
      const line = addition.text;
      const isExample = isMarkdownExample(info.path, line, recent);
      remember(line);
      if (isExample) continue;

      const hit = matchLine(info.path, addition, line);
      if (hit) hits.push(hit);
    }
  }

  return hits;
}

function matchLine(path: string, addition: AddedLine, line: string): SecretHit | null {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.id === "SEC-011") continue; // contextual, handled below
    for (const match of line.matchAll(pattern.re)) {
      const range = match.indices?.[pattern.valueGroup ?? 0];
      if (!range) continue;
      const value = line.slice(range[0], range[1]);
      if (pattern.accept && !pattern.accept(value)) continue;
      return { file: path, line: addition.line, lineText: line, pattern, value };
    }
  }

  const entropy = findEntropyMatch(line, shannonEntropy, looksLikePlaceholder);
  const pattern = PATTERN_BY_ID.get("SEC-011");
  if (entropy && pattern) {
    return {
      file: path,
      line: addition.line,
      lineText: line,
      pattern,
      value: entropy.value,
      identifier: entropy.identifier,
    };
  }
  return null;
}

/** Every secret hit in this view, scanned once. */
export function scanSecrets(ctx: RuleContext): Promise<SecretHit[]> {
  const existing = cache.get(ctx);
  if (existing) return existing;
  const started = scan(ctx);
  cache.set(ctx, started);
  return started;
}

/** The masked evidence line: the value itself never leaves the scanner. */
export function maskedEvidence(value: string): string {
  return `Masked match: ${maskValue(value)} (${value.length} characters).`;
}

export { suggestionFor };
