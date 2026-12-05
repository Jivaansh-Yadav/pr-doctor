/**
 * SARIF 2.1.0, so the same findings reach the Security tab and any tool that already speaks it.
 *
 * The format is the only output here that is not meant for a person: no Markdown, no prose layout,
 * one JSON document with stable rule ids, a location per result and the finding id as a fingerprint,
 * which is what lets code scanning treat a re-run as the same alert instead of a new one.
 */

import type { Finding, Severity } from "./types.js";
import { sortFindings } from "./run.js";

const SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";

/** SARIF has three levels; the mapping matches how code scanning renders them. */
const LEVEL: Record<Severity, "error" | "warning" | "note"> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "note",
  info: "note",
};

export interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  helpUri?: string;
  defaultConfiguration: { level: "error" | "warning" | "note" };
  properties: { tags: string[] };
}

export interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: "error" | "warning" | "note";
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
      region: { startLine: number; endLine: number };
    };
  }>;
  partialFingerprints: { prDoctorFindingId: string };
  properties: {
    severity: Severity;
    category: Finding["category"];
    confidence: Finding["confidence"];
    legacyId?: string;
  };
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: {
      driver: {
        name: string;
        informationUri: string;
        version?: string;
        rules: SarifRule[];
      };
    };
    results: SarifResult[];
  }>;
}

export interface SarifOptions {
  /** Tool version written into the log; the Action passes the Action's own version. */
  version?: string;
  /** Repository or documentation URL. Defaults to the project home. */
  informationUri?: string;
}

/**
 * A path is not a URI: SARIF consumers resolve `artifactLocation.uri` relative to the repository
 * root, and an unencoded `#` or `?` in a filename would be read as a fragment or a query.
 */
export function toSarifUri(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** Rules are emitted once each, most severe first, so `ruleIndex` is a stable lookup. */
function collectRules(findings: readonly Finding[], helpUri: string | undefined): SarifRule[] {
  const byRule = new Map<string, SarifRule>();

  // `findings` arrives sorted most-severe-first, and one rule can fire at several severities
  // (`deps/osv` follows the advisory, `ai/*` the model): the first occurrence is the worst, so the
  // rule's default level is taken from it and never lowered by a later finding.
  for (const finding of findings) {
    if (byRule.has(finding.ruleId)) continue;
    byRule.set(finding.ruleId, {
      id: finding.ruleId,
      name: finding.ruleId,
      // The finding title is the rule's human name: one rule, one sentence, written by the rule.
      shortDescription: { text: finding.title },
      ...(helpUri === undefined ? {} : { helpUri }),
      defaultConfiguration: { level: LEVEL[finding.severity] },
      properties: { tags: ["security"] },
    });
  }

  return [...byRule.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function toSarif(findings: readonly Finding[], options: SarifOptions = {}): SarifLog {
  const sorted = sortFindings(findings);
  const informationUri = options.informationUri ?? "https://github.com/Jivaansh-Yadav/repo-doctor";
  const rules = collectRules(sorted, `${informationUri}/blob/main/docs/Rules.md`);
  const index = new Map(rules.map((rule, position) => [rule.id, position]));

  const results: SarifResult[] = sorted.map((finding) => ({
    ruleId: finding.ruleId,
    ruleIndex: index.get(finding.ruleId) ?? 0,
    level: LEVEL[finding.severity],
    message: { text: `${finding.title}. ${finding.why}` },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: toSarifUri(finding.file) },
          region: { startLine: finding.line, endLine: finding.line },
        },
      },
    ],
    partialFingerprints: { prDoctorFindingId: finding.id },
    properties: {
      severity: finding.severity,
      category: finding.category,
      confidence: finding.confidence,
      ...(finding.legacyId ? { legacyId: finding.legacyId } : {}),
    },
  }));

  return {
    $schema: SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "repo-doctor",
            informationUri,
            ...(options.version === undefined ? {} : { version: options.version }),
            rules,
          },
        },
        results,
      },
    ],
  };
}
