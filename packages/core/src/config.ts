/**
 * `.repo-doctor.yml` (version 2) with a mapping from the version 1 file (`.prdoctor.yml`).
 *
 * Two rules shape this file:
 *
 * 1. A broken config never stops a review. Every problem becomes a warning that is printed in the
 *    check summary, and the field falls back to its default.
 * 2. Config is read from a commit the change cannot touch (invariant 6), so the mapping has to be
 *    complete: an old file must not silently lose a setting it used to enforce.
 */

import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type {
  Category,
  Config,
  FailOn,
  Pass,
  PassSettings,
  Preset,
  RuleOverride,
  Severity,
} from "./types.js";
import { CATEGORIES, SEVERITIES } from "./types.js";

export const CONFIG_PATH = ".repo-doctor.yml";
export const LEGACY_CONFIG_PATH = ".prdoctor.yml";

export interface ParsedConfig {
  config: Config;
  warnings: string[];
  /** True when the file was `version: 1`, so callers can suggest `repo-doctor init --migrate`. */
  deprecated?: boolean;
}

const FAIL_ON = ["critical", "high", "medium", "never"] as const;
const CONFIDENCE = ["high", "medium", "low"] as const;

const passSchema = z.object({
  categories: z.union([z.literal("all"), z.array(z.enum(CATEGORIES as unknown as [Category, ...Category[]]))]).optional(),
  failOn: z.enum(FAIL_ON).optional(),
  minConfidence: z.enum(CONFIDENCE).optional(),
});

const ruleOverrideSchema = z.union([
  z.literal("off"),
  z.object({
    severity: z.enum(SEVERITIES as unknown as [Severity, ...Severity[]]).optional(),
    options: z.record(z.unknown()).optional(),
  }),
]);

