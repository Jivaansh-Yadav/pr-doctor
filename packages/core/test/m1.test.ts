import { describe, expect, it } from "vitest";
import { collectAddedLines, parsePatch } from "../src/diff.js";
import { isIgnored } from "../src/globs.js";
import { findingId, isFindingId } from "../src/id.js";
import { defaultConfig, parseConfig, parseConfigObject } from "../src/config.js";

describe("collectAddedLines", () => {
  it("tracks the new-file line number across multiple hunks", () => {
    const patch = [
      "@@ -1,3 +1,4 @@",
      " const a = 1;",
      "+const secret = 2;",
      " const b = 3;",
      "@@ -10,2 +11,3 @@",
      " unchanged();",
      "+added();",
      "+addedToo();",
    ].join("\n");

    expect(collectAddedLines(patch)).toEqual([
      { line: 2, text: "const secret = 2;" },
      { line: 12, text: "added();" },
      { line: 13, text: "addedToo();" },
    ]);
  });

  it("does not advance the line counter on deleted lines", () => {
    const patch = ["@@ -1,4 +1,3 @@", " keep();", "-gone();", "-alsoGone();", "+newOne();"].join("\n");
    expect(collectAddedLines(patch)).toEqual([{ line: 2, text: "newOne();" }]);
  });

  it("handles a brand new file", () => {
    const patch = ["@@ -0,0 +1,3 @@", "+one", "+two", "+three"].join("\n");
    expect(collectAddedLines(patch).map((l) => l.line)).toEqual([1, 2, 3]);
  });

  it("ignores the no-newline marker and stops at trailing garbage", () => {
    const patch = ["@@ -1,1 +1,2 @@", " same", "+added", "\\ No newline at end of file", ""].join("\n");
    expect(collectAddedLines(patch)).toEqual([{ line: 2, text: "added" }]);
  });

  it("returns nothing for an empty or missing patch", () => {
    expect(collectAddedLines("")).toEqual([]);
    expect(collectAddedLines(undefined)).toEqual([]);
  });

  it("ignores +++/--- file headers before the first hunk", () => {
    const patch = ["--- a/x.ts", "+++ b/x.ts", "@@ -1 +1,2 @@", " keep", "+added"].join("\n");
    expect(collectAddedLines(patch)).toEqual([{ line: 2, text: "added" }]);
  });

  it("handles CRLF patches", () => {
    const patch = "@@ -1 +1,2 @@\r\n keep\r\n+added\r\n";
    expect(collectAddedLines(patch)).toEqual([{ line: 2, text: "added" }]);
  });
});

describe("parsePatch", () => {
  it("normalizes unknown statuses to modified and keeps the patch", () => {
    const file = parsePatch("src/a.ts", "changed", "@@ -1 +1,2 @@\n a\n+b");
    expect(file).toEqual({
      path: "src/a.ts",
      status: "modified",
      additions: [{ line: 2, text: "b" }],
      patch: "@@ -1 +1,2 @@\n a\n+b",
    });
  });

  it("keeps renamed and removed files", () => {
    expect(parsePatch("a.ts", "renamed").status).toBe("renamed");
    expect(parsePatch("a.ts", "removed").status).toBe("removed");
  });
});

describe("isIgnored", () => {
  it("matches globstar, star and question mark", () => {
    expect(isIgnored("src/generated/schema.ts", ["src/**/schema.ts"])).toBe(true);
    expect(isIgnored("src/a/b/c.ts", ["src/**"])).toBe(true);
    expect(isIgnored("docs/readme.md", ["*.md"])).toBe(true);
    expect(isIgnored("src/a.ts", ["src/?.ts"])).toBe(true);
    expect(isIgnored("src/tool.ts", ["src/?.ts"])).toBe(false);
    expect(isIgnored("test/a.ts", ["src/**"])).toBe(false);
  });

  it("treats a directory pattern as everything below it", () => {
    expect(isIgnored("vendor/lib/x.js", ["vendor/"])).toBe(true);
  });

  it("ignores blank patterns", () => {
    expect(isIgnored("a.ts", ["", "   "])).toBe(false);
  });
});

