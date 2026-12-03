/**
 * Shared contracts for repo-doctor. Everything else imports from here so the Worker, the Action,
 * the CLI and the benchmark all speak the same language.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";

/** Ordered most-severe-first, which is also the order used for rendering and comment caps. */
export const SEVERITIES: readonly Severity[] = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
] as const;

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export type Confidence = "high" | "medium" | "low";

/** Which event produced a run. `local` is the CLI and the pre-commit hook. */
export const PASSES = ["commit", "pr", "scheduled", "manual", "local"] as const;

export type Pass = (typeof PASSES)[number];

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

/** The commit pass has reporting options the pull request pass does not: it has no thread to reply in. */
export interface CommitSettings extends PassSettings {
  /** Also publish a check run on every analyzed commit, not only on the head of the push. */
  perCommitChecks: boolean;
  /** Comment on the commit that introduced a critical finding on the default branch. */
  criticalCommitComment: boolean;
  /** Open or update one issue for critical findings on the default branch. */
  criticalIssue: boolean;
}

export interface ScheduledSettings extends PassSettings {
  cron: string;
  history: boolean;
  /** Keep one "Repo Health Report" issue up to date. */
  openIssue: boolean;
  /** Publish `repo-doctor-badge.json` on the `repo-doctor-data` branch for shields.io. */
  badge: boolean;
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
  passes: { commit: CommitSettings; pr: PassSettings; scheduled: ScheduledSettings };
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

/** Where a rule is allowed to look. Declared so the engine can skip work a pass cannot do. */
export type Scope = "added-lines" | "changed-files" | "repo" | "history";

/** How expensive a rule is. The commit pass runs `fast` only; the scheduled pass runs everything. */
export type Cost = "fast" | "medium" | "slow";

/** An external dependency a rule needs before it can run honestly. */
export type Need = "osv" | "registry" | "llm" | "exec" | "github-api";

/** A replacement for exactly one line. Multi-line rewrites are deliberately out of scope. */
export interface FixEdit {
  file: string;
  line: number;
  replacement: string;
}

export interface Fix {
  /** `safe` may be applied without review; `review` needs a human or an agent to look at it. */
  safety: "safe" | "review";
  edits: FixEdit[];
}

export interface FileInfo {
  path: string;
  status: DiffFile["status"];
  /** Lines added and removed, when the host knows. */
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

export interface CommitInfo {
  sha: string;
  message: string;
  authorName: string;
  authorEmail: string;
  /** `Co-authored-by:` values and known agent signatures, already parsed by agent detection. */
  trailers: string[];
  branch?: string;
  files: string[];
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * The one interface rules read the repository through. `DiffView` (packages/github) answers for a
 * pull request or a push, `FsView` (packages/node, M20) for a checkout. A rule never knows which.
 */
export interface RepoView {
  kind: "diff" | "fs";
  /** Changed files (diff) or all tracked files (fs). */
  files(): Promise<FileInfo[]>;
  /** Whole file content, or `null` when the view cannot read it. Never throws for a missing file. */
  read(path: string): Promise<string | null>;
  /** Added lines of the change; empty for files the change did not touch. */
  added(path: string): Promise<AddedLine[]>;
  isChanged(path: string): boolean;
  /** Raw unified diff for one file, when the host provided one. */
  patch(path: string): Promise<string | null>;
  /** Present in the commit and pull request passes. */
  commit?: CommitInfo;
  listCommits?(): Promise<CommitInfo[]>;
  /** Runs a command in a checkout. Filesystem views only — never available to a hosted pass. */
  exec?(cmd: string, opts: { timeoutSec: number }): Promise<ExecResult>;
}

export interface Finding {
  /** Fingerprint: first 16 hex of sha256(ruleId|file|normalizedLine). Stable across line moves. */
  id: string;
  ruleId: string;
  /** The pre-rename slug (`secrets/aws-access-key`). Kept in output for one release. */
  legacyId?: string;
  category: Category;
  severity: Severity;
  confidence: Confidence;
  file: string;
  line: number;
  endLine?: number;
  title: string;
  /** Why this matters, in one or two sentences, for a human and for an agent. */
  why: string;
  /** The concrete next step. An agent should be able to act on this without guessing. */
  fixHint: string;
  fix?: Fix;
  pass: Pass;
  introducedIn?: string;
  baselined?: boolean;
}

/**
 * What a rule returns: the framework owns `id`, `pass` and the configured severity. `lineText` is
 * only the fingerprint input — a rule that reports on the text it matched says so explicitly,
 * otherwise the framework reads the added line back from the view.
 */
export type DraftFinding = Omit<Finding, "id" | "pass"> & {
  lineText?: string;
  /** Distinguishes two findings a rule reports on the same line (two tables in one statement). */
  fingerprintExtra?: string;
};

export interface RegistryPackage {
  exists: boolean;
  createdAt?: string;
  latest?: string;
  latestPublishedAt?: string;
  deprecated?: string;
  license?: string;
  hasInstallScripts?: boolean;
  weeklyDownloads?: number;
}

export interface RegistryClient {
  getPackage(name: string): Promise<RegistryPackage | null>;
}

export interface GithubClient {
  repository(): Promise<{ fullName: string; defaultBranch: string; private: boolean } | null>;
}

/**
 * A shell, for the rules that have to run something. Present only when the host has a checkout and
 * the caller asked for verification: a hosted pass has no shell, and pretending it does would let a
 * rule report a pass it never checked.
 */
export interface ExecClient {
  run(cmd: string, options: { timeoutSec: number }): Promise<ExecResult>;
}

export interface RuleClients {
  osv?: OsvClient;
  registry?: RegistryClient;
  llm?: LlmClient;
  github?: GithubClient;
  exec?: ExecClient;
}

/** Everything a rule is given. Rules are pure: no globals, no clock, no network outside `clients`. */
export interface RuleContext {
  pass: Pass;
  view: RepoView;
  config: Config;
  /** Injected so a fixture can freeze time and a test can be deterministic. */
  now(): Date;
  clients: RuleClients;
  /** Set by agent detection (M19); `agents.profile: strict` widens rules when true. */
  agentAuthored: boolean;
  /** Per-rule options from `.repo-doctor.yml`, already merged over the rule's defaults. */
  options(): Readonly<Record<string, unknown>>;
  /** Record a degradation the summary should mention ("OSV answered 3 of 40 packages"). */
  note(message: string): void;
}

export interface RuleDocs {
  /** What the rule catches, in one sentence, shown in `docs/Rules.md`. */
  catches: string;
  /** What to do about it, in one sentence. */
  fix: string;
}

export interface Rule {
  /** Permanent id (`SEC-001`). Never reused, never renumbered: config and baselines depend on it. */
  id: string;
  /** Pre-rename slug, kept as an alias for one release so old configs keep working. */
  slug: string;
  title: string;
  category: Category;
  severity: Severity;
  confidence: Confidence;
  /** Passes this rule runs in. The registry refuses an empty list. */
  passes: Pass[];
  scope: Scope;
  cost: Cost;
  needs: Need[];
  tier: 1 | 2 | 3;
  /** `agents.profile: strict` raises these by one level when the change was agent-authored. */
  agentSensitive?: boolean;
  docs: RuleDocs;
  detect(ctx: RuleContext): Promise<DraftFinding[]> | DraftFinding[];
}

/** Defaults merged with the file: what every consumer should read. */
export type ResolvedConfig = Config;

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
