import { describe, expect, it } from "vitest";
import {
  agentSummary,
  attribute,
  attributeFindings,
  commitTrailers,
  detectAgent,
  parseConfig,
  renderSummary,
  type DiffFile,
  type Finding,
} from "../src/index.js";

const detect = {
  branchPrefixes: ["claude/", "copilot/", "agent/"],
  trailers: ["Co-authored-by: Claude", "Generated with"],
  bots: ["copilot", "copilot-swe-agent", "claude", "dependabot[bot]"],
};

function finding(over: Partial<Finding> = {}): Finding {
  return {
    id: "0123456789abcdef",
    ruleId: "SEC-001",
    category: "secrets",
    severity: "critical",
    confidence: "high",
    file: "src/config.ts",
    line: 3,
    title: "AWS access key committed",
    why: "Anyone with the key can use the account.",
    fixHint: "Revoke the key and read it from the environment.",
    pass: "commit",
    ...over,
  };
}

function file(path: string, lines: readonly number[]): DiffFile {
  return {
    path,
    status: "modified",
    additions: lines.map((line) => ({ line, text: `line ${line}` })),
  };
}

describe("agent detection", () => {
  it("detects a configured branch prefix", () => {
    const verdict = detectAgent({ branch: "claude/fix-login" }, detect);
    expect(verdict.agentAuthored).toBe(true);
    expect(verdict.reasons[0]).toContain("claude/");
  });

  it("detects a bot author and a committer", () => {
    expect(detectAgent({ author: "copilot-swe-agent[bot]" }, detect).agentAuthored).toBe(true);
    expect(detectAgent({ author: "claude" }, detect).reasons[0]).toContain("bot");
    expect(detectAgent({ committer: "dependabot[bot]" }, detect).agentAuthored).toBe(true);
  });

  it("treats any [bot] login as a bot, even an unknown one", () => {
    expect(detectAgent({ author: "some-new-bot[bot]" }, detect).agentAuthored).toBe(true);
    expect(detectAgent({ author: "renovate[bot]" }, undefined).agentAuthored).toBe(true);
  });

  it("detects a trailer in the commit message", () => {
    const verdict = detectAgent(
      { message: "fix: typo\n\nCo-authored-by: Claude <noreply@anthropic.com>" },
      detect,
    );
    expect(verdict.agentAuthored).toBe(true);
    expect(verdict.reasons[0]).toContain("Co-authored-by: Claude");
  });

  it("detects the marker Claude Code writes without a trailer", () => {
    expect(detectAgent({ message: "feat: add button\n\n🤖 Generated with [Claude Code]" }, detect).agentAuthored).toBe(
      true,
    );
  });

  it("leaves a human commit alone", () => {
    const verdict = detectAgent(
      { branch: "fix/login", author: "octocat", committer: "octocat", message: "fix: login redirect" },
      detect,
    );
    expect(verdict).toEqual({ agentAuthored: false, reasons: [] });
  });

  it("uses the configuration it is given, not a built-in list", () => {
    const custom = { branchPrefixes: ["bot/"], trailers: ["Signed-off-by: Hal"], bots: ["hal"] };
    expect(detectAgent({ branch: "claude/x" }, custom).agentAuthored).toBe(false);
    expect(detectAgent({ branch: "bot/x" }, custom).agentAuthored).toBe(true);
    expect(detectAgent({ author: "hal" }, custom).agentAuthored).toBe(true);
  });

  it("records every signal that matched", () => {
    const verdict = detectAgent(
      { branch: "agent/thing", author: "claude[bot]", message: "Co-authored-by: Claude" },
      detect,
    );
    expect(verdict.reasons).toHaveLength(3);
  });

  it("summarizes for a report", () => {
    expect(agentSummary({ agentAuthored: false, reasons: [] })).toBeNull();
    expect(agentSummary(detectAgent({ branch: "agent/x" }, detect))).toContain("agent-authored commit");
  });

  it("reads trailers without mistaking a sentence for one", () => {
    expect(commitTrailers("fix: thing\n\nCo-authored-by: Claude <n@a.com>")).toEqual([
      "Co-authored-by: Claude <n@a.com>",
    ]);
    expect(commitTrailers("note: this is prose, not a trailer\nbecause it has no blank line")).toEqual([]);
  });
});

describe("attribution", () => {
  const first = { sha: "aaa1111", files: [file("src/config.ts", [1, 2, 3])] };
  const second = { sha: "bbb2222", files: [file("src/config.ts", [3, 4])] };

  it("attributes to the earliest commit that added the line", () => {
    expect(attribute(finding({ line: 3 }), [first, second])).toEqual({ sha: "aaa1111", match: "line" });
  });

  it("attributes a later line to the later commit", () => {
    expect(attribute(finding({ line: 4 }), [first, second])).toEqual({ sha: "bbb2222", match: "line" });
  });

  it("falls back to the commit that touched the path when the line moved", () => {
    expect(attribute(finding({ line: 99 }), [first, second])).toEqual({ sha: "aaa1111", match: "file" });
  });

  it("returns null when no commit touched the file", () => {
    expect(attribute(finding({ file: "src/other.ts" }), [first, second])).toBeNull();
  });

  it("keeps an attribution a rule already made", () => {
    const attributed = attributeFindings([finding({ introducedIn: "ccc3333" })], [first]);
    expect(attributed[0]?.introducedIn).toBe("ccc3333");
  });

  it("maps every finding without dropping any", () => {
    const result = attributeFindings([finding({ line: 1 }), finding({ file: "nope.ts" })], [first]);
    expect(result).toHaveLength(2);
    expect(result[0]?.introducedIn).toBe("aaa1111");
    expect(result[1]?.introducedIn).toBeUndefined();
  });
});

describe("commit settings", () => {
  it("defaults to reporting criticals and one check per push", () => {
    const { config } = parseConfig("");
    expect(config.passes.commit.perCommitChecks).toBe(false);
    expect(config.passes.commit.criticalCommitComment).toBe(true);
    expect(config.passes.commit.criticalIssue).toBe(true);
  });

  it("reads the commit reporting options", () => {
    const { config, warnings } = parseConfig(
      ["version: 2", "passes:", "  commit:", "    perCommitChecks: true", "    criticalIssue: false"].join("\n"),
    );
    expect(warnings).toEqual([]);
    expect(config.passes.commit.perCommitChecks).toBe(true);
    expect(config.passes.commit.criticalCommitComment).toBe(true);
    expect(config.passes.commit.criticalIssue).toBe(false);
  });

  it("keeps the pull request pass free of the commit reporting options", () => {
    const { config } = parseConfig(["version: 2", "passes:", "  pr:", "    perCommitChecks: true"].join("\n"));
    expect("perCommitChecks" in config.passes.pr).toBe(false);
  });
});

describe("commit summary", () => {
  it("names the commit that introduced a finding", () => {
    const summary = renderSummary({
      score: 60,
      findings: [finding({ introducedIn: "abc1234def" })],
      notes: [],
      failOn: "critical",
      conclusion: "failure",
      showCommits: true,
    });
    expect(summary).toContain("commit `abc1234`");
  });

  it("leaves the commit out of a pull request summary", () => {
    const summary = renderSummary({
      score: 60,
      findings: [finding({ introducedIn: "abc1234def" })],
      notes: [],
      failOn: "critical",
      conclusion: "failure",
    });
    expect(summary).not.toContain("commit `abc1234`");
  });
});
