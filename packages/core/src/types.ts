/**
 * Shared contracts for the PR Doctor engine. Everything else imports from here so the Worker,
 * the Action and the benchmark all speak the same language.
 */

export type Severity = "critical" | "high" | "medium" | "low";

/** Ordered most-severe-first, which is also the order used for rendering and comment caps. */
export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low"] as const;

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/** A line added by the pull request. `line` is 1-based in the NEW version of the file. */
export interface AddedLine {
  line: number;
  text: string;
}

export interface DiffFile {
  path: string;
  status: "added" | "modified" | "removed" | "renamed";
  /** Only added lines: the analyzer contract never sees unchanged or removed code. */
  additions: AddedLine[];
  /** Raw unified diff for this file; may be missing for huge files and binaries. */
  patch?: string;
}

export interface FindingFix {
  /** Replaces exactly the single line at `line`. Multi-line fixes are out of scope. */
  replacement: string;
}

export interface Finding {
  /** Stable across runs: first 16 hex chars of sha256(rule|file|normalizedLineText). */
  id: string;
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  title: string;
  explanation: string;
  fix?: FindingFix;
  source: "secrets" | "supabase" | "deps" | "ai";
}

export interface Config {
  version: 1;
  failOn: "critical" | "high" | "never";
  ignorePaths: string[];
  /** Rule ids or globs to drop before scoring; `secrets/high-entropy`, `ai/*`, `deps/*`. */
  ignoreRules: string[];
  rules: {
    secrets: { enabled: boolean };
    supabaseRls: { enabled: boolean; publicTables: string[] };
    dependencies: { enabled: boolean; minSeverity: Severity };
    aiReview: { enabled: boolean; maxFiles: number };
  };
}

export interface AnalyzerContext {
  files: DiffFile[];
  config: Config;
  /** Injected so tests can run deterministically; undefined means "unavailable". */
  osv?: OsvClient;
  llm?: LlmClient;
  /** Finding ids suppressed by `/prdoctor ignore`. */
  ignores?: Set<string>;
}

export interface AnalyzerResult {
  findings: Finding[];
  /** Degradation notes surfaced in the check summary ("Dependency check unavailable: ..."). */
  notes: string[];
}

/** Analyzers may return just findings or findings plus notes. */
export type AnalyzerOutput = Finding[] | AnalyzerResult;

export interface Analyzer {
  name: Finding["source"];
  run(ctx: AnalyzerContext): Promise<AnalyzerOutput>;
}

export interface OsvQuery {
  name: string;
  version: string;
  ecosystem: "npm";
}

export interface OsvVuln {
  id: string;
  summary?: string;
  severity: Severity;
  fixedIn?: string;
}

export interface OsvClient {
  query(pkg: OsvQuery): Promise<OsvVuln[]>;
}

export interface LlmClient {
  complete(args: { system: string; user: string; timeoutMs?: number }): Promise<string>;
}

export interface ReviewStats {
  filesReviewed: number;
  filesTotal: number;
  notes: string[];
}
