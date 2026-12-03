/**
 * Was this change written by an agent?
 *
 * The answer changes what a pass forgives and what it reports: the `strict` agent profile bumps
 * agent-sensitive rules and keeps low-confidence findings visible (`keepsLowConfidence`). It must
 * therefore be a decision about facts the host actually has — branch name, author, committer,
 * message — and never a guess about writing style. Detection is pure: the caller passes the signals
 * it read and the configured patterns.
 *
 * Three independent signals, any of which is enough:
 *
 * 1. the branch starts with a configured prefix (`claude/`, `copilot/`, `agent/`, …),
 * 2. the author or committer is a bot (a `[bot]` suffix, or a configured name),
 * 3. a trailer or message line mentions one of the configured markers (`Co-authored-by: Claude`).
 *
 * A reason is recorded for every match, because "agent-authored" in a report is a claim the reader
 * is entitled to check.
 */

import type { AgentSettings } from "./types.js";

export interface AgentSignals {
  /** Branch name without `refs/heads/`. */
  branch?: string | null;
  author?: string | null;
  committer?: string | null;
  /** The full commit message, trailers included. */
  message?: string | null;
}

export interface AgentDetection {
  agentAuthored: boolean;
  /** One sentence per signal that matched, in the order they were checked. */
  reasons: string[];
}

const NO_DETECTION: AgentDetection = { agentAuthored: false, reasons: [] };

/**
 * The trailer block of a commit message: the last paragraph, when every line in it is `Key: value`.
 *
 * A commit with no body has no trailers — its subject line often looks like one (`fix: typo`), and
 * treating it as a trailer would make almost every commit look agent-authored. Requiring a separate
 * final paragraph is the rule git itself uses.
 */
export function commitTrailers(message: string | null | undefined): string[] {
  if (typeof message !== "string") return [];
  const paragraphs = message.split(/\n\s*\n/).filter((paragraph) => paragraph.trim() !== "");
  if (paragraphs.length < 2) return [];

  const block = (paragraphs[paragraphs.length - 1] ?? "").split("\n").filter((line) => line.trim() !== "");
  if (block.length === 0) return [];

  const trailers: string[] = [];
  for (const raw of block) {
    const line = raw.trim();
    const match = /^([A-Za-z][A-Za-z0-9-]*)\s*:\s+(\S.*)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) return [];
    trailers.push(`${match[1]}: ${match[2]}`);
  }
  return trailers;
}

function isBotLogin(login: string | null | undefined, bots: readonly string[]): boolean {
  if (typeof login !== "string" || login.length === 0) return false;
  const lower = login.toLowerCase();
  if (lower.endsWith("[bot]")) return true;
  const bare = lower.replace(/\[bot\]$/, "");
  return bots.some((bot) => {
    const candidate = bot.toLowerCase().replace(/\[bot\]$/, "");
    return candidate.length > 0 && (bare === candidate || lower === bot.toLowerCase());
  });
}

/**
 * `detect` may be `undefined` (a caller with a hand-written config). Then only the two facts that
 * need no configuration are used: a `[bot]` login and no branch or trailer markers.
 */
export function detectAgent(
  signals: AgentSignals,
  detect: AgentSettings["detect"] | undefined,
): AgentDetection {
  const reasons: string[] = [];
  const branchPrefixes = detect?.branchPrefixes ?? [];
  const trailers = detect?.trailers ?? [];
  const bots = detect?.bots ?? [];

  const branch = typeof signals.branch === "string" ? signals.branch : "";
  if (branch.length > 0) {
    const lower = branch.toLowerCase();
    for (const prefix of branchPrefixes) {
      const needle = prefix.toLowerCase();
      if (needle.length > 0 && lower.startsWith(needle)) {
        reasons.push(`branch \`${branch}\` starts with \`${prefix}\``);
        break;
      }
    }
  }

  if (isBotLogin(signals.author, bots)) {
    reasons.push(`author \`${signals.author ?? ""}\` is a bot`);
  }
  if (isBotLogin(signals.committer, bots)) {
    reasons.push(`committer \`${signals.committer ?? ""}\` is a bot`);
  }

  const message = typeof signals.message === "string" ? signals.message : "";
  if (message.length > 0 && trailers.length > 0) {
    const lower = message.toLowerCase();
    for (const marker of trailers) {
      const needle = marker.toLowerCase();
      if (needle.length > 0 && lower.includes(needle)) {
        reasons.push(`message contains \`${marker}\``);
        break;
      }
    }
  }

  return reasons.length > 0 ? { agentAuthored: true, reasons } : NO_DETECTION;
}

/** One short line for a report: "agent-authored commit (author `claude[bot]` is a bot)". */
export function agentSummary(detection: AgentDetection): string | null {
  if (!detection.agentAuthored) return null;
  const [first] = detection.reasons;
  return first === undefined ? "agent-authored commit" : `agent-authored commit (${first})`;
}
