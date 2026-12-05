/**
 * `repo-doctor explain` — why this rule exists, in the words the rule itself carries.
 *
 * Two inputs, one command. A rule id answers from the registry, with no scan at all. A finding id
 * is a fingerprint, which names no rule, so it can only be answered by finding it: the scan runs
 * and the location comes back with the explanation.
 */

import { SEVERITY_RANK, type Config, type Finding, type Rule } from "@repo-doctor/core";
import { repoRoot, scanFiles } from "@repo-doctor/node";
import { getRule } from "@repo-doctor/rules";
import { parseArgs, UsageError, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { executePass, loadLocalConfig } from "../pass.js";

export const explainSpec: CommandSpec = {
  name: "explain",
  summary: "Explain a rule (SEC-001) or a finding from this repository (its 16-character id).",
  usage: "repo-doctor explain <rule-id|rule-slug|finding-id>",
  positionals: 1,
  positionalName: "rule id or finding id",
};

const FINDING_ID = /^[0-9a-f]{16}$/;

export function renderRule(rule: Rule, override: string | undefined): string {
  const lines = [
    `${rule.id}  ${rule.title}`,
    "",
    `  slug        ${rule.slug}`,
    `  category    ${rule.category}`,
    `  severity    ${rule.severity}${rule.agentSensitive === true ? " (raised on agent-authored changes under `agents.profile: strict`)" : ""}`,
    `  confidence  ${rule.confidence}`,
    `  tier        ${rule.tier}`,
    `  cost        ${rule.cost}`,
    `  scope       ${rule.scope}`,
    `  passes      ${rule.passes.join(", ")}`,
    `  needs       ${rule.needs.length === 0 ? "nothing" : rule.needs.join(", ")}`,
    `  configured  ${override ?? "default"}`,
    "",
    `  Catches     ${rule.docs.catches}`,
    `  Fix         ${rule.docs.fix}`,
    "",
    `  docs        https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/Rules.md#${rule.id.toLowerCase()}`,
  ];
  return lines.join("\n");
}

function renderFinding(finding: Finding, rule: Rule | undefined): string {
  const lines = [
    `${finding.id}  ${finding.ruleId}  ${finding.severity}  ${finding.file}:${finding.line}`,
    "",
    `  ${finding.title}`,
    `  Why  ${finding.why}`,
    `  Fix  ${finding.fixHint}`,
  ];
  if (finding.fix !== undefined) lines.push(`  Autofix  ${finding.fix.safety} (${finding.fix.edits.length} edit(s))`);
  if (rule !== undefined) lines.push("", renderRule(rule, undefined));
  return lines.join("\n");
}

export async function explainCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, explainSpec);
  const target = parsed.positionals[0];
  if (target === undefined) throw new UsageError("explain needs a rule id or a finding id.");

  const rule = getRule(target);
  if (rule !== undefined) {
    const root = await repoRoot(ctx.cwd).catch(() => null);
    const override = root === null ? undefined : describeOverride((await loadLocalConfig(root)).config, rule);
    ctx.io.out(renderRule(rule, override));
    return EXIT.ok;
  }

  if (!FINDING_ID.test(target)) {
    throw new UsageError(
      `\`${target.slice(0, 40)}\` is not a rule (SEC-001), a rule slug (secrets/aws-access-key) or a finding id (16 hex characters). Try \`repo-doctor rules\`.`,
    );
  }

  const root = await repoRoot(ctx.cwd);
  const { result } = await executePass(ctx, {
    root,
    files: await scanFiles(root),
    pass: "manual",
    baseline: null,
    online: false,
    allowExec: false,
  });

  const finding = result.findings.find((candidate) => candidate.id === target);
  if (finding === undefined) {
    ctx.io.err(`repo-doctor: no finding with id ${target} in the working tree. Run \`repo-doctor scan\` to see what is there now.`);
    return EXIT.usage;
  }

  ctx.io.out(renderFinding(finding, getRule(finding.ruleId)));
  return EXIT.ok;
}

function describeOverride(config: Config, rule: Rule): string | undefined {
  const exact =
    config.rules[rule.id] ?? config.rules[rule.slug] ?? config.rules[`${rule.id.split("-")[0]}-*`];
  if (exact === undefined) return undefined;
  return exact === "off" ? "off" : JSON.stringify(exact);
}

/** Sorted the way the docs page sorts, so `rules` and `docs/Rules.md` agree. */
export function sortRules(rules: readonly Rule[]): Rule[] {
  return [...rules].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id),
  );
}
