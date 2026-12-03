/**
 * Running rules. One call selects the rules a pass is allowed to run, runs them in parallel with a
 * timeout each, and never lets a single rule take the pass down: a rule that throws becomes a note.
 *
 * The framework owns everything a rule must not decide for itself: the fingerprint, the pass label,
 * the configured severity, agent-profile bumps, configuration filters and the sort order. That is
 * what keeps two runs on the same code comparable.
 */

import type {
  Confidence,
  Config,
  DraftFinding,
  Finding,
  Pass,
  RepoView,
  Rule,
  RuleClients,
  RuleContext,
  Need,
  Severity,
  ReviewStats,
} from "./types.js";
import { SEVERITY_RANK } from "./types.js";
import { passSettings } from "./config.js";
import type { IgnoreIndex } from "./ignores.js";
import { isIgnored } from "./globs.js";
import { findingId } from "./id.js";

/** A rule that has not answered by then is abandoned and reported as a note. */
export const DEFAULT_RULE_TIMEOUT_MS = 45_000;

const CONFIDENCE_RANK: Readonly<Record<Confidence, number>> = { high: 0, medium: 1, low: 2 };

const NEED_LABELS: Readonly<Record<Need, string>> = {
  osv: "OSV",
  registry: "npm registry",
  llm: "LLM",
  exec: "shell",
  "github-api": "GitHub API",
};

const SEVERITY_UP: Readonly<Record<Severity, Severity>> = {
  info: "low",
  low: "medium",
  medium: "high",
  high: "critical",
  critical: "critical",
};

export interface SelectOptions {
  pass: Pass;
  config: Config;
  /** Keep findings below `passes.<pass>.minConfidence` in the output (agent profile). */
  keepLowConfidence?: boolean;
}

function reasonToText(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === "string") return reason;
  return "unknown error";
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** Category filter for a pass, with `all` meaning "every category". */
function categoryAllowed(config: Config, pass: Pass, rule: Rule): boolean {
  const categories = passSettings(config, pass).categories;
  if (categories === "all") return true;
  return categories.includes(rule.category);
}

/**
 * The rules a pass may run: declared for the pass, in a category the pass covers, not switched off
 * by `rules` in the config. Cost is a pass concern too — the commit pass takes `fast` only.
 */
export function selectRules(rules: readonly Rule[], options: SelectOptions): Rule[] {
  const { pass, config } = options;
  // A local run can afford a slow rule when the caller opted in (verification), and a commit hook
  // cannot: the shell is the gate there, not the cost, so `check` stays fast by default.
  const maxCost = pass === "commit" ? "fast" : "slow";
  const costRank = { fast: 0, medium: 1, slow: 2 } as const;

  return rules.filter((rule) => {
    if (!rule.passes.includes(pass)) return false;
    if (costRank[rule.cost] > costRank[maxCost]) return false;
    if (!categoryAllowed(config, pass, rule)) return false;
    if (overrideFor(config, rule) === "off") return false;
    return true;
  });
}

/**
 * Rules switched off by `ignore.rules`. A rule the creator does not want is never started: a
 * disabled dependency scan must not spend the minutes an enabled one takes.
 */
export function rulesIgnoredByConfig(rules: readonly Rule[], config: Config): Rule[] {
  if (config.ignore.rules.length === 0) return [];
  return rules.filter(
    (rule) => isIgnored(rule.id, config.ignore.rules) || isIgnored(rule.slug, config.ignore.rules),
  );
}

/** The override that applies to a rule: its id, its legacy slug, then a family glob. */
export function overrideFor(config: Config, rule: Rule) {
  for (const key of [rule.id, rule.slug]) {
    const exact = config.rules[key];
    if (exact !== undefined) return exact;
  }
  const family = `${rule.id.split("-")[0]}-*`;
  return config.rules[family];
}

