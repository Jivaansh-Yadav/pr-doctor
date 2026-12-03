/**
 * TST — the pack that watches the tests themselves.
 *
 * Five ways to make a red suite look green without changing what the code does: delete the test,
 * skip it, drop the assertion, lower the coverage gate, and turn off the checker that noticed. Each
 * case here is one of those, plus the quiet case that proves the rule does not fire on honest work.
 */

import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  parseConfig,
  parsePatch,
  type Config,
  type DiffFile,
  type Pass,
} from "@repo-doctor/core";
import { contextWith, fileWithLines, runSelected, type RuleTestContext } from "./utils.js";

type Case = Omit<RuleTestContext, "config"> & { config?: Config };

function run(ids: readonly string[], testCase: Case, pass: Pass = "pr") {
  return runSelected(ids, contextWith(testCase.files as DiffFile[], testCase), pass);
}

function patch(path: string, body: string): DiffFile {
  return parsePatch(path, "modified", body);
}

function configOf(yaml: readonly string[]): Config {
  return parseConfig(["version: 2", ...yaml, ""].join("\n")).config;
}

describe("TST-001 deleted tests", () => {
  it("reports a deleted test file as high in high confidence", async () => {
    const { findings } = await run(["TST-001"], {
      files: [parsePatch("src/cart.test.ts", "removed")],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      file: "src/cart.test.ts",
      line: 1,
      severity: "high",
      confidence: "high",
      title: "Test file deleted",
    });
  });

  it("counts declarations on both sides and reports the net loss", async () => {
    const { findings } = await run(["TST-001"], {
      files: [
        patch(
          "src/cart.test.ts",
          [
            "@@ -10,9 +10,5 @@",
            ' describe("cart", () => {',
            '-  it("adds", () => {});',
            '-  it("removes", () => {});',
            '-  it("clears", () => {});',
            '   it("totals", () => {});',
            '+  it("totals again", () => {});',
            " });",
          ].join("\n"),
        ),
      ],
    });
    expect(findings).toHaveLength(1);
    // Three removed, one added: the change is "two tests gone", not "the file changed".
    expect(findings[0]?.title).toBe("2 tests removed");
    expect(findings[0]?.confidence).toBe("medium");
  });

  it("stays quiet when the tests are replaced one for one", async () => {
    const { findings } = await run(["TST-001"], {
      files: [
        patch(
          "src/cart.test.ts",
          ["@@ -4,2 +4,2 @@", '-it("adds", () => {});', '+it("adds an item", () => {});'].join(
            "\n",
          ),
        ),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("ignores a deleted file that is not a test", async () => {
    const { findings } = await run(["TST-001"], {
      files: [parsePatch("src/cart.ts", "removed")],
    });
    expect(findings).toEqual([]);
  });

  it("runs in the commit pass, where a deleted test is still a deleted test", async () => {
    const { findings } = await run(
      ["TST-001"],
      { files: [parsePatch("src/cart.test.ts", "removed")] },
      "commit",
    );
    expect(findings).toHaveLength(1);
  });
});

describe("TST-002 skipped and focused tests", () => {
  it("reports a committed .only as high", async () => {
    const { findings } = await run(["TST-002"], {
      files: [fileWithLines("src/cart.test.ts", ['it.only("adds", () => {});'])],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: "high",
      confidence: "high",
      title: "Test focused to run alone",
    });
  });

  it("knows more than one flavour of skipped", async () => {
    const cases = [
      ['xit("adds", () => {});', "src/cart.test.ts"],
      ['describe.skip("cart", () => {});', "src/cart.test.ts"],
      ['@pytest.mark.skip(reason="flaky")', "tests/test_cart.py"],
      ["#[ignore]", "src/cart.rs"],
      ["@Disabled", "src/CartTest.java"],
      ['t.Skip("flaky")', "cart_test.go"],
    ] as const;

    for (const [line, path] of cases) {
      const { findings } = await run(["TST-002"], { files: [fileWithLines(path, [line])] });
      expect(findings, `${path}: ${line}`).toHaveLength(1);
      expect(findings[0]?.title).toBe("Test skipped");
    }
  });

  it("says nothing about skips that were already there", async () => {
    const { findings } = await run(["TST-002"], {
      files: [
        patch(
          "src/cart.test.ts",
          ["@@ -4,2 +4,2 @@", '-it.skip("adds", () => {});', '+it("adds", () => {});'].join("\n"),
        ),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("ignores test-shaped prose outside a test file", async () => {
    const { findings } = await run(["TST-002"], {
      files: [fileWithLines("docs/testing.md", ["Never commit `.skip` or `.only`."])],
    });
    expect(findings).toEqual([]);
  });

  it("treats Java, Kotlin and Go test files as test files", async () => {
    for (const path of ["src/CartTest.java", "src/CartTest.kt", "cart_test.go"]) {
      expect(path).toMatch(/Test\.[a-z]+$|_test\.go$/);
    }
    const { findings } = await run(["TST-002"], {
      files: [fileWithLines("cart_test.go", ['t.Skip("flaky")'])],
    });
    expect(findings).toHaveLength(1);
  });
});

describe("TST-003 removed assertions", () => {
  it("reports a deleted expect as medium", async () => {
    const { findings } = await run(["TST-003"], {
      files: [
        patch(
          "src/cart.test.ts",
          [
            "@@ -20,3 +20,3 @@",
            "   const cart = new Cart();",
            "-  expect(cart.total()).toBe(10);",
            " });",
          ].join("\n"),
        ),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: "medium",
      confidence: "medium",
      title: "1 assertion removed",
    });
  });

  it("counts python assertions too", async () => {
    const { findings } = await run(["TST-003"], {
      files: [
        patch(
          "tests/test_cart.py",
          [
            "@@ -8,4 +8,2 @@",
            " def test_total():",
            "-    assert cart.total() == 10",
            "-    self.assertEqual(cart.count(), 1)",
            "+    cart.total()",
          ].join("\n"),
        ),
      ],
    });
    expect(findings[0]?.title).toBe("2 assertions removed");
  });

  it("stays quiet when an assertion is rewritten rather than dropped", async () => {
    const { findings } = await run(["TST-003"], {
      files: [
        patch(
          "src/cart.test.ts",
          [
            "@@ -20,2 +20,2 @@",
            "-  expect(cart.total()).toBe(9);",
            "+  expect(cart.total()).toBe(10);",
          ].join("\n"),
        ),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("leaves a deleted test file to TST-001", async () => {
    const { findings } = await run(["TST-003"], {
      files: [parsePatch("src/cart.test.ts", "removed")],
    });
    expect(findings).toEqual([]);
  });
});

describe("TST-004 lowered coverage", () => {
  it("reports a lowered threshold with both numbers", async () => {
    const { findings } = await run(["TST-004"], {
      files: [
        patch(
          "jest.config.js",
          [
            "@@ -5,4 +5,4 @@",
            "   global: {",
            "-      lines: 80,",
            "+      lines: 60,",
            "   },",
          ].join("\n"),
        ),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "high", confidence: "high" });
    expect(findings[0]?.title).toBe("Coverage threshold lowered: lines 80 → 60");
  });

  it("knows the pytest and workflow spellings", async () => {
    const pyproject = await run(["TST-004"], {
      files: [
        patch(
          "pyproject.toml",
          [
            "@@ -12,2 +12,2 @@",
            '-addopts = "--cov-fail-under=80"',
            '+addopts = "--cov-fail-under=70"',
          ].join("\n"),
        ),
      ],
    });
    expect(pyproject.findings).toHaveLength(1);

    const workflow = await run(["TST-004"], {
      files: [
        patch(
          ".github/workflows/ci.yml",
          [
            "@@ -20,2 +20,2 @@",
            "-        pytest --cov-fail-under=90",
            "+        pytest --cov-fail-under=50",
          ].join("\n"),
        ),
      ],
    });
    expect(workflow.findings).toHaveLength(1);
  });

  it("is happy when the gate goes up", async () => {
    const { findings } = await run(["TST-004"], {
      files: [
        patch(
          "jest.config.js",
          ["@@ -5,2 +5,2 @@", "-      lines: 60,", "+      lines: 90,"].join("\n"),
        ),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("only reads files that could hold a gate", async () => {
    const { findings } = await run(["TST-004"], {
      files: [
        patch("src/report.ts", ["@@ -1,2 +1,2 @@", "-  lines: 80,", "+  lines: 60,"].join("\n")),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("compares a key with itself, not with a neighbour", async () => {
    const { findings } = await run(["TST-004"], {
      files: [
        patch(
          "jest.config.js",
          [
            "@@ -5,5 +5,5 @@",
            "   global: {",
            "-      lines: 80,",
            "-      branches: 40,",
            "+      lines: 90,",
            "+      branches: 35,",
            "   },",
          ].join("\n"),
        ),
      ],
    });
    // `branches` fell, `lines` rose: the rule reports the one that fell, by name.
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toBe("Coverage threshold lowered: branches 40 → 35");
  });
});

describe("TST-005 relaxed strictness", () => {
  it("reports strict mode being switched off in tsconfig", async () => {
    const { findings } = await run(["TST-005"], {
      files: [
        patch(
          "tsconfig.json",
          ["@@ -4,2 +4,2 @@", '-    "strict": true,', '+    "strict": false,'].join("\n"),
        ),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: "medium",
      confidence: "high",
      title: "TypeScript strict mode disabled",
    });
  });

  it("recognises each relaxation it documents", async () => {
    const cases = [
      ['+    "strictNullChecks": false,', "Null checks disabled"],
      ['+    "noImplicitAny": false,', "Implicit any allowed"],
      ['+    "skipLibCheck": true,', "Library type checking skipped"],
      ['+    "noUnusedLocals": false,', "Unused code checks disabled"],
      ['+    rules: { "no-console": "off" },', "Lint rule relaxed"],
      ['+    "no-explicit-any": "warn",', "Lint rule relaxed"],
    ] as const;

    for (const [line, title] of cases) {
      const { findings } = await run(["TST-005"], {
        files: [patch("tsconfig.json", ["@@ -4,1 +4,2 @@", line].join("\n"))],
      });
      expect(findings, line).toHaveLength(1);
      expect(findings[0]?.title).toBe(title);
    }
  });

  it("is quiet when a project tightens a setting", async () => {
    const { findings } = await run(["TST-005"], {
      files: [
        patch(
          "tsconfig.json",
          ["@@ -4,2 +4,2 @@", '-    "strict": false,', '+    "strict": true,'].join("\n"),
        ),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("does not read a compiler setting out of an ordinary source file", async () => {
    const { findings } = await run(["TST-005"], {
      files: [fileWithLines("webpack.config.ts", ['  "strict": false,'])],
    });
    expect(findings).toEqual([]);
  });

  it("reports a batch of suppressions, which is a decision rather than an exception", async () => {
    const three = await run(["TST-005"], {
      files: [fileWithLines("src/index.ts", ["// @ts-ignore", "// @ts-ignore", "// @ts-ignore"])],
    });
    expect(three.findings).toEqual([]);

    const four = await run(["TST-005"], {
      files: [
        fileWithLines("src/index.ts", [
          "// @ts-ignore",
          "// @ts-expect-error",
          "// eslint-disable-next-line",
          "// @ts-nocheck",
        ]),
      ],
    });
    expect(four.findings).toHaveLength(1);
    expect(four.findings[0]?.title).toBe("4 suppressions added to one file");
    expect(four.findings[0]?.confidence).toBe("medium");
  });

  it("can be switched off like any other rule", async () => {
    const { findings } = await run(["TST-005"], {
      files: [fileWithLines("tsconfig.json", ['  "strict": false,'])],
      config: configOf(["rules:", "  TST-005: off"]),
    });
    expect(findings).toEqual([]);
    expect(defaultConfig().rules["TST-005"]).toBeUndefined();
  });
});
