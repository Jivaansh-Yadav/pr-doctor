/**
 * Every rule is proven twice: it fires where its fixtures say it should, and it stays quiet on the
 * quiet fixture that ships with it. This is the test that catches "the rule got quieter".
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RULES, validateFixtures, validateRegistry, getRule } from "../src/index.js";
import { fixtureFiles, fixtureSchema, runFixture } from "../src/fixtures.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "fixtures");

describe("registry", () => {
  it("has no validation problems", () => {
    expect(validateRegistry(RULES)).toEqual([]);
  });

  it("gives every rule at least one fixture", () => {
    expect(validateFixtures(RULES, root)).toEqual([]);
  });

  it("keeps ids stable and looks them up", () => {
    expect(getRule("SEC-001")?.slug).toBe("secrets/aws-access-key");
    expect(getRule("secrets/aws-access-key")?.id).toBe("SEC-001");
    expect(getRule("SEC-999")).toBeUndefined();
  });

  it("rejects a duplicate id and a rule without docs", () => {
    const base = RULES[0]!;
    const problems = validateRegistry([
      base,
      { ...base },
      { ...base, id: "SEC-099", slug: "secrets/x", docs: { catches: "", fix: "" } },
    ]);
    expect(problems.some((problem) => problem.includes("duplicate id"))).toBe(true);
    expect(problems.some((problem) => problem.startsWith("SEC-099"))).toBe(true);
  });
});

describe("fixtures", () => {
  const directories = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const id of directories) {
    const rule = getRule(id);
    const files = fixtureFiles(id, root).filter((file) => file.endsWith(".json"));

    describe(`${id}`, () => {
      it("is a rule in the registry", () => {
        expect(rule).toBeDefined();
      });

      for (const file of files) {
        it(`${file} matches its expectation`, async () => {
          const raw = JSON.parse(readFileSync(join(root, id, file), "utf8")) as unknown;
          const parsed = fixtureSchema.safeParse(raw);
          expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(
            true,
          );
          if (!parsed.success || !rule) return;

          const { findings } = await runFixture(rule, parsed.data);
          const remaining = [...findings];

          for (const expected of parsed.data.expect) {
            const index = remaining.findIndex(
              (finding) =>
                finding.file === expected.file &&
                (expected.line === undefined || finding.line === expected.line) &&
                (expected.severity === undefined || finding.severity === expected.severity) &&
                (expected.confidence === undefined || finding.confidence === expected.confidence),
            );
            expect(
              index,
              `expected ${expected.file}:${expected.line ?? "?"} in ${id}/${file}`,
            ).toBeGreaterThan(-1);
            if (index >= 0) remaining.splice(index, 1);
          }

          expect(remaining.map((finding) => `${finding.file}:${finding.line}`)).toEqual([]);
        });
      }
    });
  }
});
