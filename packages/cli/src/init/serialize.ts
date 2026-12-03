/**
 * A `Config` written back out as YAML, for `repo-doctor init --migrate`.
 *
 * Deliberately not a general YAML writer: it knows exactly these keys and always emits them in the
 * same order, so a migrated file diffs cleanly and a reader can see every setting the old file
 * implied. Empty lists and maps are dropped rather than written as `[]`, because a config full of
 * empty keys reads like it does something.
 */

import type { Config, PassSettings, RuleOverride } from "@repo-doctor/core";

/**
 * A value is written bare only when nothing about it can be misread: it starts with a letter or `_`
 * (so `0 3 * * 1` and `*.min.js` are quoted), has no whitespace at either end, and is not a YAML
 * keyword. Anything else is JSON-quoted, which is also valid YAML.
 */
const SAFE_VALUE = /^[A-Za-z_][A-Za-z0-9_.*/ -]*$/;
const PLAIN_KEY = /^[A-Za-z0-9_.*/-]+$/;
const RESERVED = /^(true|false|null|yes|no|on|off|~)$/i;

function value(v: string | number | boolean): string {
  if (typeof v !== "string") return String(v);
  return SAFE_VALUE.test(v) && !RESERVED.test(v) ? v : JSON.stringify(v);
}

function key(k: string): string {
  return PLAIN_KEY.test(k) && !RESERVED.test(k) ? k : JSON.stringify(k);
}

/**
 * A block list under `indent`, e.g. `    - secrets`. An empty list is written as `[]`, because a key
 * with no children parses as `null` and the schema wants an array.
 */
function blockList(indent: number, items: readonly string[]): string[] {
  if (items.length === 0) return [];
  return items.map((item) => `${" ".repeat(indent)}- ${value(item)}`);
}

/** `key: []` when empty, `key:` plus a block list otherwise. */
function listBlock(indent: number, name: string, items: readonly string[]): string[] {
  const pad = " ".repeat(indent);
  if (items.length === 0) return [`${pad}${name}: []`];
  return [`${pad}${name}:`, ...blockList(indent + 2, items)];
}

function passBlock(name: string, settings: PassSettings): string[] {
  const lines = [`  ${name}:`];
  if (settings.categories === "all") lines.push("    categories: all");
  else lines.push(...listBlock(4, "categories", settings.categories));
  lines.push(`    failOn: ${settings.failOn}`, `    minConfidence: ${settings.minConfidence}`);
  return lines;
}

function ruleBlock(id: string, rule: RuleOverride | "off"): string[] {
  if (rule === "off") return [`  ${key(id)}: off`];
  const inner: string[] = [];
  if (rule.severity !== undefined) inner.push(`    severity: ${rule.severity}`);
  const options = Object.entries(rule.options ?? {});
  if (options.length > 0) {
    inner.push("    options:");
    for (const [name, option] of options) inner.push(`      ${key(name)}: ${value(option as string)}`);
  }
  return inner.length === 0 ? [`  ${key(id)}: {}`] : [`  ${key(id)}:`, ...inner];
}

export function configToYaml(config: Config): string {
  const lines: string[] = [
    "# .repo-doctor.yml — written by `repo-doctor init --migrate` from the old .prdoctor.yml.",
    "# Every setting the old file implied is spelled out here; trim what you do not need.",
    "version: 2",
    `preset: ${config.preset}`,
    "",
    "passes:",
    ...passBlock("commit", config.passes.commit),
    `    perCommitChecks: ${config.passes.commit.perCommitChecks}`,
    `    criticalCommitComment: ${config.passes.commit.criticalCommitComment}`,
    `    criticalIssue: ${config.passes.commit.criticalIssue}`,
    ...passBlock("pr", config.passes.pr),
    ...passBlock("scheduled", config.passes.scheduled),
    `    cron: ${value(config.passes.scheduled.cron)}`,
    `    history: ${config.passes.scheduled.history}`,
    `    openIssue: ${config.passes.scheduled.openIssue}`,
    `    badge: ${config.passes.scheduled.badge}`,
  ];

  const rules = Object.entries(config.rules);
  if (rules.length > 0) {
    lines.push("", "rules:");
    for (const [id, rule] of rules) lines.push(...ruleBlock(id, rule));
  }

  lines.push("", "verify:");
  const commands = Object.entries(config.verify.commands);
  if (commands.length > 0) {
    lines.push("  commands:");
    for (const [name, command] of commands) lines.push(`    ${key(name)}: ${value(command)}`);
  }
  lines.push(`  timeoutSec: ${config.verify.timeoutSec}`);

  lines.push(
    "",
    "agents:",
    `  profile: ${config.agents.profile}`,
    "  detect:",
    ...listBlock(4, "branchPrefixes", config.agents.detect.branchPrefixes),
    ...listBlock(4, "trailers", config.agents.detect.trailers),
    ...listBlock(4, "bots", config.agents.detect.bots),
  );

  lines.push(
    "",
    "ignore:",
    ...listBlock(2, "paths", config.ignore.paths),
    ...listBlock(2, "rules", config.ignore.rules),
  );

  lines.push("", `baseline: ${value(config.baseline)}`, "");
  return lines.join("\n");
}
