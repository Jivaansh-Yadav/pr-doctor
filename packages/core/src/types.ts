/**
 * Shared contracts for repo-doctor. Everything else imports from here so the Worker, the Action,
 * the CLI and the benchmark all speak the same language.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";

/** Ordered most-severe-first, which is also the order used for rendering and comment caps. */
export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low", "info"] as const;

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export type Confidence = "high" | "medium" | "low";

/** Which event produced a run. `local` is the CLI and the pre-commit hook. */
export type Pass = "commit" | "pr" | "scheduled" | "manual" | "local";

export type Preset = "vibecoder" | "strict" | "minimal";

/** What a pass is allowed to fail on. `never` reports without blocking. */
export type FailOn = "critical" | "high" | "medium" | "never";

/**
 * Rule families. The list is a contract: rules, config `categories`, presets, the dashboard and
 * `RULES.md` all index it, so adding one is a small, deliberate change.
 */
export const CATEGORIES = [
  "secrets",
  "agent-safety",
  "test-integrity",
  "verify",
  "web",
  "nextjs",
  "workers",
  "supabase",
  "android",
  "python",
  "dependencies",
  "cicd",
  "containers",
  "bugs",
  "llm",
  "env",
  "hygiene",
] as const;

export type Category = (typeof CATEGORIES)[number];

/** A per-rule override from `.repo-doctor.yml`. */
export interface RuleOverride {
  severity?: Severity;
  options?: Record<string, unknown>;
}

export interface PassSettings {
  categories: Category[] | "all";
  failOn: FailOn;
  minConfidence: Confidence;
}

export interface ScheduledSettings extends PassSettings {
  cron: string;
  history: boolean;
  openIssue: boolean;
}

export interface VerifySettings {
  commands: Record<string, string>;
  timeoutSec: number;
}

export interface AgentSettings {
  detect: { branchPrefixes: string[]; trailers: string[]; bots: string[] };
  /** `strict` bumps agent-sensitive rules by one level when the change was authored by an agent. */
  profile: "default" | "strict";
}

export interface Config {
  version: 2;
  preset: Preset;
  passes: { commit: PassSettings; pr: PassSettings; scheduled: ScheduledSettings };
  /** Rule id (`SEC-001`) or glob (`SEC-*`) mapped to `off` or an override. */
  rules: Record<string, RuleOverride | "off">;
  verify: VerifySettings;
  agents: AgentSettings;
  ignore: { paths: string[]; rules: string[] };
  baseline: string;
}

/** A line added by the change. `line` is 1-based in the NEW version of the file. */
export interface AddedLine {
  line: number;
  text: string;
}

export interface DiffFile {
  path: string;
  status: "added" | "modified" | "removed" | "renamed";
  /** Only added lines: a diff pass never sees unchanged code. Rules that need the removed side
   *  (TST-001, TST-003) read `patch` instead. */
  additions: AddedLine[];
  /** Raw unified diff for this file; may be missing for huge files and binaries. */
  patch?: string;
}

export interface FindingFix {
  /** Replaces exactly the single line at `line`. Multi-line fixes are out of scope. */
  replacement: string;
}

export interface Finding {
  /** Stable across runs and formatter passes: first 16 hex chars of sha256(rule|file|lineText). */
  id: string;
  /** Slug of the rule that produced the finding (`secrets/aws-access-key`). Kept for one release. */
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  title: string;
  explanation: string;
  /** Concrete next step an agent can follow without guessing, when the rule can offer one. */
  fixHint?: string;
  fix?: FindingFix;
  source: "secrets" | "supabase" | "deps" | "ai";
}

export interface AnalyzerContext {
  files: DiffFile[];
  config: Config;
  /** Injected so tests can run deterministically; undefined means "unavailable". */
  osv?: OsvClient;
  llm?: LlmClient;
  /** Finding ids suppressed by `/repo-doctor ignore`. */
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
