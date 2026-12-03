/**
 * Dependency analyzer. New or bumped npm packages are checked against OSV; one aggregated finding
 * per package keeps the PR readable. Network errors degrade to a note, never to a failed check.
 */

import {
  SEVERITY_RANK,
  type Analyzer,
  type AnalyzerContext,
  type AnalyzerResult,
  type Finding,
  type OsvVuln,
} from "../types.js";
import { findingId } from "../id.js";
import { isIgnored } from "../globs.js";
import { legacyRuleSettings } from "../config.js";
import {
  collectDependencies,
  lowestFixedVersion,
  resolveVersion,
  type DepCandidate,
} from "../dependencies.js";

const MAX_PACKAGES = 50;
const OSV_CONCURRENCY = 6;
const MAX_OSV_FAILURES = 3;

function sortedBySeverity(vulns: OsvVuln[]): OsvVuln[] {
  return [...vulns].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id),
  );
}

function summarize(vuln: OsvVuln): string {
  const summary = vuln.summary ? vuln.summary.replace(/\s+/g, " ").slice(0, 160) : "";
  const fixed = vuln.fixedIn ? ` — fixed in ${vuln.fixedIn}` : "";
  return `- ${vuln.id} (${vuln.severity})${summary ? ` — ${summary}` : ""}${fixed}`;
}

export async function analyzeDependencies(ctx: AnalyzerContext): Promise<AnalyzerResult> {
  const notes: string[] = [];
  const findings: Finding[] = [];

  const settings = legacyRuleSettings(ctx.config);
  if (!settings.dependencies.enabled) return { findings, notes };

  const candidates = collectDependencies(ctx.files).filter(
    (candidate) => !isIgnored(candidate.file, ctx.config.ignore.paths),
  );
  if (candidates.length === 0) return { findings, notes };

  if (!ctx.osv) {
    notes.push("Dependency check skipped: OSV client is not configured.");
    return { findings, notes };
  }

  interface ResolvedEntry extends DepCandidate {
    version: string;
    exact: boolean;
  }
  const resolved = new Map<string, ResolvedEntry>();
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const version = resolveVersion(candidate, ctx.files);
    if (!version) continue;
    const key = `${candidate.name}@${version.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.set(key, { ...candidate, ...version });
  }

  let entries = [...resolved.values()];
  if (entries.length > MAX_PACKAGES) {
    notes.push(
      `Dependency check limited to ${MAX_PACKAGES} new packages (${entries.length - MAX_PACKAGES} skipped).`,
    );
    entries = entries.slice(0, MAX_PACKAGES);
  }

  const minSeverity = settings.dependencies.minSeverity;
  let failure: string | null = null;
  let failedQueries = 0;
  let abandoned = false;
  const osv = ctx.osv;

  // A handful at a time: fifty packages one after another is a workflow that can time out, and an
  // OSV outage must not become fifty timeouts. The breaker stops asking after a few failures.
  const query = async (dep: ResolvedEntry): Promise<OsvVuln[] | null> => {
    if (abandoned) return null;
    try {
      return await osv.query({ name: dep.name, version: dep.version, ecosystem: "npm" });
    } catch (error) {
      failure ??= error instanceof Error ? error.message : String(error);
      failedQueries += 1;
      if (failedQueries >= MAX_OSV_FAILURES) abandoned = true;
      return null;
    }
  };

  const answers = new Array<OsvVuln[] | null>(entries.length).fill(null);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= entries.length) return;
      const dep = entries[index];
      if (dep) answers[index] = await query(dep);
    }
  };
  await Promise.all(Array.from({ length: Math.min(OSV_CONCURRENCY, entries.length) }, worker));

  for (const [index, dep] of entries.entries()) {
    const vulns = answers[index];
    if (!vulns) continue;

    const relevant = sortedBySeverity(
      vulns.filter((vuln) => SEVERITY_RANK[vuln.severity] <= SEVERITY_RANK[minSeverity]),
    );
    if (relevant.length === 0) continue;

    const file = ctx.files.find((candidate) => candidate.path === dep.file);
    const lineText = file?.additions.find((addition) => addition.line === dep.line)?.text;
    if (lineText === undefined) continue;

    const highest = relevant[0];
    if (!highest) continue;

    const explanation = [
      `\`${dep.name}@${dep.version}\` is reported by OSV with ${relevant.length} known ` +
        `vulnerabilit${relevant.length === 1 ? "y" : "ies"}:`,
      "",
      ...relevant.slice(0, 8).map(summarize),
      ...(relevant.length > 8 ? [`- …and ${relevant.length - 8} more`] : []),
      "",
      dep.exact
        ? "The version was resolved from the lockfile or an exact pin."
        : `The version was derived from the declared range (\`${dep.spec}\`) and may differ from what is ` +
          "actually installed; include the lockfile in the PR for an exact result.",
    ].join("\n");

    const finding: Finding = {
      id: await findingId("deps/osv", dep.file, lineText),
      rule: "deps/osv",
      severity: highest.severity,
      file: dep.file,
      line: dep.line,
      title: `Vulnerable dependency: ${dep.name}@${dep.version}`,
      explanation,
      source: "deps",
    };

    const fixed = lowestFixedVersion(relevant);
    const quotedSpec = `"${dep.spec}"`;
    if (fixed && lineText.includes(quotedSpec)) {
      const prefix = /^[\^~]/.test(dep.spec) ? dep.spec.charAt(0) : "";
      finding.fix = { replacement: lineText.replace(quotedSpec, `"${prefix}${fixed}"`) };
    }

    findings.push(finding);
  }

  if (failure) {
    notes.push(`Dependency check unavailable: ${failure}`);
    if (abandoned) {
      notes.push(
        `Dependency check stopped after ${MAX_OSV_FAILURES} failed OSV requests; ` +
          "remaining packages were not checked.",
      );
    }
  }
  return { findings, notes };
}

export const dependenciesAnalyzer: Analyzer = { name: "deps", run: analyzeDependencies };
