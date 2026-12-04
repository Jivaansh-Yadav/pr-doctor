/**
 * The benchmark. Every case is a small, hand-written pull request diff with the findings we expect.
 *
 *   pnpm bench
 *
 * Fails when recall drops below 85%, when precision drops below 90%, or when any clean case produces
 * a finding. The point is to catch a rule that got quieter after a refactor, not to chase 100%.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  defaultConfig,
  parsePatches,
  runPass,
  viewFromDiffFiles,
  type Finding,
  type LlmClient,
  type OsvClient,
  type OsvVuln,
  type ExecClient,
  type RegistryClient,
  memoryView,
} from "../packages/core/src/index.js";
import { RULES, expandCredentials } from "../packages/rules/src/index.js";

const caseSchema = z.object({
  name: z.string(),
  suite: z.enum([
    "secrets",
    "supabase",
    "deps",
    "ai",
    "agent",
    "tests",
    "verify",
    "cicd",
    "containers",
    "clean",
  ]),
  files: z.array(
    z.object({
      path: z.string(),
      status: z.string().optional(),
      patch: z.string().optional(),
      /** Needed only by a case that makes a rule read a file (`verify` reads the manifest). */
      content: z.string().optional(),
    }),
  ),
  expect: z.array(
    z.object({
      /** A permanent id (`SEC-001`) or the pre-v2 slug (`secrets/aws-access-key`). */
      rule: z.string(),
      path: z.string(),
      line: z.number().int().positive().optional(),
    }),
  ),
  osv: z
    .record(
      z.string(),
      z.array(z.object({ id: z.string(), severity: z.string(), summary: z.string() })),
    )
    .optional(),
  llm: z.object({ response: z.string() }).optional(),
  /**
   * What the fake npm registry knows. A name the map does not mention is treated as published:
   * the benchmark's other suites add real packages, and a case that wants a 404 says so.
   */
  registry: z.record(z.string(), z.object({ exists: z.boolean().optional() })).optional(),
  /**
   * What the fake shell answers, keyed by the exact command. A command the case does not mention
   * succeeds, so a verify case describes the one step it is about.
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
});

type BenchCase = z.infer<typeof caseSchema>;

const casesDir = fileURLToPath(new URL("./cases/", import.meta.url));

function loadCases(): BenchCase[] {
  return readdirSync(casesDir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const parsed = caseSchema.safeParse(JSON.parse(readFileSync(casesDir + file, "utf8")));
      if (!parsed.success) {
        throw new Error(
          `${file} is not a valid benchmark case: ${parsed.error.issues[0]?.message ?? ""}`,
        );
      }
      return {
        ...parsed.data,
        files: parsed.data.files.map((file) =>
          file.patch === undefined ? file : { ...file, patch: expandCredentials(file.patch) },
        ),
        ...(parsed.data.llm
          ? { llm: { response: expandCredentials(parsed.data.llm.response) } }
          : {}),
      };
    });
}

function fakeOsv(table: BenchCase["osv"]): OsvClient {
  return {
    async query({ name, version }) {
      const entries = table?.[`${name}@${version}`] ?? [];
      return entries.map((entry): OsvVuln => ({
        id: entry.id,
        summary: entry.summary,
        severity: entry.severity as OsvVuln["severity"],
        fixed: "9.9.9",
      }));
    },
  };
}

function fakeLlm(response: string): LlmClient {
  return {
    async complete() {
      return response;
    },
  };
}

function fakeRegistry(table: BenchCase["registry"]): RegistryClient {
  return {
    async getPackage(name: string) {
      const entry = table?.[name];
      if (entry?.exists === false) return null;
      return { exists: true };
    },
  };
}

function fakeExec(table: BenchCase["exec"]): ExecClient {
  return {
    async run(cmd: string) {
      const entry = table?.[cmd];
      if (entry === undefined) return { code: 0, stdout: "", stderr: "" };
      return { code: entry.code, stdout: entry.stdout ?? "", stderr: entry.stderr ?? "" };
    },
  };
}

interface Tally {
  tp: number;
  fp: number;
  fn: number;
  cleanFindings: number;
  cases: number;
}

function emptyTally(): Tally {
  return { tp: 0, fp: 0, fn: 0, cleanFindings: 0, cases: 0 };
}

function matches(finding: Finding, expected: BenchCase["expect"][number]): boolean {
  // Cases were written against the old slugs; both spellings must keep matching the same rule.
  const same = finding.ruleId === expected.rule || finding.legacyId === expected.rule;
  if (!same) return false;
  if (finding.file !== expected.path) return false;
  if (expected.line !== undefined && finding.line !== expected.line) return false;
  return true;
}

async function runCase(benchCase: BenchCase): Promise<{ findings: Finding[]; notes: string[] }> {
  const config = defaultConfig();
  const { findings, notes } = await runPass({
    pass: "pr",
    // A case that supplies file contents needs a view that can answer `read()`; everything else
    // stays on the patch-only view the rest of the benchmark was written against.
    view: benchCase.files.some((file) => file.content !== undefined)
      ? memoryView(benchCase.files)
      : viewFromDiffFiles(parsePatches(benchCase.files)),
    config,
    rules: RULES,
    clients: {
      // A case without a fake OSV table still gets a client: the rule must run and find nothing,
      // so a missing client can never hide a false negative.
      osv: fakeOsv(benchCase.osv),
      ...(benchCase.llm ? { llm: fakeLlm(benchCase.llm.response) } : {}),
      registry: fakeRegistry(benchCase.registry),
      exec: fakeExec(benchCase.exec),
    },
    // Benchmarks are about the rules, not about the confidence floor.
    keepLowConfidence: true,
  });
  return { findings, notes };
}

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width, " ");
}

async function main(): Promise<void> {
  const cases = loadCases();
  const tallies = new Map<string, Tally>();
  const failures: string[] = [];

  for (const benchCase of cases) {
    const tally = tallies.get(benchCase.suite) ?? emptyTally();
    tally.cases += 1;
    tallies.set(benchCase.suite, tally);

    const { findings, notes } = await runCase(benchCase);

    if (benchCase.suite === "clean") {
      if (findings.length > 0) {
        tally.fp += findings.length;
        tally.cleanFindings += 1;
        failures.push(
          `${benchCase.name}: expected a clean diff, got ${findings.map((f) => f.ruleId).join(", ")}`,
        );
      }
      continue;
    }

    const unmatched = [...findings];
    for (const expected of benchCase.expect) {
      const index = unmatched.findIndex((finding) => matches(finding, expected));
      if (index === -1) {
        tally.fn += 1;
        failures.push(
          `${benchCase.name}: missed ${expected.rule} at ${expected.path}:${expected.line ?? "?"}`,
        );
        continue;
      }
      tally.tp += 1;
      unmatched.splice(index, 1);
    }

    for (const extra of unmatched) {
      tally.fp += 1;
      failures.push(`${benchCase.name}: unexpected ${extra.rule} at ${extra.file}:${extra.line}`);
    }

    if (notes.some((note) => note.includes("unavailable"))) {
      failures.push(`${benchCase.name}: an analyzer reported: ${notes.join("; ")}`);
    }
  }

  const rows = [...tallies.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const total = emptyTally();
  for (const tally of tallies.values()) {
    total.tp += tally.tp;
    total.fp += tally.fp;
    total.fn += tally.fn;
    total.cleanFindings += tally.cleanFindings;
    total.cases += tally.cases;
  }

  const precision = total.tp + total.fp === 0 ? 1 : total.tp / (total.tp + total.fp);
  const recall = total.tp + total.fn === 0 ? 1 : total.tp / (total.tp + total.fn);

  const lines = [
    "# Benchmark",
    "",
    "Generated by `pnpm bench`. Every case is a small pull request diff with the findings we expect.",
    "",
    "| Suite | Cases | True positive | False positive | False negative | Clean cases flagged |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      ([suite, tally]) =>
        `| ${suite} | ${tally.cases} | ${tally.tp} | ${tally.fp} | ${tally.fn} | ${tally.cleanFindings} |`,
    ),
    `| **all** | **${total.cases}** | **${total.tp}** | **${total.fp}** | **${total.fn}** | **${total.cleanFindings}** |`,
    "",
    `Precision **${(precision * 100).toFixed(1)}%** · recall **${(recall * 100).toFixed(1)}%**`,
    "",
    recall >= 0.85 && precision >= 0.9 && total.cleanFindings === 0
      ? "Gate: passing (recall >= 85%, precision >= 90%, no clean case flagged)."
      : "Gate: failing.",
    "",
  ];

  if (failures.length > 0) {
    lines.push("## Diffs", "", ...failures.map((failure) => `- ${failure}`), "");
  }

  writeFileSync(fileURLToPath(new URL("./RESULTS.md", import.meta.url)), lines.join("\n"));

  console.log("");
  console.log(
    `${pad("suite", 12)}${pad("cases", 7)}${pad("tp", 5)}${pad("fp", 5)}${pad("fn", 5)}clean`,
  );
  for (const [suite, tally] of rows) {
    console.log(
      `${pad(suite, 12)}${pad(tally.cases, 7)}${pad(tally.tp, 5)}${pad(tally.fp, 5)}${pad(tally.fn, 5)}${tally.cleanFindings}`,
    );
  }
  console.log(
    `${pad("all", 10)}${pad(total.cases, 7)}${pad(total.tp, 5)}${pad(total.fp, 5)}${pad(total.fn, 5)}${total.cleanFindings}`,
  );
  console.log("");
  console.log(`precision ${(precision * 100).toFixed(1)}%  recall ${(recall * 100).toFixed(1)}%`);

  if (failures.length > 0) {
    console.log("");
    for (const failure of failures) console.log(`  ${failure}`);
  }

  const gatePassing = recall >= 0.85 && precision >= 0.9 && total.cleanFindings === 0;
  if (!gatePassing) {
    console.error("");
    console.error("benchmark gate failed: recall >= 85%, precision >= 90%, no clean case flagged");
    process.exitCode = 1;
  }
}

await main();
