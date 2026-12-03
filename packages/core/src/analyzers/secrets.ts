/**
 * Secrets analyzer. Reports committed credentials on added lines only, never repeats the value,
 * and offers a single-line `process.env.*` suggestion when the identifier is unambiguous.
 */

import type { AddedLine, Analyzer, AnalyzerContext, DiffFile, Finding, FindingFix } from "../types.js";
import { findingId } from "../id.js";
import { isIgnored } from "../globs.js";
import { maskValue, toEnvName } from "../entropy.js";
import { SECRET_RULES, findEntropyMatch, type SecretRule } from "../secret-rules.js";
import { legacyRuleSettings } from "../config.js";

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
  if (/\.(min\.js|map|lock|png|jpe?g|gif|svg|ico|woff2?|ttf|pdf|zip|wasm)$/i.test(path)) return false;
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

function suggestionFor(file: string, line: string, value: string, identifier?: string): FindingFix | undefined {
  if (/(^|\/)\.env(\.|$)/.test(file)) return undefined; // .env files have no code alternative
  const dot = file.lastIndexOf(".");
  if (dot < 0 || !CODE_EXTENSIONS.has(file.slice(dot))) return undefined;

  const name = identifier ?? inferIdentifier(line);
  if (!name) return undefined;

  // Only rewrite a plain quoted literal: template literals and unquoted values would produce
  // syntactically broken suggestions.
  const at = line.indexOf(value);
  const quoteBefore = at > 0 ? line[at - 1] : undefined;
  const quoteAfter = line[at + value.length];
  if (quoteBefore !== '"' && quoteBefore !== "'") return undefined;
  if (quoteAfter !== quoteBefore) return undefined;

  const quoted = `${quoteBefore}${value}${quoteAfter}`;
  const replacement = line.replace(quoted, `process.env.${toEnvName(name)}`);
  if (replacement === line || replacement.includes("\n")) return undefined;
  return { replacement };
}

function ruleExplanation(rule: SecretRule, value: string): string {
  return `${rule.hint} Masked match: ${maskValue(value)} (${value.length} characters).`;
}

async function findingFor(
  file: DiffFile,
  addition: AddedLine,
  rule: SecretRule,
  value: string,
  identifier?: string,
): Promise<Finding> {
  const finding: Finding = {
    id: await findingId(rule.id, file.path, addition.text),
    rule: rule.id,
    severity: rule.severity,
    file: file.path,
    line: addition.line,
    title: rule.title,
    explanation: ruleExplanation(rule, value),
    source: "secrets",
  };

  const fix = suggestionFor(file.path, addition.text, value, identifier);
  if (fix) finding.fix = fix;
  return finding;
}

/** The analyzer. One finding per line: the most specific rule wins. */
export async function analyzeSecrets(ctx: AnalyzerContext): Promise<Finding[]> {
  const settings = legacyRuleSettings(ctx.config);
  if (!settings.secrets.enabled) return [];

  const findings: Finding[] = [];

  for (const file of ctx.files) {
    if (!isSecretScannableFile(file.path, ctx.config.ignore.paths)) continue;

    // Only the last ten lines matter to the markdown-example check. Keeping every line of the file
    // here made this loop quadratic on large additions.
    const recent: string[] = [];
    const remember = (text: string) => {
      recent.push(text);
      if (recent.length > 10) recent.shift();
    };

    for (const addition of file.additions) {
      const line = addition.text;
      const isExample = isMarkdownExample(file.path, line, recent);
      remember(line);
      if (isExample) continue;

      let matched = false;
      for (const rule of SECRET_RULES) {
        if (matched) break;
        for (const match of line.matchAll(rule.re)) {
          const range = match.indices?.[rule.valueGroup ?? 0];
          if (!range) continue;
          const value = line.slice(range[0], range[1]);
          if (rule.accept && !rule.accept(value)) continue;
          findings.push(await findingFor(file, addition, rule, value));
          matched = true;
          break;
        }
      }

      if (matched) continue;

      const entropy = findEntropyMatch(line);
      if (entropy) {
        findings.push(await findingFor(file, addition, entropy.rule, entropy.value, entropy.identifier));
      }
    }
  }

  return findings;
}

export const secretsAnalyzer: Analyzer = { name: "secrets", run: analyzeSecrets };
