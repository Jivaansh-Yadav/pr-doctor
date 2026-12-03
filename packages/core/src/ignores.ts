/**
 * Inline ignores.
 *
 *   // repo-doctor-ignore SEC-011: generated fixture, not a real credential
 *
 * A rule is sometimes wrong about one line, and arguing with it in a config file is the wrong
 * shape: the reason belongs next to the code it excuses. A directive covers the line it sits on and
 * the line below it, so both styles read naturally:
 *
 *   // repo-doctor-ignore SEC-011: generated fixture
 *   const key = "...";
 *
 * The parser is deliberately strict about *where* the marker may appear — inside a comment, at the
 * start of the line — because the marker also appears in this package's own source, in
 * documentation and in tests. Anything that is not a comment is not a directive.
 */

import { collectVisibleLines } from "./diff.js";
import type { Finding, RepoView } from "./types.js";

export const IGNORE_MARKER = "repo-doctor-ignore";

/** A reason shorter than this is not a reason, it is a shrug. */
export const MIN_REASON_LENGTH = 8;

/** More directives than this in a single change is a mass suppression, not a decision. */
export const MAX_IGNORES_PER_CHANGE = 3;

export interface IgnoreDirective {
  file: string;
  /** The line the comment sits on. The directive covers it and the line after it. */
  line: number;
  /** Rule ids, slugs or family globs (`SEC-*`). Empty means "every rule". */
  rules: string[];
  /** Everything after the first colon, trimmed. `undefined` when there is no colon. */
  reason?: string;
  /** The comment as written, for the audit trail. */
  raw: string;
}

export interface ParsedIgnore {
  rules: string[];
  reason?: string;
}

/** Everything before the marker must be a comment opener and whitespace. */
const COMMENT_PREFIX = /^\s*(?:\/\/+|#+|--+|\/\*+|\*|<!--)\s*$/;

const RULE_TOKEN = /^[A-Z]{2,4}-(?:\d{3}|\*)$/;

const TRAILING_COMMENT_CLOSE = /\s*(?:-->|\*\/)\s*$/;

/**
 * Read one line. Returns `null` when the line carries no directive, which is the common case: this
 * runs over every added line of every changed file.
 */
export function parseIgnoreLine(raw: string): ParsedIgnore | null {
  const at = raw.indexOf(IGNORE_MARKER);
  if (at === -1) return null;

  const before = raw.slice(0, at);
  if (!COMMENT_PREFIX.test(before)) return null;

  // `repo-doctor-ignoreEnabled` is a different word; the marker must end here.
  const after = raw.slice(at + IGNORE_MARKER.length);
  if (after.length > 0 && /[A-Za-z0-9_-]/.test(after.charAt(0))) return null;

  const body = after.replace(TRAILING_COMMENT_CLOSE, "").trim();
  const colon = body.indexOf(":");
  const rulePart = (colon === -1 ? body : body.slice(0, colon)).trim();
  const reason = colon === -1 ? undefined : body.slice(colon + 1).trim() || undefined;

  const rules = rulePart
    .split(/[,\s]+/)
    .map((token) => token.trim())
    .filter((token) => RULE_TOKEN.test(token));

  return { rules, ...(reason !== undefined ? { reason } : {}) };
}

/** Why a directive is not acceptable, or `undefined` when it is. */
export function directiveProblem(directive: IgnoreDirective): string | undefined {
  if (directive.rules.length === 0) return "names no rule";
  if (directive.reason === undefined) return "has no reason";
  if (directive.reason.length < MIN_REASON_LENGTH) return "has a reason too short to explain anything";
  return undefined;
}

function matches(rule: string, rules: readonly string[]): boolean {
  if (rules.length === 0) return true;
  for (const entry of rules) {
    if (entry === rule) return true;
    if (entry.endsWith("-*") && rule.startsWith(entry.slice(0, -1))) return true;
  }
  return false;
}

/**
 * The directives of one view, indexed for lookup. A finding is suppressed when a directive on its
 * line or the line above names its rule, its legacy slug, its family, or nothing at all.
 */
export class IgnoreIndex {
  readonly directives: readonly IgnoreDirective[];

  private readonly byFile = new Map<string, Map<number, IgnoreDirective[]>>();

  constructor(directives: readonly IgnoreDirective[] = []) {
    this.directives = directives;
    for (const directive of directives) {
      let lines = this.byFile.get(directive.file);
      if (!lines) {
        lines = new Map();
        this.byFile.set(directive.file, lines);
      }
      const existing = lines.get(directive.line);
      if (existing) existing.push(directive);
      else lines.set(directive.line, [directive]);
    }
  }

  covers(finding: Pick<Finding, "file" | "line" | "ruleId" | "legacyId">): boolean {
    const lines = this.byFile.get(finding.file);
    if (!lines) return false;
    for (const line of [finding.line, finding.line - 1]) {
      for (const directive of lines.get(line) ?? []) {
        if (matches(finding.ruleId, directive.rules)) return true;
        if (finding.legacyId && matches(finding.legacyId, directive.rules)) return true;
      }
    }
    return false;
  }

  /** Directives with a problem, in file order: the input for `AGT-024`. */
  get problems(): IgnoreDirective[] {
    return this.directives.filter((directive) => directiveProblem(directive) !== undefined);
  }
}

/**
 * The lines worth reading, with their numbers.
 *
 * A diff is asked first: its hunks already carry the unchanged line above each added one, and a
 * comment on that line is the whole point. Reading the file is the fallback — it is one API call
 * per changed file, which is not a price a review of a hundred-file pull request should pay when
 * the patch is already in hand.
 */
async function numberedLines(view: RepoView, path: string): Promise<Array<[number, string]>> {
  try {
    const patch = await view.patch(path);
    if (patch) {
      const visible = collectVisibleLines(patch);
      if (visible.length > 0) return visible.map((line) => [line.line, line.text]);
    }
  } catch {
    // A view without patches is fine; fall through.
  }

  try {
    const content = await view.read(path);
    if (content !== null) {
      return content.split("\n").map((text, index) => [index + 1, text]);
    }
  } catch {
    // Not readable either: the added lines are the last resort.
  }

  try {
    return (await view.added(path)).map((addition) => [addition.line, addition.text]);
  } catch {
    return [];
  }
}

/**
 * Every directive in the view.
 *
 * Files are read in full when the view can read them, because the line above a finding is often
 * unchanged context that no diff carries. A view that cannot read (a diff without file access)
 * falls back to the added lines, which still covers same-line directives.
 */
export async function collectIgnores(view: RepoView): Promise<IgnoreIndex> {
  const directives: IgnoreDirective[] = [];

  for (const info of await view.files()) {
    for (const [line, text] of await numberedLines(view, info.path)) {
      const parsed = parseIgnoreLine(text);
      if (!parsed) continue;
      directives.push({
        file: info.path,
        line,
        rules: parsed.rules,
        raw: text.trim(),
        ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
      });
    }
  }

  return new IgnoreIndex(directives);
}
