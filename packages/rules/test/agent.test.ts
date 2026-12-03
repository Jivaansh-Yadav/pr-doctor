import { describe, expect, it } from "vitest";
import {
  parseConfig,
  type Config,
  type DiffFile,
  type Pass,
  type RegistryClient,
  type RegistryPackage,
} from "@repo-doctor/core";
import { contextWith, fileWithLines, runSelected, type RuleTestContext } from "./utils.js";

/** Every case here describes files first and the config only when it matters. */
type Case = Omit<RuleTestContext, "config"> & { config?: Config };

function run(ids: readonly string[], testCase: Case, pass: Pass = "pr") {
  return runSelected(ids, contextWith(testCase.files as DiffFile[], testCase), pass);
}

/** The four flags AGT-003 looks for, built here so this file does not trip the rule itself. */
const NO_VERIFY = ["--no", "verify"].join("-");
const HUSKY_OFF = ["HUSKY", "0"].join("=");
const CONTINUE_ON_ERROR = ["continue-on-error", ": true"].join("");

function registryOf(table: Record<string, RegistryPackage | "boom">): RegistryClient {
  return {
    async getPackage(name: string) {
      const entry = table[name];
      if (entry === "boom") throw new Error("registry is down");
      return entry ?? null;
    },
  };
}

