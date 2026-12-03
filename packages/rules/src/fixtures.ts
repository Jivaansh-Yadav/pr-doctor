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
  type ExecClient,
  type RegistryClient,
  type RegistryPackage,
  type Rule,
  type Severity,
} from "@repo-doctor/core";
import { expandCredentials } from "./fake-credentials.js";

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
    .record(
      z.string(),
      z.array(z.object({ id: z.string(), severity: z.string(), summary: z.string().optional() })),
    )
    .optional(),
  llm: z.object({ response: z.string() }).optional(),
  /**
   * What the fake shell answers, keyed by the exact command. A command absent from the map succeeds,
   * so a fixture only has to describe the step it is about.
   */
  exec: z
    .record(
      z.string(),
      z.object({
        code: z.number().int(),
        stdout: z.string().optional(),
        stderr: z.string().optional(),
      }),
    )
    .optional(),
  /** What the fake npm registry knows. A name absent from the map does not exist. */
  registry: z
    .record(
      z.string(),
      z.object({
        exists: z.boolean().optional(),
        createdAt: z.string().optional(),
        latest: z.string().optional(),
      }),
    )
    .optional(),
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
    if (fixtureFiles(rule.id, root).length === 0)
      problems.push(`${rule.id}: no fixture in fixtures/${rule.id}/`);
  }
  return problems;
}

function osvClient(
  table: Record<string, Array<{ id: string; severity: string; summary?: string }>>,
): OsvClient {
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
  return {
    async complete() {
      return response;
    },
  };
}

/** A name missing from the fixture table is "not published", which is the point of AGT-004. */
function registryClient(table: NonNullable<Fixture["registry"]> | undefined): RegistryClient {
  return {
    async getPackage(name: string): Promise<RegistryPackage | null> {
      const entry = table?.[name];
      if (!table || entry === undefined) return null;
      return { exists: entry.exists ?? true, ...entry };
    },
  };
}

/** A command the fixture did not mention succeeds: fixtures describe the failure, not the pipeline. */
function execClient(table: NonNullable<Fixture["exec"]> | undefined): ExecClient {
  return {
    async run(cmd: string) {
      const entry = table?.[cmd];
      if (entry === undefined) return { code: 0, stdout: "", stderr: "" };
      return { code: entry.code, stdout: entry.stdout ?? "", stderr: entry.stderr ?? "" };
    },
  };
}

export interface FixtureResult {
  findings: Array<{ file: string; line: number; severity: string; confidence: string }>;
}

/** Run one fixture against one rule and return what the framework reported. */
export async function runFixture(
  rule: Rule,
  fixture: Fixture,
  now = new Date("2026-01-01T00:00:00Z"),
): Promise<FixtureResult> {
  const view = memoryView(
    fixture.files.map((file) => ({
      path: file.path,
      ...(file.status
        ? { status: file.status as "added" | "modified" | "removed" | "renamed" }
        : {}),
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
      ...(fixture.registry ? { registry: registryClient(fixture.registry) } : {}),
      // A verify fixture is the only one that needs a shell; the fake answers per command.
      exec: execClient(fixture.exec),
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