/**
 * The severity a finding is reported at. A configured severity wins over everything; otherwise the
 * rule's own choice for this finding stands (a rule may report a model-chosen severity per
 * finding). `agents.profile: strict` raises agent-sensitive rules by one level.
 */
export function severityFor(
  config: Config,
  rule: Rule,
  agentAuthored: boolean,
  findingSeverity: Severity = rule.severity,
): Severity {
  const override = overrideFor(config, rule);
  const configured = override !== undefined && override !== "off" ? override.severity : undefined;
  const base = configured ?? findingSeverity;
  if (!agentAuthored || !rule.agentSensitive || config.agents.profile !== "strict") return base;
  return SEVERITY_UP[base];
}

async function addedText(view: RepoView, path: string, line: number): Promise<string | undefined> {
  try {
    const additions = await view.added(path);
    return additions.find((addition) => addition.line === line)?.text;
  } catch {
    return undefined;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

export interface RunOptions {
  pass: Pass;
  view: RepoView;
  config: Config;
  rules: readonly Rule[];
  clients?: RuleClients;
  agentAuthored?: boolean;
  now?: () => Date;
  /** Inline `repo-doctor-ignore` directives (see `collectIgnores`). */
  ignores?: IgnoreIndex;
  /** Finding ids suppressed out of band, e.g. `/repodoctor ignore <id>` in a pull request comment. */
  suppressed?: ReadonlySet<string>;
  ruleTimeoutMs?: number;
  /** Keep findings below the pass's confidence floor in the report (agent profile). */
  keepLowConfidence?: boolean;
  /** Skips selection and runs exactly these rules (fixtures, `explain`). */
  only?: readonly string[];
}

export interface RunResult {
  findings: Finding[];
  notes: string[];
  stats: ReviewStats;
  /** Rules that ran, for the check summary and the benchmark. */
  ran: string[];
}

export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.ruleId.localeCompare(b.ruleId),
  );
}

export function countBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/**
 * Run a pass. Every rule sees the same view and the same config, and each one is isolated: a rule
 * that throws, hangs or returns garbage costs its findings, not the run.
 */