const configSchema = z.object({
  version: z.literal(2).optional(),
  preset: z.enum(["vibecoder", "strict", "minimal"]).optional(),
  passes: z
    .object({
      commit: passSchema.optional(),
      pr: passSchema.optional(),
      scheduled: passSchema
        .extend({
          cron: z.string().min(1).optional(),
          history: z.boolean().optional(),
          openIssue: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
  rules: z.record(ruleOverrideSchema).optional(),
  verify: z
    .object({
      commands: z.record(z.string()).optional(),
      timeoutSec: z.number().int().positive().max(3600).optional(),
    })
    .optional(),
  agents: z
    .object({
      detect: z
        .object({
          branchPrefixes: z.array(z.string()).optional(),
          trailers: z.array(z.string()).optional(),
          bots: z.array(z.string()).optional(),
        })
        .optional(),
      profile: z.enum(["default", "strict"]).optional(),
    })
    .optional(),
  ignore: z
    .object({ paths: z.array(z.string()).optional(), rules: z.array(z.string()).optional() })
    .optional(),
  baseline: z.string().min(1).optional(),
});

/** Keys the version 1 file had, used to detect and migrate it. */
const V1_KEYS = new Set(["version", "failOn", "ignorePaths", "ignoreRules", "rules"]);

export function defaultConfig(): Config {
  return {
    version: 2,
    preset: "vibecoder",
    passes: {
      commit: {
        categories: ["secrets", "agent-safety", "test-integrity", "verify"],
        failOn: "critical",
        minConfidence: "high",
      },
      pr: { categories: "all", failOn: "critical", minConfidence: "medium" },
      scheduled: {
        categories: "all",
        failOn: "never",
        minConfidence: "low",
        cron: "0 3 * * 1",
        history: false,
        openIssue: true,
      },
    },
    rules: {},
    verify: {
      commands: { lint: "pnpm lint", typecheck: "pnpm typecheck", test: "pnpm test", build: "pnpm build" },
      timeoutSec: 600,
    },
    agents: {
      detect: {
        branchPrefixes: ["claude/", "copilot/", "cursor/", "codex/", "agent/"],
        trailers: ["Co-authored-by: Claude", "Co-authored-by: Copilot", "Generated with"],
        bots: ["copilot", "copilot-swe-agent", "claude", "codex", "cursor", "devin", "dependabot[bot]"],
      },
      profile: "strict",
    },
    ignore: { paths: [], rules: [] },
    baseline: ".repo-doctor/baseline.json",
  };
}

/** `strict` tightens the gate; `minimal` runs only the categories a first setup needs. */
function applyPreset(config: Config, preset: Preset, explicit: Readonly<Record<Pass, boolean>>): void {
  config.preset = preset;
  if (preset === "strict") {
    for (const pass of ["commit", "pr"] as const) {
      if (!explicit[pass]) config.passes[pass].failOn = "high";
    }
    return;
  }
  if (preset === "minimal") {
    const minimal: Category[] = ["secrets", "supabase", "cicd"];
    for (const pass of ["commit", "pr"] as const) {
      if (!explicit[pass]) config.passes[pass].categories = minimal;
    }
  }
}

function issueText(issue: z.ZodIssue): string {
  const path = issue.path.join(".");
  return path === "" ? issue.message : `${path}: ${issue.message}`;
}

/** Version 1 (`failOn`, `ignorePaths`, `rules.secrets.enabled`, ...) mapped onto version 2. */
function migrateV1(input: Record<string, unknown>, warnings: string[]): Config {
  const config = defaultConfig();
  warnings.push(
    `\`${LEGACY_CONFIG_PATH}\` is deprecated: rename it to \`${CONFIG_PATH}\` and set \`version: 2\`` +
      " (`repo-doctor init --migrate` does this for you).",
  );

  const failOn = input.failOn;
  if (typeof failOn === "string" && (FAIL_ON as readonly string[]).includes(failOn)) {
    const value = failOn as FailOn;
    config.passes.commit.failOn = value;
    config.passes.pr.failOn = value;
  } else if (failOn !== undefined) {
    warnings.push(`failOn: expected one of ${FAIL_ON.join(", ")}, using critical`);
  }

  config.ignore.paths = stringList(input.ignorePaths, "ignorePaths", warnings);
  config.ignore.rules = stringList(input.ignoreRules, "ignoreRules", warnings);

  const rules = isRecord(input.rules) ? input.rules : {};
  if (input.rules !== undefined && !isRecord(input.rules)) {
    warnings.push("rules: expected a mapping, using defaults");
  }

  const secrets = isRecord(rules.secrets) ? rules.secrets : {};
  if (secrets.enabled === false) config.rules["SEC-*"] = "off";

  const supabase = isRecord(rules.supabaseRls) ? rules.supabaseRls : {};
  if (supabase.enabled === false) config.rules["SBA-*"] = "off";
  const publicTables = stringList(supabase.publicTables, "rules.supabaseRls.publicTables", warnings);
  if (publicTables.length > 0) config.rules["SBA-001"] = { options: { publicTables } };

  const deps = isRecord(rules.dependencies) ? rules.dependencies : {};
  if (deps.enabled === false) config.rules["DEP-*"] = "off";
  if (typeof deps.minSeverity === "string" && (SEVERITIES as readonly string[]).includes(deps.minSeverity)) {
    config.rules["DEP-001"] = { severity: deps.minSeverity as Severity };
  }

  const ai = isRecord(rules.aiReview) ? rules.aiReview : {};
  if (ai.enabled === false) config.rules["AIR-001"] = "off";
  if (typeof ai.maxFiles === "number" && Number.isInteger(ai.maxFiles) && ai.maxFiles > 0) {
    config.rules["AIR-001"] = {
      ...(config.rules["AIR-001"] && config.rules["AIR-001"] !== "off" ? config.rules["AIR-001"] : {}),
      options: { maxFiles: ai.maxFiles },
    };
  }

  return config;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown, path: string, warnings: string[]): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
  warnings.push(`${path}: expected a list of strings, ignoring it`);
  return [];
}

export function parseConfigObject(input: unknown): ParsedConfig {
  if (input === undefined || input === null) return { config: defaultConfig(), warnings: [] };
  if (!isRecord(input)) {
    return { config: defaultConfig(), warnings: ["config: expected a YAML mapping, using defaults"] };
  }

  // A version 1 file is recognised by its keys, not only by `version: 1`: the field was optional.
  const isV1 =
    input.version === 1 ||
    (input.version === undefined && Object.keys(input).some((key) => V1_KEYS.has(key) && key !== "version"));
  if (isV1) {
    const warnings: string[] = [];
    const config = migrateV1(input, warnings);
    return { config, warnings, deprecated: true };
  }

  const parsed = configSchema.safeParse(input);
  if (!parsed.success) {
    const warnings = parsed.error.issues.map(issueText);
    return { config: defaultConfig(), warnings: warnings.length > 0 ? warnings : ["config: invalid, using defaults"] };
  }

  const value = parsed.data;
  const config = defaultConfig();
  const warnings: string[] = [];

  for (const key of Object.keys(input)) {
    if (!(key in configSchema.shape)) warnings.push(`${key}: unknown option, ignored`);
  }

  const explicit: Record<Pass, boolean> = { commit: false, pr: false, scheduled: false, manual: false, local: false };
  for (const pass of ["commit", "pr"] as const) {
    const section = value.passes?.[pass];
    if (!section) continue;
    if (section.failOn !== undefined) {
      config.passes[pass].failOn = section.failOn;
      explicit[pass] = true;
    }
    if (section.categories !== undefined) config.passes[pass].categories = section.categories;
    if (section.minConfidence !== undefined) config.passes[pass].minConfidence = section.minConfidence;
  }

  const scheduled = value.passes?.scheduled;
  if (scheduled) {
    if (scheduled.failOn !== undefined) config.passes.scheduled.failOn = scheduled.failOn;
    if (scheduled.categories !== undefined) config.passes.scheduled.categories = scheduled.categories;
    if (scheduled.minConfidence !== undefined) {
      config.passes.scheduled.minConfidence = scheduled.minConfidence;
    }
    if (scheduled.cron !== undefined) config.passes.scheduled.cron = scheduled.cron;
    if (scheduled.history !== undefined) config.passes.scheduled.history = scheduled.history;
    if (scheduled.openIssue !== undefined) config.passes.scheduled.openIssue = scheduled.openIssue;
  }

  if (value.rules !== undefined) config.rules = value.rules as Config["rules"];
  if (value.verify?.commands !== undefined) config.verify.commands = value.verify.commands;
  if (value.verify?.timeoutSec !== undefined) config.verify.timeoutSec = value.verify.timeoutSec;
  if (value.agents?.detect?.branchPrefixes !== undefined) {
    config.agents.detect.branchPrefixes = value.agents.detect.branchPrefixes;
  }
  if (value.agents?.detect?.trailers !== undefined) config.agents.detect.trailers = value.agents.detect.trailers;
  if (value.agents?.detect?.bots !== undefined) config.agents.detect.bots = value.agents.detect.bots;
  if (value.agents?.profile !== undefined) config.agents.profile = value.agents.profile;
  if (value.ignore?.paths !== undefined) config.ignore.paths = value.ignore.paths;
  if (value.ignore?.rules !== undefined) config.ignore.rules = value.ignore.rules;
  if (value.baseline !== undefined) config.baseline = value.baseline;

  applyPreset(config, value.preset ?? "vibecoder", explicit);

  for (const key of Object.keys(config.rules)) {
    if (!/^[A-Z]{2,4}-\d{3}$/.test(key) && !/^[A-Z]{2,4}-\*$/.test(key) && key !== "*") {
      warnings.push(`rules.${key}: expected a rule id (SEC-001), a glob (SEC-*) or *, ignored`);
      delete config.rules[key];
    }
  }

  return { config, warnings };
}

/** Parse config text. An empty or missing file means defaults. */
export function parseConfig(yamlText: string | null | undefined): ParsedConfig {
  if (yamlText === null || yamlText === undefined || yamlText.trim() === "") {
    return { config: defaultConfig(), warnings: [] };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : "invalid YAML";
    return {
      config: defaultConfig(),
      warnings: [`config: could not be parsed (${detail}), using defaults`],
    };
  }

  return parseConfigObject(parsed);
}

/**
 * Read the config the way every caller should: the version 2 file first, then the version 1 file
 * with a deprecation warning. `read` returns `null` for a missing file.
 */
export async function loadConfig(read: (path: string) => Promise<string | null>): Promise<ParsedConfig> {
  const current = await read(CONFIG_PATH);
  if (current !== null && current.trim() !== "") return parseConfig(current);

  const legacy = await read(LEGACY_CONFIG_PATH);
  if (legacy !== null && legacy.trim() !== "") return parseConfig(legacy);

  return { config: defaultConfig(), warnings: [] };
}

/** The gate for a pass. `local` is the commit gate; `manual` behaves like a full scan. */
export function failOnFor(config: Config, pass: Pass): FailOn {
  if (pass === "local") return config.passes.commit.failOn;
  if (pass === "manual") return config.passes.scheduled.failOn;
  return config.passes[pass].failOn;
}

export function passSettings(config: Config, pass: Pass): PassSettings {
  if (pass === "local") return config.passes.commit;
  if (pass === "manual") return config.passes.scheduled;
  return config.passes[pass];
}

/** `SEC-001` beats `SEC-*`, which beats `*`. Exported so the engine and the CLI agree. */
export function ruleOverride(config: Config, ruleId: string): RuleOverride | "off" | undefined {
  const exact = config.rules[ruleId];
  if (exact !== undefined) return exact;
  const family = config.rules[`${ruleId.split("-")[0]}-*`];
  if (family !== undefined) return family;
  return config.rules["*"];
}

export function isRuleOff(config: Config, ruleId: string): boolean {
  return ruleOverride(config, ruleId) === "off";
}

/** Render the effective config, option by option, for `repo-doctor explain` and the job log. */
export function describeConfig(config: Config): string {
  const lines = [
    `version: ${config.version}`,
    `preset: ${config.preset}`,
    `passes.commit: ${passLine(config.passes.commit)}`,
    `passes.pr: ${passLine(config.passes.pr)}`,
    `passes.scheduled: ${passLine(config.passes.scheduled)} (cron ${config.passes.scheduled.cron}, history ${config.passes.scheduled.history})`,
    `rules: ${Object.keys(config.rules).length === 0 ? "none" : Object.entries(config.rules).map(([id, value]) => `${id}=${value === "off" ? "off" : JSON.stringify(value)}`).join(", ")}`,
    `verify: ${Object.keys(config.verify.commands).join(", ") || "none"} (timeout ${config.verify.timeoutSec}s)`,
    `agents.profile: ${config.agents.profile}`,
    `ignore.paths: [${config.ignore.paths.join(", ")}]`,
    `ignore.rules: [${config.ignore.rules.join(", ")}]`,
    `baseline: ${config.baseline}`,
  ];
  return lines.join("\n");
}

function passLine(settings: PassSettings): string {
  return `${Array.isArray(settings.categories) ? settings.categories.join("+") : "all"} · failOn ${settings.failOn} · minConfidence ${settings.minConfidence}`;
}

/** Temporary bridge for the version 1 analyzers until M17 moves them into rules. */
export function legacyRuleSettings(config: Config): {
  secrets: { enabled: boolean };
  supabaseRls: { enabled: boolean; publicTables: string[] };
  dependencies: { enabled: boolean; minSeverity: Severity };
  aiReview: { enabled: boolean; maxFiles: number };
} {
  const override = (id: string): RuleOverride | undefined => {
    const value = ruleOverride(config, id);
    return value === undefined || value === "off" ? undefined : value;
  };
  const options = (id: string): Record<string, unknown> => override(id)?.options ?? {};
  const tables = options("SBA-001").publicTables;
  const maxFiles = options("AIR-001").maxFiles;
  const depSeverity = override("DEP-001")?.severity;

  return {
    secrets: { enabled: !isRuleOff(config, "SEC-001") },
    supabaseRls: {
      enabled: !isRuleOff(config, "SBA-001"),
      publicTables: Array.isArray(tables) ? tables.filter((item): item is string => typeof item === "string") : [],
    },
    dependencies: {
      enabled: !isRuleOff(config, "DEP-001"),
      minSeverity: depSeverity ?? "high",
    },
    aiReview: {
      enabled: !isRuleOff(config, "AIR-001"),
      maxFiles: typeof maxFiles === "number" && Number.isInteger(maxFiles) && maxFiles > 0 ? maxFiles : 15,
    },
  };
}
