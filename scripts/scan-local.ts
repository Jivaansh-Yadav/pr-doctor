/**
 * Dogfood the full scan on itself, locally, without dispatching a workflow run.
 *
 *   pnpm scan:local
 *
 * The scheduled pass reads every tracked file instead of a diff, which is the one pass whose
 * findings only ever appear in CI: a comment that says "unchanged code", a private key template
 * that ships a placeholder, a test asserting on a credential-shaped literal. All three were found
 * by the first scheduled run of this repository's own workflow, one run at a time.
 *
 * It reads the same `.repo-doctor.yml` the hosted scan reads and builds the same view, over the
 * same file list (tracked files only — the Action checks out exactly that).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, parseBaselineOrNull, runPass, score } from "../packages/core/src/index.js";
import { fsView, scanFiles } from "../packages/node/src/index.js";
import { RULES } from "../packages/rules/src/index.js";

const root = process.cwd();

const read = async (path: string): Promise<string | null> => {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
};

const parsed = await loadConfig(read);
const baseline = parseBaselineOrNull(await read(parsed.config.baseline));
const scan = await scanFiles(root, { includeUntracked: false });
const view = await fsView({ root, files: scan, allowExec: false });

const result = await runPass({
  pass: "scheduled",
  view: view.view,
  config: parsed.config,
  rules: RULES,
  // No OSV or LLM client here, exactly like `self:review`: those rules note the absence and stay quiet.
  clients: {},
  baseline,
});

console.log(`${scan.length} files, score ${score(result.fresh)}, ${result.fresh.length} findings`);
for (const finding of result.fresh) {
  console.log(
    `${finding.severity.padEnd(8)} ${finding.ruleId.padEnd(8)} ${finding.file}:${finding.line ?? "?"}`,
  );
}
for (const note of view.notes) console.log(`note: ${note}`);

process.exitCode = result.fresh.length === 0 ? 0 : 1;