export async function runRules(options: RunOptions): Promise<RunResult> {
  const { pass, view, config } = options;
  const notes: string[] = [];
  const timeoutMs = options.ruleTimeoutMs ?? DEFAULT_RULE_TIMEOUT_MS;
  const agentAuthored = options.agentAuthored ?? false;
  const now = options.now ?? (() => new Date());
  const clients: RuleClients = { ...(options.clients ?? {}) };
  // A rule asks for the shell through `needs`, so a view that can run one becomes a client. The view
  // is per pass, which is what keeps "may I run code here" a per-pass decision.
  if (clients.exec === undefined && view.exec !== undefined) {
    clients.exec = { run: (cmd, opts) => view.exec!(cmd, opts) };
  }

  const selected = selectRules(options.rules, { pass, config }).filter((rule) =>
    options.only ? options.only.includes(rule.id) || options.only.includes(rule.slug) : true,
  );
  const disabled = rulesIgnoredByConfig(selected, config);
  const active =
    disabled.length === 0 ? selected : selected.filter((rule) => !disabled.includes(rule));
  if (disabled.length > 0) {
    notes.push(
      `${disabled.length} rule${disabled.length === 1 ? "" : "s"} disabled by \`ignore.rules\` in \`.repo-doctor.yml\`: ${disabled.map((rule) => rule.id).join(", ")}.`,
    );
  }

  const settings = passSettings(config, pass);
  const minRank = CONFIDENCE_RANK[settings.minConfidence];
  const keepLow = options.keepLowConfidence === true;

  const seen = new Set<string>();
  const findings: Finding[] = [];
  const ran: string[] = [];
  let suppressedByInline = 0;
  let belowConfidence = 0;

  const tasks = active.map(async (rule) => {
    for (const need of rule.needs) {
      if ((clients as Readonly<Record<string, unknown>>)[need] === undefined) {
        notes.push(`${rule.id} skipped: no ${NEED_LABELS[need]} client is configured.`);
        return [];
      }
    }

    const ctx: RuleContext = {
      pass,
      view,
      config,
      now,
      clients,
      agentAuthored,
      options: () => {
        const override = overrideFor(config, rule);
        return override !== undefined && override !== "off" && override.options
          ? { ...override.options }
          : {};
      },
      note: (message: string) => notes.push(`${rule.id}: ${message}`),
    };

    const produced = await withTimeout(Promise.resolve(rule.detect(ctx)), timeoutMs, rule.id);
    ran.push(rule.id);
    return produced;
  });

  const settled = await Promise.allSettled(tasks);

  for (const [index, result] of settled.entries()) {
    const rule = active[index];
    if (!rule) continue;
    if (result.status === "rejected") {
      notes.push(`${rule.id} did not run: ${reasonToText(result.reason)}`);
      continue;
    }

    for (const draft of result.value as DraftFinding[]) {
      if (isIgnored(draft.file, config.ignore.paths)) continue;
      if (CONFIDENCE_RANK[draft.confidence] > minRank && !keepLow) {
        belowConfidence += 1;
        continue;
      }

      const text = draft.lineText ?? (await addedText(view, draft.file, draft.line)) ?? draft.title;
      // Two findings that differ in what they say are two findings, even on one line: two tables
      // created on the same line need two `enable row level security` statements. The extra part is
      // the rule's own stable discriminator, never the line number.
      const id = await findingId(
        rule.id,
        draft.file,
        draft.fingerprintExtra ? `${text}|${draft.fingerprintExtra}` : text,
      );
      if (options.suppressed?.has(id)) {
        suppressedByInline += 1;
        continue;
      }
      const legacyId = rule.slug === rule.id ? undefined : rule.slug;
      if (
        options.ignores?.covers({
          file: draft.file,
          line: draft.line,
          ruleId: rule.id,
          ...(legacyId !== undefined ? { legacyId } : {}),
        })
      ) {
        suppressedByInline += 1;
        continue;
      }
      // Two findings that differ in what they say are two findings, even on one line: two tables
      // created on the same line need two `enable row level security` statements.
      if (seen.has(id)) continue;
      seen.add(id);

      const finding: Finding = {
        id,
        ruleId: rule.id,
        category: rule.category,
        severity: severityFor(config, rule, agentAuthored, draft.severity),
        confidence: draft.confidence,
        file: draft.file,
        line: draft.line,
        title: draft.title,
        why: draft.why,
        fixHint: draft.fixHint,
        pass,
      };
      if (legacyId) finding.legacyId = legacyId;
      if (draft.endLine !== undefined) finding.endLine = draft.endLine;
      if (draft.fix) finding.fix = draft.fix;
      if (draft.introducedIn) finding.introducedIn = draft.introducedIn;
      findings.push(finding);
    }
  }

  if (suppressedByInline > 0) {
    notes.push(
      `${suppressedByInline} finding${suppressedByInline === 1 ? "" : "s"} suppressed by \`repo-doctor-ignore\` or \`/repodoctor ignore\`.`,
    );
  }
  if (belowConfidence > 0 && !keepLow) {
    notes.push(
      `${belowConfidence} finding${belowConfidence === 1 ? "" : "s"} below the \`${settings.minConfidence}\` confidence floor for the ${pass} pass.`,
    );
  }

  return {
    findings: sortFindings(findings),
    notes: unique(notes),
    stats: { filesReviewed: 0, filesTotal: 0, notes },
    ran: unique(ran),
  };
}

/** Free function so tests and the CLI can answer "is this rule on?" without a full run. */
export function isRuleEnabled(config: Config, rule: Rule, pass: Pass): boolean {
  if (!rule.passes.includes(pass)) return false;
  return overrideFor(config, rule) !== "off";
}
