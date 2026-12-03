/**
 * Dependency rules. New or bumped npm packages are checked against OSV; one finding per package
 * keeps the pull request readable. A network error becomes a note, never a failed check, and the
 * breaker stops asking after a few failures rather than turning one outage into fifty timeouts.
 */

import type { DraftFinding, OsvVuln, Rule } from "@repo-doctor/core";
import {
  changedFiles,
  collectDependencies,
  isIgnored,
  lowestFixedVersion,
  resolveVersion,
  SEVERITY_RANK,
  type Severity,
} from "@repo-doctor/core";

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

function minSeverityOf(options: Readonly<Record<string, unknown>>): Severity {
  const value = options.minSeverity;
  if (value === "critical" || value === "high" || value === "medium" || value === "low")
    return value;
  return "high";
}

export const DEP_RULES: readonly Rule[] = [
  {
    id: "DEP-001",
    slug: "deps/osv",
    title: "Known advisory on an added or changed dependency",
    category: "dependencies",
    severity: "high",
    confidence: "high",
    passes: ["commit", "pr", "manual", "local", "scheduled"],
    scope: "changed-files",
    cost: "medium",
    needs: ["osv"],
    tier: 1,
    docs: {
      catches: "A dependency added or bumped in this change has a known advisory in OSV",
      fix: "Upgrade to the fixed version shown in the finding, or drop the dependency.",
    },
    async detect(ctx) {
      const files = await changedFiles(ctx.view);
      const candidates = collectDependencies(files).filter(
        (candidate) => !isIgnored(candidate.file, ctx.config.ignore.paths),
      );
      if (candidates.length === 0) return [];

      const osv = ctx.clients.osv;
      if (!osv) {
        ctx.note("dependency check skipped: no OSV client configured");
        return [];
      }

      const entries: Array<{
        name: string;
        version: string;
        exact: boolean;
        spec: string;
        file: string;
        line: number;
      }> = [];
      const seen = new Set<string>();
      for (const candidate of candidates) {
        const version = resolveVersion(candidate, files);
        if (!version) continue;
        const key = `${candidate.name}@${version.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          name: candidate.name,
          version: version.version,
          exact: version.exact,
          spec: candidate.spec,
          file: candidate.file,
          line: candidate.line,
        });
      }

      if (entries.length > MAX_PACKAGES) {
        ctx.note(
          `dependency check limited to ${MAX_PACKAGES} new packages (${entries.length - MAX_PACKAGES} skipped)`,
        );
        entries.length = MAX_PACKAGES;
      }

      const minSeverity = minSeverityOf(ctx.options());
      let failure: string | null = null;
      let failedQueries = 0;
      let abandoned = false;

      // A handful at a time: fifty packages one after another is a workflow that can time out.
      const answers = new Array<OsvVuln[] | null>(entries.length).fill(null);
      let next = 0;
      const worker = async (): Promise<void> => {
        for (;;) {
          const index = next;
          next += 1;
          const entry = entries[index];
          if (!entry || abandoned) return;
          try {
            answers[index] = await osv.query({
              name: entry.name,
              version: entry.version,
              ecosystem: "npm",
            });
          } catch (error) {
            failure ??= error instanceof Error ? error.message : String(error);
            failedQueries += 1;
            if (failedQueries >= MAX_OSV_FAILURES) abandoned = true;
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(OSV_CONCURRENCY, entries.length) }, worker));

      const findings: DraftFinding[] = [];
      for (const [index, entry] of entries.entries()) {
        const vulns = answers[index];
        if (!vulns) continue;

        const relevant = sortedBySeverity(
          vulns.filter((vuln) => SEVERITY_RANK[vuln.severity] <= SEVERITY_RANK[minSeverity]),
        );
        const highest = relevant[0];
        if (!highest) continue;

        const finding: DraftFinding = {
          ruleId: "DEP-001",
          legacyId: "deps/osv",
          category: "dependencies",
          severity: highest.severity,
          confidence: "high",
          file: entry.file,
          line: entry.line,
          title: `Vulnerable dependency: ${entry.name}@${entry.version}`,
          why: [
            `\`${entry.name}@${entry.version}\` is reported by OSV with ${relevant.length} known ` +
              `vulnerabilit${relevant.length === 1 ? "y" : "ies"}:`,
            "",
            ...relevant.slice(0, 8).map(summarize),
            ...(relevant.length > 8 ? [`- …and ${relevant.length - 8} more`] : []),
            "",
            entry.exact
              ? "The version was resolved from the lockfile or an exact pin."
              : `The version was derived from the declared range (\`${entry.spec}\`) and may differ from ` +
                "what is actually installed; include the lockfile in the change for an exact result.",
          ].join("\n"),
          fixHint: (() => {
            const fixed = lowestFixedVersion(relevant);
            return fixed
              ? `Upgrade \`${entry.name}\` to ${fixed} or later.`
              : `There is no fixed release listed yet: replace \`${entry.name}\` or document the risk.`;
          })(),
        };

        const fixed = lowestFixedVersion(relevant);
        const additions = await ctx.view.added(entry.file);
        const lineText = additions.find((addition) => addition.line === entry.line)?.text;
        const quotedSpec = `"${entry.spec}"`;
        if (fixed && lineText?.includes(quotedSpec)) {
          const prefix = /^[\^~]/.test(entry.spec) ? entry.spec.charAt(0) : "";
          finding.fix = {
            safety: "safe",
            edits: [
              {
                file: entry.file,
                line: entry.line,
                replacement: lineText.replace(quotedSpec, `"${prefix}${fixed}"`),
              },
            ],
          };
        }

        findings.push(finding);
      }

      if (failure) {
        ctx.note(`dependency check unavailable: ${failure}`);
        if (abandoned) {
          ctx.note(
            `dependency check stopped after ${MAX_OSV_FAILURES} failed OSV requests; remaining packages were not checked`,
          );
        }
      }

      return findings;
    },
  },
];