describe("findingId", () => {
  it("is stable for the same input", async () => {
    const line = `const k = "${["AKIA", "ABCDEFGHIJKLMNOP"].join("")}";`;
    const a = await findingId("secrets/aws", "src/a.ts", line);
    const b = await findingId("secrets/aws", "src/a.ts", line);
    expect(a).toBe(b);
    expect(isFindingId(a)).toBe(true);
  });

  it("ignores whitespace-only changes", async () => {
    const a = await findingId("secrets/aws", "src/a.ts", 'const  k = "X";');
    const b = await findingId("secrets/aws", "src/a.ts", '  const k = "X";   ');
    expect(a).toBe(b);
  });

  it("changes when the rule, file or text changes", async () => {
    const base = await findingId("r", "a.ts", "line");
    expect(await findingId("r2", "a.ts", "line")).not.toBe(base);
    expect(await findingId("r", "b.ts", "line")).not.toBe(base);
    expect(await findingId("r", "a.ts", "line2")).not.toBe(base);
  });

  it("rejects malformed ids", () => {
    expect(isFindingId("not-an-id")).toBe(false);
    expect(isFindingId("0123456789abcdef")).toBe(true);
  });
});

describe("parseConfig", () => {
  it("returns defaults when the file is missing or empty", () => {
    expect(parseConfig(null)).toEqual({ config: defaultConfig(), warnings: [] });
    expect(parseConfig("")).toEqual({ config: defaultConfig(), warnings: [] });
  });

  it("merges a valid version 2 config over the defaults", () => {
    const { config, warnings } = parseConfig(
      [
        "version: 2",
        "preset: strict",
        "ignore:",
        '  paths: ["docs/**"]',
        "passes:",
        "  pr:",
        "    failOn: high",
        "rules:",
        "  SEC-001: off",
        "  SBA-001:",
        "    options:",
        "      publicTables: [profiles]",
      ].join("\n"),
    );

    expect(warnings).toEqual([]);
    expect(config.preset).toBe("strict");
    expect(config.passes.pr.failOn).toBe("high");
    expect(config.ignore.paths).toEqual(["docs/**"]);
    expect(config.rules["SEC-001"]).toBe("off");
    expect(config.rules["SBA-001"]).toEqual({ options: { publicTables: ["profiles"] } });
  });

  it("falls back per field and explains why", () => {
    const { config, warnings } = parseConfigObject({
      version: 2,
      passes: { pr: { failOn: "sometimes", minConfidence: "certain" } },
      ignore: { paths: "docs/**" },
      verify: { timeoutSec: 0 },
    });

    expect(config.passes.pr.failOn).toBe("critical");
    expect(config.passes.pr.minConfidence).toBe("medium");
    expect(config.ignore.paths).toEqual([]);
    expect(config.verify.timeoutSec).toBe(600);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("passes.pr.failOn"),
        expect.stringContaining("passes.pr.minConfidence"),
        expect.stringContaining("ignore.paths"),
        expect.stringContaining("verify.timeoutSec"),
      ]),
    );
  });

  it("warns about unknown keys without dropping the known ones", () => {
    const { config, warnings } = parseConfigObject({
      version: 2,
      ignores: ["typo"],
      surprise: true,
    });

    expect(config.version).toBe(2);
    expect(warnings.some((w) => w.includes("surprise"))).toBe(true);
    expect(warnings.some((w) => w.includes("ignores"))).toBe(true);
  });

  it("survives invalid YAML and non-mapping YAML", () => {
    expect(parseConfig("failOn: [unclosed").warnings[0]).toContain("could not be parsed");
    expect(parseConfig("- just\n- a list").warnings[0]).toContain("expected a YAML mapping");
  });

  it("rejects a rule override that is neither off nor an object", () => {
    const { config, warnings } = parseConfigObject({ version: 2, rules: { "SEC-001": "sometimes" } });
    expect(config.rules["SEC-001"]).toBeUndefined();
    expect(warnings.join("\n")).toContain("rules.SEC-001");
  });
});
