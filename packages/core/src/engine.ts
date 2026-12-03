/**
 * `runPass` — one call, one pass.
 *
 * `runRules` answers "what do the rules see?". A pass is that answer plus the four decisions that
 * belong to the product rather than to any rule: which findings are already known (baseline), which
 * ones a human has excused (inline ignores), what the run scores, and whether it blocks. Keeping
 * those in one place is what makes a commit pass, a pull request pass and a scheduled scan
 * comparable: they differ in their configuration, never in how the result is assembled.
 *
 * The scheduler and the hosts call this. Nothing else should need to know the order of the steps.
 */

import type { Confidence, Config, Finding, Pass, RepoView, ReviewStats, Rule, RuleClients } from "./types.js";
import { type Baseline, applyBaseline } from "./baseline.js";
import { passSettings } from "./config.js";
import { type IgnoreDirective, type IgnoreIndex, collectIgnores } from "./ignores.js";
import { runRules } from "./run.js";
import { type Conclusion, conclusion as conclusionFor, score as scoreOf } from "./score.js";

const CONFIDENCE_RANK: Readonly<Record<Confidence, number>> = { high: 0, medium: 1, low: 2 };

export interface PassOptions {
  pass: Pass;
  view: RepoView;
  config: Config;
  rules: readonly Rule[];
  clients?: RuleClients;
  agentAuthored?: boolean;
  now?: () => Date;
  /** Known findings, read from `.repo-doctor/baseline.json`. `null` means "there is no baseline". */
  baseline?: Baseline | null;
  /** Skip collection when the caller already parsed the directives (the CLI caches them). */
  ignores?: IgnoreIndex;
  /** Finding ids excused out of band, e.g. `/repodoctor ignore <id>` on a pull request. */
  suppressed?: ReadonlySet<string>;
  ruleTimeoutMs?: number;
  /** Runs exactly these rules, ignoring selection (`explain`, fixtures). */
  only?: readonly string[];
  /** Keep findings under the pass's confidence floor in the report (agent profile does this). */
  keepLowConfidence?: boolean;
}

export interface PassResult {
  pass: Pass;
  /** Fresh findings first, then the baselined ones; the order the renderer uses. */
  findings: Finding[];
  /** Findings the baseline has not seen. These decide the conclusion. */
  fresh: Finding[];
  /** Known findings, marked `baselined: true`. Reported as a count, never as a blocker. */
  baselined: Finding[];
  /** Findings kept for the report that may not decide the conclusion (below the confidence floor). */
  reportOnly: Finding[];
  score: number;
  conclusion: Conclusion;
  notes: string[];
  ran: string[];
  stats: ReviewStats;
  ignores: readonly IgnoreDirective[];
}

/** A pass reports low-confidence findings only for an agent-authored change under `strict`. */
export function keepsLowConfidence(config: Config, pass: Pass, agentAuthored: boolean): boolean {
  return agentAuthored && config.agents.profile === "strict" && passSettings(config, pass).minConfidence !== "low";
}

export async function runPass(options: PassOptions): Promise<PassResult> {
  const { pass, view, config } = options;
  const agentAuthored = options.agentAuthored ?? false;
  const notes: string[] = [];

  const ignores = options.ignores ?? (await collectIgnores(view));
  const keepLow = options.keepLowConfidence ?? keepsLowConfidence(config, pass, agentAuthored);

  const run = await runRules({
    pass,
    view,
    config,
    rules: options.rules,
    ignores,
    ...(options.clients !== undefined ? { clients: options.clients } : {}),
    ...(options.suppressed !== undefined ? { suppressed: options.suppressed } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.ruleTimeoutMs !== undefined ? { ruleTimeoutMs: options.ruleTimeoutMs } : {}),
    ...(options.only !== undefined ? { only: options.only } : {}),
    agentAuthored,
    keepLowConfidence: keepLow,
  });

  notes.push(...run.notes);

  const { fresh, baselined } = applyBaseline(run.findings, options.baseline ?? null);
  if (baselined.length > 0) {
    notes.push(
      `${baselined.length} known finding${baselined.length === 1 ? "" : "s"} suppressed by \`${config.baseline}\`.`,
    );
  }

  // A finding kept only because the agent profile widens the report must not decide the gate: the
  // confidence floor is the promise that "this might be nothing" never blocks a merge.
  const floor = CONFIDENCE_RANK[passSettings(config, pass).minConfidence];
  const conclusionFindings: Finding[] = [];
  const reportOnly: Finding[] = [];
  for (const finding of fresh) {
    if (CONFIDENCE_RANK[finding.confidence] > floor) reportOnly.push(finding);
    else conclusionFindings.push(finding);
  }

  if (reportOnly.length > 0) {
    notes.push(
      `${reportOnly.length} low-confidence finding${reportOnly.length === 1 ? "" : "s"} reported but excluded from the conclusion.`,
    );
  }

  const files = await view.files();
  const stats: ReviewStats = { filesReviewed: files.length, filesTotal: files.length, notes };

  return {
    pass,
    findings: [...fresh, ...baselined],
    fresh,
    baselined,
    reportOnly,
    score: scoreOf(conclusionFindings),
    conclusion: conclusionFor(conclusionFindings, passSettings(config, pass).failOn),
    notes,
    ran: run.ran,
    stats,
    ignores: ignores.directives,
  };
}
