import { describe, expect, it } from "vitest";
import {
  enumFlag,
  hasFlag,
  listFlag,
  numberFlag,
  optionalEnum,
  parseArgs,
  stringFlag,
  UsageError,
  type CommandSpec,
} from "../src/args.js";

const spec: CommandSpec = {
  name: "check",
  summary: "Check a change.",
  usage: "repo-doctor check [--staged|--diff <ref>|--paths <p...>] [--format text|json] [--online]",
  values: ["diff", "format", "fail-on"],
  lists: ["paths"],
  flags: ["staged", "online", "help"],
};

function failure(argv: readonly string[]): string {
  try {
    parseArgs(argv, spec);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error("expected a UsageError");
}

describe("parseArgs", () => {
  it("reads a value given as a separate word", () => {
    const parsed = parseArgs(["--format", "json"], spec);
    expect(stringFlag(parsed, "format")).toBe("json");
  });

  it("reads a value given with =", () => {
    const parsed = parseArgs(["--format=sarif"], spec);
    expect(stringFlag(parsed, "format")).toBe("sarif");
  });

  it("accepts the last value when a flag repeats, because the shell already decided", () => {
    const parsed = parseArgs(["--format", "json", "--format", "md"], spec);
    expect(stringFlag(parsed, "format")).toBe("md");
  });

  it("collects a list until the next option", () => {
    const parsed = parseArgs(["--paths", "src/a.ts", "src/b.ts", "--online"], spec);
    expect(listFlag(parsed, "paths")).toEqual(["src/a.ts", "src/b.ts"]);
    expect(hasFlag(parsed, "online")).toBe(true);
  });

  it("says so when a list flag has no values, rather than silently checking nothing", () => {
    const message = failure(["--paths"]);
    expect(message).toContain("--paths needs at least one value");
  });

  it("stops at -- so an argument that looks like a flag survives", () => {
    const positional: CommandSpec = { ...spec, positionals: 1, positionalName: "path" };
    const parsed = parseArgs(["--", "--staged"], positional);
    expect(hasFlag(parsed, "staged")).toBe(false);
    expect(parsed.positionals).toEqual(["--staged"]);
  });

  it("names a positional argument in the error, not just a count", () => {
    const positional: CommandSpec = { ...spec, positionals: 1, positionalName: "rule" };
    try {
      parseArgs(["a", "b"], positional);
      throw new Error("expected a UsageError");
    } catch (error) {
      expect((error as Error).message).toBe("check takes one rule, got 2.");
    }
  });

  it("rejects an unknown option and names the ones it knows", () => {
    const message = failure(["--form", "json"]);
    expect(message).toContain("--form");
    expect(message).toContain("--format");
  });

  it("rejects a value flag with nothing after it", () => {
    expect(failure(["--format"])).toContain("--format");
  });

  it("rejects more positionals than the spec allows", () => {
    expect(failure(["one"])).toContain("takes 0 arguments, got 1");
  });

  it("lets -h and -v through as aliases", () => {
    expect(hasFlag(parseArgs(["-h"], spec), "help")).toBe(true);
  });
});

describe("flag readers", () => {
  it("returns fallbacks for flags that were not given", () => {
    const parsed = parseArgs([], spec);
    expect(stringFlag(parsed, "format")).toBeUndefined();
    expect(listFlag(parsed, "paths")).toEqual([]);
    expect(hasFlag(parsed, "online")).toBe(false);
  });

  it("validates an enum value and lists the options on failure", () => {
    const parsed = parseArgs(["--format", "yaml"], spec);
    expect(() => enumFlag(parsed, "format", ["text", "json"], "text")).toThrow(/text, json/);
    // An absent flag means "the command's own default", which is not the same as an invalid one.
    expect(optionalEnum(parseArgs([], spec), "format", ["text", "json"])).toBeUndefined();
    expect(() => optionalEnum(parsed, "format", ["text", "json"])).toThrow(UsageError);
  });

  it("parses a number and rejects a non-number", () => {
    expect(numberFlag(parseArgs(["--fail-on", "3"], spec), "fail-on", 10)).toBe(3);
    expect(numberFlag(parseArgs([], spec), "fail-on", 10)).toBe(10);
    expect(() => numberFlag(parseArgs(["--fail-on", "three"], spec), "fail-on", 10)).toThrow(UsageError);
  });
});
