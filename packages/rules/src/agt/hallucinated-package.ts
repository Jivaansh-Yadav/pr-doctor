/**
 * AGT-004 — the package that was never published.
 *
 * A model asked to add a dependency will produce a plausible name: the right scope, the right shape,
 * the right hyphenation, and no such package. The install fails, the build never starts, and if the
 * name happens to belong to somebody else the project has now announced it depends on them. The
 * failure is cheap to catch at the name and impossible to catch afterwards.
 *
 * Only names *added* by the change are asked about, and a network error is a note, never a finding:
 * an unreachable registry must not turn into fifty critical findings on a repository that is fine.
 */

import {
  changedFiles,
  collectDependencies,
  isIgnored,
  type DraftFinding,
  type Rule,
} from "@repo-doctor/core";

const MAX_PACKAGES = 50;
const CONCURRENCY = 6;
const MAX_FAILURES = 3;

/** Specifiers that do not name something on the public registry. */
const NOT_A_PACKAGE = /^(workspace|file|link|portal|patch|git|github|https?|ssh):/i;

export function isRegistryName(name: string): boolean {
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) return false;
  return !NOT_A_PACKAGE.test(name);
}

export const AGT_004: Rule = {
  id: "AGT-004",
  slug: "agent/package-does-not-exist",
  title: "Dependency is not on the registry",
  category: "agent-safety",
  severity: "critical",
  confidence: "high",
  passes: ["commit", "pr", "manual", "scheduled", "local"],
  scope: "changed-files",
  cost: "medium",
  needs: ["registry"],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A newly added dependency whose name does not exist on the npm registry",
    fix: "Correct the name, remove the dependency, or publish the package before depending on it.",
  },
  async detect(ctx) {
    const registry = ctx.clients.registry;
    if (!registry) return [];

    const files = await changedFiles(ctx.view);
    const candidates = collectDependencies(files).filter(
      (candidate) =>
        isRegistryName(candidate.name) &&
        !NOT_A_PACKAGE.test(candidate.spec) &&
        !isIgnored(candidate.file, ctx.config.ignore.paths),
    );
    if (candidates.length === 0) return [];

    const seen = new Set<string>();
    const entries: typeof candidates = [];
    for (const candidate of candidates) {
      const key = `${candidate.file}\u0000${candidate.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(candidate);
    }

    if (entries.length > MAX_PACKAGES) {
      ctx.note(
        `package-existence check limited to ${MAX_PACKAGES} new dependencies (${entries.length - MAX_PACKAGES} skipped)`,
      );
      entries.length = MAX_PACKAGES;
    }

    const answers = new Array<boolean | null>(entries.length).fill(null);
    let failure: string | null = null;
    let failed = 0;
    let abandoned = false;
    let next = 0;

    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        const entry = entries[index];
        if (!entry || abandoned) return;
        try {
          const pkg = await registry.getPackage(entry.name);
          answers[index] = pkg !== null && pkg.exists !== false;
        } catch (error) {
          failure ??= error instanceof Error ? error.message : String(error);
          failed += 1;
          if (failed >= MAX_FAILURES) abandoned = true;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, worker));

    const findings: DraftFinding[] = [];
    for (const [index, entry] of entries.entries()) {
      if (answers[index] !== false) continue;
      findings.push({
        ruleId: "AGT-004",
        legacyId: "agent/package-does-not-exist",
        category: "agent-safety",
        severity: "critical",
        confidence: "high",
        file: entry.file,
        line: entry.line,
        title: `No such package on npm: ${entry.name}`,
        why:
          `\`${entry.name}\` is added to \`${entry.section}\` but the npm registry answers 404 for it: nothing ` +
          "will install, and a dependency on a name that does not exist is usually a name a model invented " +
          "rather than one a maintainer checked.",
        fixHint:
          "Check the spelling against the registry. If the package is private or lives in another registry, remove it " +
          "from this manifest or add the path to `ignore.paths` with a note saying where it comes from.",
        lineText: `"${entry.name}": "${entry.spec}"`,
      });
    }

    if (failure) ctx.note(`package-existence check unavailable: ${failure}`);
    if (abandoned) {
      ctx.note(
        `package-existence check stopped after ${MAX_FAILURES} failed registry requests; remaining dependencies were not checked`,
      );
    }

    return findings;
  },
};
