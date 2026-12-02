/** Scoring and the pass/fail conclusion shown on the pull request. */

import type { Config, Finding } from "./types.js";

const WEIGHTS = { critical: 25, high: 10, medium: 3, low: 1 } as const;

/** 100 minus the weighted number of findings, floored at zero. */
export function score(findings: readonly Finding[]): number {
  const penalty = findings.reduce((total, finding) => total + WEIGHTS[finding.severity], 0);
  return Math.max(0, 100 - penalty);
}

export type Conclusion = "success" | "failure" | "neutral";

/** The check conclusion for a `failOn` threshold. */
export function conclusion(findings: readonly Finding[], failOn: Config["failOn"]): Conclusion {
  if (failOn === "never") return "success";
  const blocking =
    failOn === "critical"
      ? findings.some((finding) => finding.severity === "critical")
      : findings.some((finding) => finding.severity === "critical" || finding.severity === "high");

  if (blocking) return "failure";
  return findings.length > 0 ? "neutral" : "success";
}

/** Human wording for the summary header. */
export function conclusionLabel(value: Conclusion): string {
  if (value === "failure") return "blocked";
  if (value === "neutral") return "needs attention";
  return "passed";
}
