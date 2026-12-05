/**
 * Generates `docs/Rules.md` from the registry.
 *
 *   pnpm rules:docs          write the file
 *   pnpm rules:docs --check  fail when the file on disk is stale
 *
 * The docs are a projection of the code, not a second place to maintain the same facts: a rule that
 * exists but is missing from the page — or a page that promises a rule that was deleted — fails CI.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CATEGORIES, PASSES, type Rule } from "../packages/core/src/index.js";
import { RULES, countByCategory } from "../packages/rules/src/index.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = `${root}docs/Rules.md`;
/**
 * The dashboard needs the same metadata the docs use: a prescription that says "rotate the key"
 * should come from the rule that raised the finding, not from a second copy of the same sentence.
 * The catalogue is generated next to the page and checked by the same `--check`.
 */
const catalogueTarget = `${root}apps/dashboard/src/rules.generated.json`;

const CATEGORY_TITLE: Record<string, string> = {
  secrets: "Secrets",
  "agent-safety": "Agent safety",
  "test-integrity": "Test integrity",
  verify: "Verify",
  web: "Web",
  nextjs: "Next.js",
  workers: "Workers",
  supabase: "Supabase and database",
  android: "Android",
  python: "Python",
  dependencies: "Dependencies and supply chain",
  cicd: "CI/CD",
  containers: "Containers",
  bugs: "Bug patterns",
  llm: "LLM integration",
  env: "Environment and configuration",
  hygiene: "Repository hygiene",
};

function normalize(text: string): string {
  return text.trim().replace(/\.$/, "").toLowerCase();
}

/**
 * Canonical order, so a rule that lists `scheduled` before `pr` does not reorder a column and turn
 * a one-line change into a whole-table diff.
 */
function passes(rule: Rule): string {
  const known = PASSES.filter((pass) => rule.passes.includes(pass));
  const extra = rule.passes.filter((pass) => !PASSES.includes(pass));
  return [...known, ...extra].join(", ");
}

function table(rules: readonly Rule[]): string[] {
  const lines = [
    "| Rule | What it catches | Severity | Passes | Cost | Tier |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const rule of rules) {
    lines.push(
      `| [\`${rule.id}\`](#${rule.id.toLowerCase()}) | ${rule.title} | ${rule.severity} | ${passes(rule)} | ${rule.cost} | ${rule.tier} |`,
    );
  }
  return lines;
}

function detail(rule: Rule): string[] {
  const lines = [
    `<a id="${rule.id.toLowerCase()}"></a>`,
    "",
    `### ${rule.id} · ${rule.title}`,
    "",
    `- **Id:** \`${rule.id}\` · **alias:** \`${rule.slug}\` (accepted for one release in output and config)`,
    `- **Severity:** ${rule.severity} · **confidence:** ${rule.confidence}`,
    `- **Passes:** ${passes(rule)} · **scope:** ${rule.scope} · **cost:** ${rule.cost} · **tier:** ${rule.tier}`,
    ...(rule.needs.length > 0 ? [`- **Needs:** ${rule.needs.join(", ")}`] : []),
    "",
    // A "catches" line that repeats the title teaches nothing, so it is left out.
    ...(normalize(rule.docs.catches) === normalize(rule.title)
      ? []
      : [`**Catches:** ${rule.docs.catches}.`, ""]),
    `**Fix:** ${rule.docs.fix}`,
    "",
  ];
  return lines;
}

function render(): string {
  const lines: string[] = [
    "# Rules",
    "",
    "Every rule has a permanent id (`SEC-001`, `AGT-007`) that never changes meaning. The old slug",
    "(`secrets/aws-access-key`) is printed next to it for one release so existing configs and saved",
    "links keep working; both spellings are accepted in `.repo-doctor.yml`.",
    "",
    "A finding carries the rule id, its severity and confidence, the file and line, one sentence of",
    "`why`, one concrete `fixHint`, and often a suggested replacement. Its `id` is a fingerprint of",
    "the rule, the path and the line text — never the line number — so a finding keeps its id when",
    "the code moves, and `/repodoctor ignore <id>` keeps suppressing the right thing.",
    "",
    "| Severity   | Score penalty | Annotation level |",
    "| ---------- | ------------- | ---------------- |",
    "| `critical` | 25            | `failure`        |",
    "| `high`     | 10            | `failure`        |",
    "| `medium`   | 3             | `warning`        |",
    "| `low`      | 1             | `notice`         |",
    "| `info`     | 0             | `notice`         |",
    "",
    "A rule can be switched off by id, by family (`SEC-*`) or by its old slug, and a pass keeps its",
    "own confidence floor; [Configuration](Configuration.md) lists every field.",
    "",
    "---",
    "",
    "## Rules",
    "",
    ...table(RULES),
    "",
    "---",
    "",
  ];

  for (const category of CATEGORIES) {
    const rules = RULES.filter((rule) => rule.category === category);
    if (rules.length === 0) continue;
    lines.push(`## ${CATEGORY_TITLE[category] ?? category}`, "");
    for (const rule of rules) lines.push(...detail(rule));
    lines.push("---", "");
  }

  lines.push("## Coverage", "", "| Category | Rules |", "| --- | --- |");
  for (const entry of countByCategory()) {
    lines.push(`| ${CATEGORY_TITLE[entry.category] ?? entry.category} | ${entry.count} |`);
  }
  lines.push(`| **total** | **${RULES.length}** |`, "");

  return lines.join("\n");
}

const content = render();

/** Deterministic: sorted by id, no timestamp, so the check is a byte comparison. */
function renderCatalogue(): string {
  const rules = [...RULES]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((rule) => ({
      id: rule.id,
      slug: rule.slug,
      title: rule.title,
      category: rule.category,
      severity: rule.severity,
      confidence: rule.confidence,
      tier: rule.tier,
      catches: rule.docs.catches,
      fix: rule.docs.fix,
    }));

  const categories = CATEGORIES.filter((category) => rules.some((rule) => rule.category === category)).map(
    (category) => ({
      id: category,
      label: CATEGORY_TITLE[category] ?? category,
      rules: rules.filter((rule) => rule.category === category).length,
    }),
  );

  return `${JSON.stringify({ version: 1, categories, rules }, null, 2)}\n`;
}

const catalogue = renderCatalogue();
const check = process.argv.includes("--check");

if (check) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    console.error("docs/Rules.md is missing. Run `pnpm rules:docs`.");
    process.exit(1);
  }
  if (current !== content) {
    console.error("docs/Rules.md is stale. Run `pnpm rules:docs` and commit the result.");
    process.exit(1);
  }
  let currentCatalogue = "";
  try {
    currentCatalogue = readFileSync(catalogueTarget, "utf8");
  } catch {
    console.error("apps/dashboard/src/rules.generated.json is missing. Run `pnpm rules:docs`.");
    process.exit(1);
  }
  if (currentCatalogue !== catalogue) {
    console.error("apps/dashboard/src/rules.generated.json is stale. Run `pnpm rules:docs` and commit the result.");
    process.exit(1);
  }
  console.log(`docs/Rules.md and the dashboard catalogue are current (${RULES.length} rules).`);
} else {
  writeFileSync(target, content);
  writeFileSync(catalogueTarget, catalogue);
  console.log(`wrote docs/Rules.md and the dashboard catalogue (${RULES.length} rules)`);
}
