/**
 * The rule catalogue, generated from the registry by `pnpm rules:docs`.
 *
 * The dashboard never hard-codes a rule's advice: a prescription says what the rule's own docs say,
 * so the page and `docs/Rules.md` cannot drift apart.
 */

import raw from "./rules.generated.json";

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface RuleMeta {
  id: string;
  slug: string;
  title: string;
  category: string;
  severity: Severity;
  confidence: "high" | "medium" | "low";
  tier: number;
  catches: string;
  fix: string;
}

export interface CategoryMeta {
  id: string;
  label: string;
  rules: number;
}

const catalogue = raw as { version: number; categories: CategoryMeta[]; rules: RuleMeta[] };

export const RULES: readonly RuleMeta[] = catalogue.rules;
export const CATEGORIES: readonly CategoryMeta[] = catalogue.categories;

export const RULE_BY_ID: ReadonlyMap<string, RuleMeta> = new Map(RULES.map((rule) => [rule.id, rule]));

export const CATEGORY_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  CATEGORIES.map((category) => [category.id, category.label]),
);

/**
 * One line per panel: what the test is actually measuring, in words a reader who is not an engineer
 * can follow. Editing this list is a product decision, not a generated fact.
 */
export const CATEGORY_BLURB: Readonly<Record<string, string>> = {
  secrets: "Keys, tokens and private material that ended up in the repository",
  "agent-safety": "What an AI agent working in this repository can be tricked into doing",
  "test-integrity": "Tests that pass without proving anything",
  verify: "Whether the build, the types and the tests actually ran",
  web: "Injection, transport and browser-side exposure",
  nextjs: "Server and client boundary mistakes",
  workers: "Edge runtime, bindings and queue handling",
  supabase: "Row-level security, policies and database grants",
  android: "Manifest, storage and WebView exposure on Android",
  python: "Deserialisation, shell paths and unsafe defaults in Python",
  dependencies: "Known-vulnerable, abandoned and unpinned packages",
  cicd: "Workflow permissions, mutable refs and script injection",
  containers: "Image, build and compose hardening",
  bugs: "Crash, race and correctness patterns",
  llm: "Prompt handling and how much the model's output is trusted",
  env: "Configuration that leaks, drifts or is committed",
  hygiene: "Files and settings that should never be committed",
};

export function categoryLabel(category: string): string {
  return CATEGORY_LABEL[category] ?? category;
}

export function categoryBlurb(category: string): string {
  return CATEGORY_BLURB[category] ?? "";
}

/** Every category that ships at least one rule, in registry order. */
export const ACTIVE_CATEGORIES: readonly CategoryMeta[] = CATEGORIES;
