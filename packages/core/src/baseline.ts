/**
 * The baseline: `.repo-doctor/baseline.json`, a committed list of finding fingerprints the team has
 * decided to live with for now.
 *
 * The file is a statement, not a cache. It is reviewed like code, it names fingerprints (rule, path
 * and the text of the line), and it stays honest across line moves because a fingerprint does not
 * contain a line number. Deleting a line that a baseline entry points at does not silence anything
 * else: the fingerprint is recomputed from the new line.
 */

import type { Finding } from "./types.js";

export const BASELINE_VERSION = 1;

export interface Baseline {
  version: typeof BASELINE_VERSION;
  /** ISO timestamp of the run that wrote the file, so a stale baseline is visible. */
  createdAt: string;
  /** Sorted, de-duplicated finding ids. */
  fingerprints: string[];
}

/** A baseline file that cannot be trusted is an error, never a silent "no findings". */
export function parseBaseline(json: string): Baseline {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("baseline is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null) throw new Error("baseline must be a JSON object");

  const record = parsed as Partial<Record<keyof Baseline, unknown>>;
  if (record.version !== BASELINE_VERSION) {
    throw new Error(`baseline version ${String(record.version)} is not supported (expected ${BASELINE_VERSION})`);
  }
  if (typeof record.createdAt !== "string" || record.createdAt === "") {
    throw new Error("baseline is missing createdAt");
  }
  if (!Array.isArray(record.fingerprints) || record.fingerprints.some((id) => typeof id !== "string")) {
    throw new Error("baseline fingerprints must be an array of strings");
  }

  return {
    version: BASELINE_VERSION,
    createdAt: record.createdAt,
    fingerprints: [...new Set(record.fingerprints as string[])].sort(),
  };
}

/** Read a baseline when the file exists; `null` means "no baseline", not "baseline failed". */
export function parseBaselineOrNull(json: string | null | undefined): Baseline | null {
  if (json === null || json === undefined || json.trim() === "") return null;
  return parseBaseline(json);
}

export function baselineFrom(findings: readonly Finding[], createdAt: string): Baseline {
  return {
    version: BASELINE_VERSION,
    createdAt,
    fingerprints: [...new Set(findings.map((finding) => finding.id))].sort(),
  };
}

/** Stable, reviewable JSON: two-space indent, sorted ids, one trailing newline. */
export function serializeBaseline(baseline: Baseline): string {
  const body = {
    version: BASELINE_VERSION,
    createdAt: baseline.createdAt,
    fingerprints: [...new Set(baseline.fingerprints)].sort(),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

export interface BaselineSplit {
  /** Findings that are new: they decide the conclusion and are reported as such. */
  fresh: Finding[];
  /** Known findings. Reported as a count, never as a blocking finding. */
  baselined: Finding[];
}

/**
 * Split findings against the baseline. A baselined finding keeps its place in the output and is
 * marked, so the summary can say "3 known findings" instead of pretending the code is clean.
 */
export function applyBaseline(findings: readonly Finding[], baseline: Baseline | null): BaselineSplit {
  if (!baseline) return { fresh: [...findings], baselined: [] };

  const known = new Set(baseline.fingerprints);
  const fresh: Finding[] = [];
  const baselined: Finding[] = [];

  for (const finding of findings) {
    if (!known.has(finding.id)) {
      fresh.push(finding);
      continue;
    }
    baselined.push({ ...finding, baselined: true });
  }

  return { fresh, baselined };
}

/** Baseline entries that no longer match anything: the file is stale and should be rewritten. */
export function unusedBaselineEntries(baseline: Baseline, findings: readonly Finding[]): string[] {
  const seen = new Set(findings.map((finding) => finding.id));
  return baseline.fingerprints.filter((id) => !seen.has(id));
}
