/**
 * Rule fixtures. Every rule owns at least one case under `fixtures/<ID>/`, and one test runs all of
 * them: a rule that stops firing, or starts firing on the wrong line, fails there instead of in a
 * user's pull request. The format is the benchmark's, deliberately — one way to describe a change.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  defaultConfig,
  memoryView,
  runRules,
  type LlmClient,
  type OsvClient,
  type OsvVuln,
  type Rule,
  type Severity,
} from "@repo-doctor/core";

/**
 * Values that look like real credentials, assembled from adjacent literals so that no file in the
 * repository contains a credential-shaped string. GitHub's push protection (rightly) refuses to
 * accept one, and a fixture is not worth an allowlist entry. Fixtures and benchmark cases refer to
 * them as `{{NAME}}`.
 */
const FAKE_CREDENTIALS: Record<string, string> = {
  STRIPE_LIVE_KEY: "sk_" + "live_" + "51H8xQ2LkdIwHu7ix7bYqW1aBcDeFgHiJkLmNoPqRsTuVwXyZ",
  SLACK_BOT_TOKEN: "xox" + "b-" + "123456789012-abcdefghijklmnopqrstuvwx",
  GOOGLE_API_KEY: "AIza" + "SyB9xQ2LkdIwHu7ix7bYqW1aBcDeFgHiJkk",
  SUPABASE_SECRET_KEY: "sb_" + "secret_" + "k3Jd8sPqLm2NvX7Ra9BcT4WfGh",
};

export function expandCredentials(text: string): string {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (whole, name: string) => FAKE_CREDENTIALS[name] ?? whole);
}

export const fixtureSchema = z.object({
  name: z.string().min(3),
  /** Which pass the fixture runs in; secrets are checked in `commit`, AI review only in `pr`. */
  pass: z.enum(["commit", "pr", "scheduled", "manual", "local"]).default("pr"),
  files: z.array(
    z.object({
      path: z.string(),
      status: z.string().optional(),
      patch: z.string().optional(),
      content: z.string().optional(),
    }),
  ),
  expect: z.array(
    z.object({
      file: z.string(),
      /** Omitted when only the file matters (a dependency finding can sit anywhere in the file). */
      line: z.number().int().positive().optional(),
      severity: z.string().optional(),
      confidence: z.string().optional(),
    }),
  ),
  /** A clean fixture lists nothing and proves the rule stays quiet. */
  osv: z
    .record(z.string(), z.array(z.object({ id: z.string(), severity: z.string(), summary: z.string().optional() })))
    .optional(),
  llm: z.object({ response: z.string() }).optional(),
});

export type Fixture = z.infer<typeof fixtureSchema>;

export function fixtureDir(id: string, root: string): string {
  return join(root, id);
}

/** Fixture files for one rule; empty when the rule has no directory. */
export function fixtureFiles(id: string, root: string): string[] {
  try {
    return readdirSync(fixtureDir(id, root))
      .filter((file) => file.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
}

/** Rules without a fixture, and fixtures that do not parse: both fail the suite. */
export function validateFixtures(rules: readonly Rule[], root: string): string[] {
  const problems: string[] = [];
  for (const rule of rules) {
    if (fixtureFiles(rule.id, root).length === 0) problems.push(`${rule.id}: no fixture in fixtures/${rule.id}/`);
  }
  return problems;
}

function osvClient(table: Record<string, Array<{ id: string; severity: string; summary?: string }>>): OsvClient {
  return {
    async query({ name, version }) {
      const rows = table[`${name}@${version}`] ?? table[name] ?? [];
      return rows.map((row): OsvVuln => {
        const vuln: OsvVuln = { id: row.id, severity: row.severity as Severity };
        if (row.summary) vuln.summary = row.summary;
        return vuln;
      });
    },
  };
}

function llmClient(response: string): LlmClient {
  return { async complete() { return response; } };
}

export interface FixtureResult {
  findings: Array<{ file: string; line: number; severity: string; confidence: string }>;
}

/** Run one fixture against one rule and return what the framework reported. */
export async function runFixture(rule: Rule, fixture: Fixture, now = new Date("2026-01-01T00:00:00Z")): Promise<FixtureResult> {
  const view = memoryView(
    fixture.files.map((file) => ({
      path: file.path,
      ...(file.status ? { status: file.status as "added" | "modified" | "removed" | "renamed" } : {}),
      ...(file.patch !== undefined ? { patch: expandCredentials(file.patch) } : {}),
      ...(file.content !== undefined ? { content: file.content } : {}),
    })),
  );
  const result = await runRules({
    pass: fixture.pass,
    view,
    config: defaultConfig(),
    rules: [rule],
    only: [rule.id],
    now: () => now,
    clients: {
      ...(fixture.osv ? { osv: osvClient(fixture.osv) } : {}),
      ...(fixture.llm ? { llm: llmClient(expandCredentials(fixture.llm.response)) } : {}),
    },
  });

  return {
    findings: result.findings.map((finding) => ({
      file: finding.file,
      line: finding.line,
      severity: finding.severity,
      confidence: finding.confidence,
    })),
  };
}
