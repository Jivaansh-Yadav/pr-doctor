/** Scoring and the pass/fail conclusion shown on the pull request. */

import type { FailOn, Finding } from "./types.js";
import { SEVERITY_RANK } from "./types.js";

const WEIGHTS: Record<Finding["severity"], number> = {
  critical: 25,
  high: 10,
  medium: 3,
  low: 1,
  info: 0,
};

/** 100 minus the weighted number of findings, floored at zero. `info` is free on purpose. */
export function score(findings: readonly Finding[]): number {
  const penalty = findings.reduce((total, finding) => total + WEIGHTS[finding.severity], 0);
  return Math.max(0, 100 - penalty);
}

export type Conclusion = "success" | "failure" | "neutral";

/** The rank a severity must reach to block, per `failOn`. */
const THRESHOLD: Record<Exclude<FailOn, "never">, number> = {
  critical: SEVERITY_RANK.critical,
  high: SEVERITY_RANK.high,
  medium: SEVERITY_RANK.medium,
};

/** The check conclusion for a `failOn` threshold. `info` never blocks. */
export function conclusion(findings: readonly Finding[], failOn: FailOn): Conclusion {
  if (failOn === "never") return "success";

  const limit = THRESHOLD[failOn];
  const blocking = findings.some(
    (finding) => finding.severity !== "info" && SEVERITY_RANK[finding.severity] <= limit,
  );

  if (blocking) return "failure";
  return findings.length > 0 ? "neutral" : "success";
}

/** Human wording for the summary header. */
export function conclusionLabel(value: Conclusion): string {
  if (value === "failure") return "blocked";
  if (value === "neutral") return "needs attention";
  return "passed";
}
