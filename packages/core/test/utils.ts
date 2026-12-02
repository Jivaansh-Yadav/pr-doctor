import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { AnalyzerContext, DiffFile } from "../src/types.js";
import { defaultConfig } from "../src/config.js";
import { parsePatch } from "../src/diff.js";

const here = dirname(fileURLToPath(import.meta.url));

export function readFixture(group: string, name: string): string {
  return readFileSync(join(here, "fixtures", group, name), "utf8");
}

/** Build a DiffFile whose added lines are all new (no context), starting at `startLine`. */
export function fileWithLines(path: string, lines: string[], startLine = 1): DiffFile {
  const header = `@@ -1,${lines.length} +${startLine},${lines.length} @@`;
  const patch = [header, ...lines.map((line) => `+${line}`)].join("\n");
  return parsePatch(path, "modified", patch);
}

export function contextWith(
  files: DiffFile[],
  overrides: Partial<AnalyzerContext> = {},
): AnalyzerContext {
  return { files, config: defaultConfig(), ...overrides };
}

/** Minimal unsigned JWT with the given payload — enough for role detection in tests. */
export function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.c2lnbmF0dXJl`;
}
