/**
 * `.prdoctor.yml` loading. Every problem degrades instead of throwing: a broken config must not
 * stop a review, but the warnings go into the check summary so the author can fix it.
 */

import { parse as parseYaml } from "yaml";
import type { Config, Severity } from "./types.js";

export interface ParsedConfig {
  config: Config;
  warnings: string[];
}

export const CONFIG_PATH = ".prdoctor.yml";

const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low"];
const FAIL_ON = ["critical", "high", "never"] as const;
const ROOT_KEYS = new Set(["version", "failOn", "ignorePaths", "ignoreRules", "rules"]);
const RULE_KEYS: Record<string, readonly string[]> = {
  secrets: ["enabled"],
  supabaseRls: ["enabled", "publicTables"],
  dependencies: ["enabled", "minSeverity"],
  aiReview: ["enabled", "maxFiles"],
};

export function defaultConfig(): Config {
  return {
    version: 1,
    failOn: "critical",
    ignorePaths: [],
    ignoreRules: [],
    rules: {
      secrets: { enabled: true },
      supabaseRls: { enabled: true, publicTables: [] },
      dependencies: { enabled: true, minSeverity: "high" },
      aiReview: { enabled: true, maxFiles: 15 },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBoolean(
  source: Record<string, unknown>,
  key: string,
  fallback: boolean,
  path: string,
  warnings: string[],
): boolean {
  const value = source[key];
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  warnings.push(`${path}: expected true or false, using ${String(fallback)}`);
  return fallback;
}

function readStringArray(
  source: Record<string, unknown>,
  key: string,
  path: string,
  warnings: string[],
): string[] {
  const value = source[key];
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value as string[];
  }
  warnings.push(`${path}: expected a list of strings, ignoring it`);
  return [];
}

function readSection(
  rules: Record<string, unknown>,
  key: string,
  warnings: string[],
): Record<string, unknown> {
  const value = rules[key];
  if (value === undefined) return {};
  if (!isRecord(value)) {
    warnings.push(`rules.${key}: expected a mapping, using defaults`);
    return {};
  }
  for (const unknownKey of Object.keys(value)) {
    if (!(RULE_KEYS[key] ?? []).includes(unknownKey)) {
      warnings.push(`rules.${key}.${unknownKey}: unknown option, ignored`);
    }
  }
  return value;
}

function readFailOn(value: unknown, warnings: string[]): Config["failOn"] {
  if (value === undefined) return "critical";
  if (typeof value === "string" && (FAIL_ON as readonly string[]).includes(value)) {
    return value as Config["failOn"];
  }
  warnings.push(`failOn: expected one of ${FAIL_ON.join(", ")}, using critical`);
  return "critical";
}

function readSeverity(value: unknown, fallback: Severity, path: string, warnings: string[]): Severity {
  if (value === undefined) return fallback;
  if (typeof value === "string" && (SEVERITIES as readonly string[]).includes(value)) {
    return value as Severity;
  }
  warnings.push(`${path}: expected one of ${SEVERITIES.join(", ")}, using ${fallback}`);
  return fallback;
}

function readMaxFiles(value: unknown, warnings: string[]): number {
  if (value === undefined) return 15;
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 50) {
    return value;
  }
  warnings.push("rules.aiReview.maxFiles: expected an integer between 1 and 50, using 15");
  return 15;
}

function readVersion(value: unknown, warnings: string[]): 1 {
  if (value === undefined) return 1;
  if (value === 1) return 1;
  warnings.push(`version: unsupported value ${JSON.stringify(value)}, treating it as version 1`);
  return 1;
}

/** Merge partial user input over the defaults, collecting one warning per bad field. */
export function parseConfigObject(input: unknown): ParsedConfig {
  const warnings: string[] = [];
  const config = defaultConfig();

  if (input === undefined || input === null) return { config, warnings };
  if (!isRecord(input)) {
    warnings.push("config: expected a YAML mapping, using defaults");
    return { config, warnings };
  }

  for (const key of Object.keys(input)) {
    if (!ROOT_KEYS.has(key)) warnings.push(`${key}: unknown option, ignored`);
  }

  config.version = readVersion(input.version, warnings);
  config.failOn = readFailOn(input.failOn, warnings);
  config.ignorePaths = readStringArray(input, "ignorePaths", "ignorePaths", warnings);
  config.ignoreRules = readStringArray(input, "ignoreRules", "ignoreRules", warnings);

  const rules = isRecord(input.rules) ? input.rules : {};
  if (input.rules !== undefined && !isRecord(input.rules)) {
    warnings.push("rules: expected a mapping, using defaults");
  } else {
    for (const key of Object.keys(rules)) {
      if (!(key in RULE_KEYS)) warnings.push(`rules.${key}: unknown rule, ignored`);
    }
  }

  const secrets = readSection(rules, "secrets", warnings);
  config.rules.secrets.enabled = readBoolean(secrets, "enabled", true, "rules.secrets.enabled", warnings);

  const supabase = readSection(rules, "supabaseRls", warnings);
  config.rules.supabaseRls.enabled = readBoolean(
    supabase,
    "enabled",
    true,
    "rules.supabaseRls.enabled",
    warnings,
  );
  config.rules.supabaseRls.publicTables = readStringArray(
    supabase,
    "publicTables",
    "rules.supabaseRls.publicTables",
    warnings,
  );

  const deps = readSection(rules, "dependencies", warnings);
  config.rules.dependencies.enabled = readBoolean(
    deps,
    "enabled",
    true,
    "rules.dependencies.enabled",
    warnings,
  );
  config.rules.dependencies.minSeverity = readSeverity(
    deps.minSeverity,
    "high",
    "rules.dependencies.minSeverity",
    warnings,
  );

  const ai = readSection(rules, "aiReview", warnings);
  config.rules.aiReview.enabled = readBoolean(ai, "enabled", true, "rules.aiReview.enabled", warnings);
  config.rules.aiReview.maxFiles = readMaxFiles(ai.maxFiles, warnings);

  return { config, warnings };
}

/** Parse `.prdoctor.yml` text. Missing file (null/undefined/empty) means defaults. */
export function parseConfig(yamlText: string | null | undefined): ParsedConfig {
  if (yamlText === null || yamlText === undefined || yamlText.trim() === "") {
    return { config: defaultConfig(), warnings: [] };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : "invalid YAML";
    return { config: defaultConfig(), warnings: [`config: could not be parsed (${detail}), using defaults`] };
  }

  return parseConfigObject(parsed);
}

/** Render the effective config as YAML-ish text for `/prdoctor explain` and debugging. */
export function describeConfig(config: Config): string {
  return [
    `version: ${config.version}`,
    `failOn: ${config.failOn}`,
    `ignorePaths: [${config.ignorePaths.join(", ")}]`,
    `ignoreRules: [${config.ignoreRules.join(", ")}]`,
    `secrets: ${config.rules.secrets.enabled ? "on" : "off"}`,
    `supabaseRls: ${config.rules.supabaseRls.enabled ? "on" : "off"} (public: ${config.rules.supabaseRls.publicTables.join(", ") || "none"})`,
    `dependencies: ${config.rules.dependencies.enabled ? "on" : "off"} (min ${config.rules.dependencies.minSeverity})`,
    `aiReview: ${config.rules.aiReview.enabled ? "on" : "off"} (max ${config.rules.aiReview.maxFiles} files)`,
  ].join("\n");
}