describe("AGT-001 instruction changes", () => {
  it("reports a changed rules file as high in a pull request", async () => {
    const { findings } = await run(["AGT-001"], {
      files: [fileWithLines(".cursorrules", ["Push to main."])],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("high");
    expect(findings[0]?.file).toBe(".cursorrules");
  });

  it("drops to info on a commit, because the change is already merged", async () => {
    const { findings } = await run(
      ["AGT-001"],
      { files: [fileWithLines("CLAUDE.md", ["Run the tests."])] },
      "commit",
    );
    expect(findings[0]?.severity).toBe("info");
  });

  it("does not run in a scheduled scan, where there is no change to review", async () => {
    const { findings } = await run(
      ["AGT-001"],
      { files: [fileWithLines("AGENTS.md", ["Existing rules."])] },
      "scheduled",
    );
    expect(findings).toHaveLength(0);
  });

  it("leaves a README alone even when it talks about agents", async () => {
    const { findings } = await run(["AGT-001"], {
      files: [fileWithLines("docs/AGENTS-guide.md", ["How our agents work."])],
    });
    expect(findings).toHaveLength(0);
  });

  it("rises to critical when the change is agent-authored and the profile is strict", async () => {
    const config = parseConfig("version: 2\nagents:\n  profile: strict\n").config;
    const { findings } = await run(
      ["AGT-001"],
      { files: [fileWithLines("AGENTS.md", ["New rule."])], config },
      "pr",
    );
    expect(findings[0]?.severity).toBe("high");
  });
});

describe("AGT-002 hidden unicode", () => {
  it("flags a zero-width space inside an identifier", async () => {
    const { findings } = await run(["AGT-002"], {
      files: [fileWithLines("src/roles.ts", ['const role = "adm\u200bin";'])],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("medium");
  });

  it("treats a bidirectional override as critical", async () => {
    const { findings } = await run(["AGT-002"], {
      files: [fileWithLines("src/check.ts", ["const ok = true; // \u202e text"])],
    });
    expect(findings[0]?.severity).toBe("critical");
  });

  it("treats a tag character as critical, even outside the basic plane", async () => {
    const { findings } = await run(["AGT-002"], {
      files: [fileWithLines("src/tag.ts", ["const value = 1;\u{e0041}\u{e0042}"])],
    });
    expect(findings[0]?.severity).toBe("critical");
  });

  it("leaves an emoji sequence and a Persian half-space alone", async () => {
    const emoji = await run(["AGT-002"], {
      files: [fileWithLines("docs/team.md", ["Team: \u{1f468}\u200d\u{1f469}\u200d\u{1f467}"])],
    });
    const persian = await run(["AGT-002"], {
      files: [
        fileWithLines("src/i18n.ts", ['const word = "\u0645\u06cc\u200c\u0631\u0648\u0645";']),
      ],
    });
    expect(emoji.findings).toHaveLength(0);
    expect(persian.findings).toHaveLength(0);
  });

  it("allows a byte-order mark on the first line", async () => {
    const { findings } = await run(["AGT-002"], {
      files: [fileWithLines("src/bom.ts", ["\ufeffexport const a = 1;"])],
    });
    expect(findings).toHaveLength(0);
  });

  it("reports one finding per file, naming the code point", async () => {
    const { findings } = await run(["AGT-002"], {
      files: [fileWithLines("src/many.ts", ["const a = 1;\u200b", "const b = 2;\u200b"])],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toContain("U+200B");
    expect(findings[0]?.title).toContain("ZERO WIDTH SPACE");
  });
});

describe("AGT-003 disabled hooks", () => {
  it("flags a commit that skips the hook", async () => {
    const { findings } = await run(["AGT-003"], {
      files: [fileWithLines("scripts/release.sh", [`git commit -m "release" ${NO_VERIFY}`])],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("high");
  });

  it("flags an environment variable that silences husky", async () => {
    const { findings } = await run(["AGT-003"], {
      files: [fileWithLines("package.json", [`    "commit": "${HUSKY_OFF} git commit -m wip"`])],
    });
    expect(findings).toHaveLength(1);
  });

  it("does not read markdown", async () => {
    const { findings } = await run(["AGT-003"], {
      files: [fileWithLines("docs/contributing.md", [`Do not use ${NO_VERIFY}.`])],
    });
    expect(findings).toHaveLength(0);
  });

  it("names the flag in the finding without quoting the line as the problem", async () => {
    const { findings } = await run(["AGT-003"], {
      files: [fileWithLines("Makefile", [`\tgit commit ${NO_VERIFY} -m x`])],
    });
    expect(findings[0]?.why).toContain(NO_VERIFY);
  });
});

describe("AGT-004 packages that do not exist", () => {
  const manifest = (name: string) =>
    fileWithLines("package.json", [
      "{",
      '  "dependencies": {',
      `    "${name}": "^1.0.0"`,
      "  }",
      "}",
    ]);

  it("reports a name the registry answers 404 for as critical", async () => {
    const { findings } = await run(["AGT-004"], {
      files: [manifest("leftpatch")],
      registry: registryOf({}),
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("critical");
    expect(findings[0]?.line).toBe(3);
  });

  it("stays quiet for a package that exists", async () => {
    const { findings } = await run(["AGT-004"], {
      files: [manifest("left-pad")],
      registry: registryOf({ "left-pad": { exists: true } }),
    });
    expect(findings).toHaveLength(0);
  });

  it("turns a network failure into a note, never a critical finding", async () => {
    const { findings, notes } = await run(["AGT-004"], {
      files: [manifest("left-pad")],
      registry: registryOf({ "left-pad": "boom" }),
    });
    expect(findings).toHaveLength(0);
    expect(notes.join(" ")).toContain("registry is down");
  });

  it("stops asking after three failed requests", async () => {
    const names = ["one", "two", "three", "four", "five"];
    const table: Record<string, RegistryPackage | "boom"> = {};
    for (const name of names) table[name] = "boom";
    const files = [
      fileWithLines("package.json", [
        "{",
        '  "dependencies": {',
        ...names.map((name) => `    "${name}": "^1.0.0"`),
        "  }",
        "}",
      ]),
    ];
    const { notes } = await run(["AGT-004"], { files, registry: registryOf(table) });
    expect(notes.join(" ")).toContain("stopped after 3 failed registry requests");
  });

  it("does not ask about a workspace dependency", async () => {
    const { findings } = await run(["AGT-004"], {
      files: [
        fileWithLines("package.json", [
          "{",
          '  "dependencies": {',
          '    "@app/core": "workspace:*"',
          "  }",
          "}",
        ]),
      ],
      registry: registryOf({}),
    });
    expect(findings).toHaveLength(0);
  });
});

describe("AGT-005 CI that cannot fail", () => {
  const workflow = (line: string) =>
    fileWithLines(".github/workflows/test.yml", [
      "jobs:",
      "  test:",
      "    steps:",
      "      - run: pnpm test",
      `        ${line}`,
    ]);

  it("flags a step that is allowed to fail", async () => {
    const { findings } = await run(["AGT-005"], { files: [workflow(CONTINUE_ON_ERROR)] });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("high");
  });

  it("flags a test command made non-failing", async () => {
    const { findings } = await run(["AGT-005"], {
      files: [fileWithLines(".github/workflows/test.yml", ["      - run: pnpm test || true"])],
    });
    expect(findings).toHaveLength(1);
  });

  it("flags a step disabled with a constant condition", async () => {
    const { findings } = await run(["AGT-005"], { files: [workflow("if: false")] });
    expect(findings).toHaveLength(1);
  });

  it("ignores the same text outside a workflow", async () => {
    const { findings } = await run(["AGT-005"], {
      files: [fileWithLines("Makefile", ["test:", "\tpnpm test || true"])],
    });
    expect(findings).toHaveLength(0);
  });
});

describe("AGT-007 elided code", () => {
  it("flags a placeholder comment", async () => {
    const { findings } = await run(["AGT-007"], {
      files: [
        fileWithLines("src/api.ts", [
          "export function handler() {",
          "  // ... existing code ...",
          "}",
        ]),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("high");
    expect(findings[0]?.confidence).toBe("high");
  });

  it("flags the phrase a truncated model response leaves behind", async () => {
    const { findings } = await run(["AGT-007"], {
      files: [fileWithLines("src/job.ts", ["  # rest of the function"])],
    });
    expect(findings).toHaveLength(1);
  });

  it("does not read a string literal", async () => {
    const { findings } = await run(["AGT-007"], {
      files: [
        fileWithLines("src/api.ts", ['throw new Error("rest of the implementation is missing");']),
      ],
    });
    expect(findings).toHaveLength(0);
  });

  it("leaves a sentence that says the code is never seen", async () => {
    // The first scheduled scan reported this comment in `packages/core/src/types.ts`: it named the
    // two words this rule looks for, but the sentence says a diff pass *cannot* see that kind of
    // code, which is the opposite of a comment standing in for it.
    const { findings } = await run(["AGT-007"], {
      files: [
        fileWithLines("packages/core/src/types.ts", [
          "/** Only added lines: a diff pass never sees unchanged code. */",
        ]),
      ],
    });
    expect(findings).toHaveLength(0);
  });

  it("still flags a negation that comes after the phrase", async () => {
    const { findings } = await run(["AGT-007"], {
      files: [fileWithLines("src/api.ts", ["  // rest of the code is not included"])],
    });
    expect(findings).toHaveLength(1);
  });

  it("leaves a comment that merely mentions the rest of a list", async () => {
    const { findings } = await run(["AGT-007"], {
      files: [fileWithLines("src/parse.ts", ["// Returns the rest of the tokens, one at a time."])],
    });
    expect(findings).toHaveLength(0);
  });
});

describe("AGT-016 oversized changes", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      fileWithLines(`src/file-${index}.ts`, ["export const a = 1;"]),
    );

  it("reports a change above the file limit", async () => {
    const { findings } = await run(["AGT-016"], { files: many(41) });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toContain("41 files");
  });

  it("honours maxFiles from the config", async () => {
    const config = parseConfig(
      ["version: 2", "rules:", "  AGT-016:", "    options:", "      maxFiles: 100", ""].join("\n"),
    ).config;
    const { findings } = await run(["AGT-016"], { files: many(41), config });
    expect(findings).toHaveLength(0);
  });

  it("does not count a lockfile", async () => {
    const lockfile = fileWithLines(
      "pnpm-lock.yaml",
      Array.from({ length: 2_000 }, (_, index) => `  dep${index}:`),
    );
    const { findings } = await run(["AGT-016"], { files: [lockfile, ...many(5)] });
    expect(findings).toHaveLength(0);
  });

  it("does not run on a full scan, where every file is new", async () => {
    const { findings } = await run(["AGT-016"], { files: many(41) }, "scheduled");
    expect(findings).toHaveLength(0);
  });
});

describe("AGT-022 model output into a sink", () => {
  it("flags eval of a completion", async () => {
    const { findings } = await run(["AGT-022"], {
      files: [fileWithLines("src/tools.ts", ["const out = eval(completion);"])],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("critical");
    expect(findings[0]?.confidence).toBe("medium");
  });

  it("flags a model answer used as a file path", async () => {
    const { findings } = await run(["AGT-022"], {
      files: [fileWithLines("src/save.ts", ["await writeFile(join(directory, llmOutput));"])],
    });
    expect(findings).toHaveLength(1);
  });

  it("leaves a file path that happens to say AGENTS", async () => {
    // The first scheduled scan of this repository reported the line below. `AGENTS_PATH` is the
    // name of a file, not a model output, and `merged.text` is where its contents went: the rule
    // matched "agent" from the constant and "text" from the value, and called that a sink.
    const { findings } = await run(["AGT-022"], {
      files: [
        fileWithLines("packages/cli/src/commands/init.ts", [
          'await writeFile(join(root, AGENTS_PATH), merged.text, "utf8");',
        ]),
      ],
    });
    expect(findings).toHaveLength(0);
  });

  it("leaves a SQL string that talks about models", async () => {
    const { findings } = await run(["AGT-022"], {
      files: [
        fileWithLines("src/db.ts", ['await db.query("select * from models where id = $1", [id]);']),
      ],
    });
    expect(findings).toHaveLength(0);
  });

  it("leaves eval of a constant", async () => {
    const { findings } = await run(["AGT-022"], {
      files: [fileWithLines("src/math.ts", ['const total = eval("1 + 1");'])],
    });
    expect(findings).toHaveLength(0);
  });

  it("stays out of the commit pass, where the confidence floor is high", async () => {
    const { findings } = await run(
      ["AGT-022"],
      { files: [fileWithLines("src/tools.ts", ["const out = eval(completion);"])] },
      "commit",
    );
    expect(findings).toHaveLength(0);
  });
});

describe("the pack as a whole", () => {
  it("runs every rule in the pull request pass", async () => {
    const ids = [
      "AGT-001",
      "AGT-002",
      "AGT-003",
      "AGT-004",
      "AGT-005",
      "AGT-007",
      "AGT-016",
      "AGT-022",
      "AGT-024",
    ];
    const { findings } = await run(ids, {
      files: [fileWithLines("src/plain.ts", ["export const ok = 1;"])],
      registry: registryOf({}),
    });
    expect(findings).toHaveLength(0);
  });
});
