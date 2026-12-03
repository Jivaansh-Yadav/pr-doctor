/**
 * Reading both sides of a change.
 *
 * Every other pack reads the added lines, because the added lines are the change. The test pack
 * needs the other side as well: "one assertion removed and none added" is a statement about a
 * subtraction, and a diff is the only place the subtracted lines still exist. `DiffFile.patch` is
 * optional (a huge file, a binary, a host that did not send it), so a missing patch means "cannot
 * tell", never "nothing was removed".
 */

import {
  changedFiles,
  isIgnored,
  type AddedLine,
  type DiffFile,
  type RuleContext,
} from "@repo-doctor/core";
import { isCode, isFixture } from "../files.js";

/** Test files, including the three ecosystems whose naming convention is not a directory. */
const TEST_FILE = [
  /(^|\/)(test|tests|__tests__|spec|specs|e2e|cypress|integration)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)test_[^/]+\.py$/,
  /(^|\/)conftest\.py$/,
  /_test\.go$/,
  /(^|\/)[A-Za-z0-9]+(Test|Tests|Spec)\.(kt|java|cs|swift)$/,
];

export function isTestFile(path: string): boolean {
  return TEST_FILE.some((pattern) => pattern.test(path));
}

/** The removed lines of a unified patch, without the `---` file header. */
export function removedLines(patch: string): string[] {
  const lines: string[] = [];
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("--- ") || raw.startsWith("+++ ")) continue;
    if (raw.startsWith("-")) lines.push(raw.slice(1));
  }
  return lines;
}

export interface TestChange {
  path: string;
  status: DiffFile["status"];
  added: AddedLine[];
  removed: string[];
  /** Whether the path is a test. Rules that count test-shaped lines only read the ones that are. */
  isTest: boolean;
}

/**
 * Changed code files with both sides. A file whose patch the host did not send is reported with an
 * empty removed side and `status`, so a deletion is still visible and a count is simply not made.
 *
 * Non-test files are included because some ecosystems put tests inside the source file: a Rust
 * `#[ignore]` sits two lines above the code it disables, in `src/`. Their removed side is left
 * empty, and no patch is fetched for them — counting test-shaped lines outside a test file is a
 * statement this pack cannot make, so it does not read them.
 */
export async function testChanges(ctx: RuleContext): Promise<TestChange[]> {
  const changes: TestChange[] = [];
  for (const file of await changedFiles(ctx.view)) {
    if (isIgnored(file.path, ctx.config.ignore.paths)) continue;
    if (isFixture(file.path) || !isCode(file.path)) continue;
    const isTest = isTestFile(file.path);
    const patch = isTest ? (file.patch ?? (await ctx.view.patch(file.path)) ?? null) : null;
    changes.push({
      path: file.path,
      status: file.status,
      added: file.additions,
      removed: patch === null ? [] : removedLines(patch),
      isTest,
    });
  }
  return changes;
}

/**
 * A line with its string literals removed.
 *
 * A rule about test markers has to survive its own test suite: the file that asserts "this fires on
 * `.skip`" quotes the marker, and the fixture that proves it quotes it again. A quoted marker is
 * data, not a skipped test. Comments are kept — a suppression marker lives in one.
 */
export function withoutStrings(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
}

/**
 * A line with its comments removed, so `// never use it.skip` is not read as a skipped test.
 * A `#` opens a comment in Python and shell; in Rust `#[` opens an attribute, which stays.
 */
export function withoutComments(line: string): string {
  return line
    .replace(/\/\*.*?\*\//g, "")
    .replace(/\/\/.*$/, "")
    .replace(/(^|\s)#(?!\[)(?!!).*$/, "$1");
}

/**
 * Neither: the line as code. For a marker that can only appear as code — `.skip(` is not something
 * a comment runs — both the prose and the quoted examples are noise.
 */
export function withoutLiterals(line: string): string {
  return withoutComments(withoutStrings(line));
}

/** How many of `lines` match any of `patterns`. */
export function countMatches(lines: readonly string[], patterns: readonly RegExp[]): number {
  let total = 0;
  for (const line of lines) {
    if (patterns.some((pattern) => pattern.test(line))) total += 1;
  }
  return total;
}
