/**
 * `repo-doctor rules` — what this build can catch, and what it costs.
 *
 * The table is the registry, not a hand-written list, so a rule that ships without a row here is
 * impossible. Filters are validated: `--category wrong` lists the categories that exist.
 */

import { CATEGORIES, type Category, type Rule } from "@repo-doctor/core";
import { RULES } from "@repo-doctor/rules";
import { enumFlag, hasFlag, numberFlag, optionalEnum, parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { sortRules } from "./explain.js";

export const rulesSpec: CommandSpec = {
  name: "rules",
  summary: "List the rules this build ships.",
  usage: "repo-doctor rules [--category <category>] [--tier 1|2|3] [--format text|json]",
  values: ["category", "tier", "format"],
  flags: ["help"],
};

const FORMATS = ["text", "json"] as const;

function table(rules: readonly Rule[]): string {
  const header = ["ID", "SEVERITY", "CATEGORY", "TIER", "COST", "TITLE"];
  const rows = rules.map((rule) => [
    rule.id,
    rule.severity,
    rule.category,
    String(rule.tier),
    rule.cost,
    rule.title,
  ]);
  const widths = header.map((_, column) =>
    Math.max(header[column]?.length ?? 0, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (row: readonly string[]): string =>
    row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd();

  return [line(header), ...rows.map(line)].join("\n");
}

export async function rulesCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, rulesSpec);
  if (hasFlag(parsed, "help")) {
    ctx.io.out(`${rulesSpec.usage}\n\n${rulesSpec.summary}`);
    return EXIT.ok;
  }

  const filterCategory = optionalEnum(parsed, "category", CATEGORIES as readonly Category[]);
  const tier = parsed.flags.get("tier") === undefined ? undefined : numberFlag(parsed, "tier", 1);
  if (tier !== undefined && (tier < 1 || tier > 3)) {
    ctx.io.err(`repo-doctor: --tier must be 1, 2 or 3 (got ${tier}).`);
    return EXIT.usage;
  }
  const format = enumFlag(parsed, "format", FORMATS, "text");

  const rules = sortRules(
    RULES.filter((rule) => filterCategory === undefined || rule.category === filterCategory).filter(
      (rule) => tier === undefined || rule.tier === tier,
    ),
  );

  if (rules.length === 0) {
    ctx.io.out("repo-doctor: no rules match that filter.");
    return EXIT.ok;
  }

  if (format === "json") {
    ctx.io.out(
      JSON.stringify(
        rules.map((rule) => ({
          id: rule.id,
          slug: rule.slug,
          title: rule.title,
          category: rule.category,
          severity: rule.severity,
          confidence: rule.confidence,
          tier: rule.tier,
          cost: rule.cost,
          scope: rule.scope,
          passes: rule.passes,
          needs: rule.needs,
        })),
        null,
        2,
      ),
    );
    return EXIT.ok;
  }

  ctx.io.out(table(rules));
  ctx.io.out(`\n${rules.length} of ${RULES.length} rule(s).`);
  return EXIT.ok;
}
