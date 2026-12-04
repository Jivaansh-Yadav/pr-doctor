/**
 * Shared helpers for the rule packs. Small on purpose: each rule reads the changed files, skips
 * what the config told it to skip, and gets out of the way.
 *
 * Moved out of `agt/` in M23, when the test-integrity pack needed the same questions — is this a
 * test file, is this prose, is this a fixture — and a second copy would have been the beginning of
 * two answers to the same question.
 */

import { changedFiles, isIgnored, type AddedLine, type RuleContext } from "@repo-doctor/core";

export interface ScannedFile {
  path: string;
  lines: AddedLine[];
}

/** Files of the change with their added lines, already filtered by `ignore.paths`. */
export async function filesToScan(
  ctx: RuleContext,
  keep: (path: string) => boolean = () => true,
): Promise<ScannedFile[]> {
  const files: ScannedFile[] = [];
  for (const file of await changedFiles(ctx.view)) {
    if (isIgnored(file.path, ctx.config.ignore.paths)) continue;
    if (!keep(file.path)) continue;
    files.push({ path: file.path, lines: file.additions });
  }
  return files;
}

/**
 * The whole file from a change that created it: every line is an addition, starting at line 1.
 * A modified file returns `null`, because the additions are not the file.
 */
export function wholeFileFromAdditions(lines: readonly AddedLine[]): string | null {
  if (lines.length === 0) return null;
  const sorted = [...lines].sort((left, right) => left.line - right.line);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === undefined || last === undefined) return null;
  if (first.line !== 1 || last.line !== sorted.length) return null;
  return sorted.map((line) => line.text).join("\n");
}

export function baseName(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? path : path.slice(index + 1);
}

export function extensionOf(path: string): string {
  const name = baseName(path);
  const index = name.lastIndexOf(".");
  return index <= 0 ? "" : name.slice(index).toLowerCase();
}

/** Prose and data: a sentence about a hazard is not the hazard. */
const PROSE = new Set([".md", ".mdx", ".markdown", ".rst", ".txt", ".adoc"]);
const DATA = new Set([".json", ".jsonc", ".lock", ".snap", ".csv", ".tsv", ".map", ".svg"]);

export function isProse(path: string): boolean {
  return PROSE.has(extensionOf(path));
}

export function isData(path: string): boolean {
  return DATA.has(extensionOf(path)) || baseName(path) === "package-lock.json";
}

/** Source code, config and scripts: everything that runs, plus the files that tell CI what to run. */
const CODE = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".scala",
  ".cs",
  ".php",
  ".swift",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".m",
  ".mm",
  ".lua",
  ".pl",
  ".r",
  ".sql",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".bat",
  ".cmd",
  ".yml",
  ".yaml",
  ".toml",
  ".tf",
  ".gradle",
  ".groovy",
  ".dart",
  ".ex",
  ".exs",
  ".vue",
  ".svelte",
  ".astro",
]);

const CODE_NAMES = new Set([
  "Dockerfile",
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Procfile",
  "Jenkinsfile",
  "Rakefile",
  "Gemfile",
  "Justfile",
  "justfile",
  "Taskfile",
  "Brewfile",
]);

export function isCode(path: string): boolean {
  return CODE.has(extensionOf(path)) || CODE_NAMES.has(baseName(path));
}

/** Test fixtures and snapshots describe code; they are not the code under review. */
/**
 * A test file. A test suite quotes the dangerous line on purpose — that is what it is for — so a
 * rule that reads for hazards gains nothing from it and costs a false positive on every project
 * that tests its own parser.
 */
const TEST_DIR = /(^|\/)(test|tests|__tests__|spec|specs|e2e)\//;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

export function isTest(path: string): boolean {
  return TEST_DIR.test(path) || TEST_FILE.test(path);
}

export function isFixture(path: string): boolean {
  return /(^|\/)(fixtures?|__fixtures__|__snapshots__|testdata|bench\/cases)\//.test(path);
}

/** Comment prefixes this rule set understands, in the order they are tried. */
const COMMENT_MARKERS = ["<!--", "//", "/*", "#", "--"];

/** The comment body of a line, or `null` when the marker is not at the start of the line. */
export function commentBody(text: string): string | null {
  const trimmed = text.trim();
  for (const marker of COMMENT_MARKERS) {
    if (trimmed.startsWith(marker)) return trimmed.slice(marker.length).trim();
  }
  return null;
}
