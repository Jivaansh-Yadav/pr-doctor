/**
 * The registry: one list of rules, checked at import time in tests and in CI. A rule that is
 * missing metadata, reuses an id or forgets its docs fails here rather than in someone's CI run
 * three months from now.
 */

import type { Category, Pass, Rule } from "@repo-doctor/core";
import { CATEGORIES, PASSES, selectRules as select, SEVERITIES } from "@repo-doctor/core";
import { SEC_RULES } from "./sec/index.js";
import { SBA_RULES } from "./sba/index.js";
import { DEP_RULES } from "./dep/index.js";
import { AIR_RULES } from "./air/index.js";
import { AGT_RULES } from "./agt/index.js";
import { TST_RULES } from "./tst/index.js";
import { VER_RULES } from "./ver/index.js";
import { CIC_RULES } from "./cic/index.js";
import { DOC_RULES } from "./containers/index.js";

/** Every rule the product ships. Order is irrelevant: the framework sorts findings. */
export const RULES: readonly Rule[] = [
  ...SEC_RULES,
  ...SBA_RULES,
  ...DEP_RULES,
  ...AIR_RULES,
  ...AGT_RULES,
  ...TST_RULES,
  ...VER_RULES,
  ...CIC_RULES,
  ...DOC_RULES,
];

const ID_SHAPE = /^[A-Z]{3}-\d{3}$/;
const SLUG_SHAPE = /^[a-z][a-z0-9-]*\/[a-z0-9-]+$/;

/**
 * Everything that can be checked without touching the filesystem. The fixture check needs a
 * directory, so it lives in `fixtures.ts` and runs in the same test file.
 */
export function validateRegistry(rules: readonly Rule[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const slugs = new Set<string>();

  for (const rule of rules) {
    if (!ID_SHAPE.test(rule.id)) problems.push(`${rule.id}: id must look like SEC-001`);
    if (!SLUG_SHAPE.test(rule.slug))
      problems.push(`${rule.id}: slug must look like secrets/aws-access-key`);
    if (ids.has(rule.id)) problems.push(`${rule.id}: duplicate id`);
    if (slugs.has(rule.slug)) problems.push(`${rule.id}: duplicate slug ${rule.slug}`);
    ids.add(rule.id);
    slugs.add(rule.slug);

    if (rule.passes.length === 0) problems.push(`${rule.id}: declares no passes`);
    for (const pass of rule.passes) {
      if (!PASSES.includes(pass)) problems.push(`${rule.id}: unknown pass ${pass}`);
    }
    if (!CATEGORIES.includes(rule.category))
      problems.push(`${rule.id}: unknown category ${rule.category}`);
    if (!SEVERITIES.includes(rule.severity))
      problems.push(`${rule.id}: unknown severity ${rule.severity}`);
    if (!rule.title.trim()) problems.push(`${rule.id}: empty title`);
    if (!rule.docs.catches.trim()) problems.push(`${rule.id}: empty docs.catches`);
    if (!rule.docs.fix.trim()) problems.push(`${rule.id}: empty docs.fix`);
    if (rule.tier < 1 || rule.tier > 3) problems.push(`${rule.id}: tier must be 1, 2 or 3`);
    // `docs.catches` is a phrase that completes "Catches …", so a full stop belongs nowhere in it.
    if (/\.$/.test(rule.docs.catches))
      problems.push(`${rule.id}: docs.catches must not end with a period`);
  }

  return problems;
}

export function getRule(idOrSlug: string): Rule | undefined {
  return RULES.find((rule) => rule.id === idOrSlug || rule.slug === idOrSlug);
}

/** Rule ids for a family prefix (`SEC`), used by config globs and the docs page. */
export function rulesInFamily(family: string): Rule[] {
  return RULES.filter((rule) => rule.id.startsWith(`${family}-`));
}

export function countByCategory(): Array<{ category: Category; count: number }> {
  return CATEGORIES.map((category) => ({
    category,
    count: RULES.filter((rule) => rule.category === category).length,
  })).filter((entry) => entry.count > 0);
}

export function countByPass(): Array<{ pass: Pass; count: number }> {
  return PASSES.map((pass) => ({
    pass,
    count: RULES.filter((rule) => rule.passes.includes(pass)).length,
  }));
}

/** The same selection the framework performs, bound to this registry. */
export function selectRules(options: Parameters<typeof select>[1]): Rule[] {
  return select(RULES, options);
}

export { SEC_RULES, SBA_RULES, DEP_RULES, AIR_RULES, AGT_RULES, TST_RULES, VER_RULES };
