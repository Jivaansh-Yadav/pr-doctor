/**
 * Dogfood repo-doctor on itself, locally, without opening a pull request.
 *
 *   pnpm self:review            # review this branch against main
 *   pnpm self:review origin/main
 *
 * It reads the same `.repo-doctor.yml` the hosted review reads, builds the same view from the same
 * diff, and runs the `pr` pass over it. The exit code is 1 when a finding reaches `failOn`, so a
 * false positive shows up here instead of in a red check on a pull request.
 *
 * Two deliberate differences from the hosted pass: the config is read from the working tree rather
 * than the base ref (that is the point — you are checking the config you are about to commit), and
 * no OSV or LLM client is configured, so `DEP-001` and `AIR-001` report a note and stay quiet.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  failOnFor,
  memoryView,
  parseConfig,
  runRules,
  SEVERITY_RANK,
  type DiffFile,
} from "../packages/core/src/index.js";
import { RULES } from "../packages/rules/src/index.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const base = process.argv[2] ?? "main";

function gitDiff(): DiffFile[] {
  const diff = execFileSync("git", ["diff", "--no-color", "-U3", `${base}...HEAD`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

  const files: DiffFile[] = [];
  for (const chunk of diff.split(/^diff --git /m).slice(1)) {
    const header = /a\/(\S+) b\/(\S+)/.exec(chunk);
    const path = header?.[2];
    if (!path) continue;
    const status = /^new file mode/m.test(chunk)
      ? "added"
      : /^deleted file mode/m.test(chunk)
        ? "removed"
        : "modified";
    const hunks = chunk.search(/^@@/m);
    files.push({ path, status, additions: [], ...(hunks === -1 ? {} : { patch: chunk.slice(hunks) }) });
  }
  return files;
}

async function main(): Promise<void> {
  const files = gitDiff();
  if (files.length === 0) {
    console.log(`No changes between ${base} and HEAD.`);
    return;
  }

  const config = parseConfig(readFileSync(`${root}/.repo-doctor.yml`, "utf8")).config;
  const result = await runRules({
    pass: "pr",
    view: memoryView(files),
    config,
    rules: RULES,
    clients: {},
  });

  const ordered = result.findings;
  for (const finding of ordered) {
    console.log(`${finding.severity.padEnd(8)} ${finding.ruleId.padEnd(8)} ${finding.file}:${finding.line}`);
    console.log(`         ${finding.title}`);
  }
  for (const note of result.notes) console.log(`note: ${note}`);

  const limit = SEVERITY_RANK[failOnFor(config, "pr")];
  const failing = ordered.filter((finding) => SEVERITY_RANK[finding.severity] <= limit);
  console.log(
    `\n${files.length} changed files · ${ordered.length} findings · ${failing.length} at or above failOn`,
  );
  if (failing.length > 0) process.exitCode = 1;
}

void main();
