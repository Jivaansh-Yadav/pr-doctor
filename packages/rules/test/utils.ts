import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  defaultConfig,
  parsePatch,
  runRules,
  viewFromDiffFiles,
  type Config,
  type DiffFile,
  type Finding,
  type LlmClient,
  type OsvClient,
  type ExecClient,
  type Pass,
  type RegistryClient,
  type RepoView,
} from "@repo-doctor/core";
import { RULES } from "../src/registry.js";

const here = dirname(fileURLToPath(import.meta.url));

export function readFixture(group: string, name: string): string {
  return readFileSync(join(here, "fixtures", group, name), "utf8");
}

/** Build a DiffFile whose added lines are all new (no context), starting at `startLine`. */
export function fileWithLines(path: string, lines: string[], startLine = 1): DiffFile {
  const header = `@@ -1,${lines.length} +${startLine},${lines.length} @@`;
  const patch = [header, ...lines.map((line) => `+${line}`)].join("\n");
  return parsePatch(path, "modified", patch);
}

/** Minimal unsigned JWT with the given payload — enough for role detection in tests. */
export function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.c2lnbmF0dXJl`;
}

export interface RuleTestContext {
  files: DiffFile[];
  config: Config;
  osv?: OsvClient;
  llm?: LlmClient;
  registry?: RegistryClient;
  exec?: ExecClient;
  /** A rule that reads files needs a view that can answer `read()`; most cases never build one. */
  view?: RepoView;
}

export function contextWith(
  files: DiffFile[],
  overrides: Partial<RuleTestContext> = {},
): RuleTestContext {
  return { files, config: defaultConfig(), ...overrides };
}

export interface RuleRun {
  findings: Finding[];
  notes: string[];
}

/** Run a specific set of rules the way a pass would, without a network or a checkout. */
export async function runSelected(
  ids: readonly string[],
  ctx: RuleTestContext,
  pass: Pass = "pr",
): Promise<RuleRun> {
  const result = await runRules({
    pass,
    view: ctx.view ?? viewFromDiffFiles(ctx.files),
    config: ctx.config,
    rules: RULES,
    only: ids,
    clients: {
      ...(ctx.osv ? { osv: ctx.osv } : {}),
      ...(ctx.llm ? { llm: ctx.llm } : {}),
      ...(ctx.registry ? { registry: ctx.registry } : {}),
      ...(ctx.exec ? { exec: ctx.exec } : {}),
    },
  });
  return { findings: result.findings, notes: result.notes };
}

const SEC_IDS = RULES.filter((rule) => rule.category === "secrets").map((rule) => rule.id);
const SBA_IDS = RULES.filter((rule) => rule.category === "supabase").map((rule) => rule.id);

/** The secrets family as the tests used to call it: findings only. */
export async function analyzeSecrets(ctx: RuleTestContext): Promise<Finding[]> {
  return (await runSelected(SEC_IDS, ctx)).findings;
}

/** The Supabase family as the tests used to call it: findings only. */
export async function analyzeSupabase(ctx: RuleTestContext): Promise<Finding[]> {
  return (await runSelected(SBA_IDS, ctx)).findings;
}

export function analyzeDependencies(ctx: RuleTestContext): Promise<RuleRun> {
  return runSelected(["DEP-001"], ctx);
}

export function analyzeAi(ctx: RuleTestContext): Promise<RuleRun> {
  return runSelected(["AIR-001"], ctx);
}

/** The single-line replacement a fix offers, when there is one. */
export function fixOf(finding: Finding | undefined): string | undefined {
  return finding?.fix?.edits[0]?.replacement;
}
