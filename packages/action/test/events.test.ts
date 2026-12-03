import { describe, expect, it } from "vitest";
import { commitShaOrNull, decideEvent } from "../src/events.js";

const before = "a".repeat(40);
const after = "b".repeat(40);
const zero = "0".repeat(40);

function push(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ref: "refs/heads/feat/x",
    before,
    after,
    created: false,
    forced: false,
    deleted: false,
    repository: { default_branch: "main" },
    commits: [{ id: after }],
    ...overrides,
  };
}

describe("decideEvent", () => {
  it("maps a push to the commit pass, with the range the push reported", () => {
    const decision = decideEvent("push", push(), "auto");
    expect(decision).toMatchObject({
      kind: "commit",
      before,
      after,
      branch: "feat/x",
      created: false,
      forced: false,
      defaultBranch: "main",
      commits: [after],
    });
  });

  it("maps a pull request to the pr pass", () => {
    expect(decideEvent("pull_request", { pull_request: { number: 12 } }, "auto")).toEqual({
      kind: "pr",
      number: 12,
    });
  });

  it("maps a schedule to the scheduled scan and a manual run to the manual one", () => {
    expect(decideEvent("schedule", {}, "auto")).toEqual({ kind: "scan", pass: "scheduled" });
    expect(decideEvent("workflow_dispatch", {}, "auto")).toEqual({ kind: "scan", pass: "manual" });
  });

  it("treats an all-zero before as a new branch, which has no previous commit", () => {
    const decision = decideEvent("push", push({ before: zero, created: true }), "auto");
    expect(decision).toMatchObject({ kind: "commit", before: null, created: true });
  });

  it("skips a branch deletion: there is nothing left to review", () => {
    const decision = decideEvent("push", push({ after: zero, deleted: true }), "auto");
    expect(decision.kind).toBe("skip");
    if (decision.kind === "skip") expect(decision.reason).toContain("deleted");
  });

  it("skips a tag push", () => {
    const decision = decideEvent("push", push({ ref: "refs/tags/v1.2.0" }), "auto");
    expect(decision.kind).toBe("skip");
    if (decision.kind === "skip") expect(decision.reason).toContain("tag");
  });

  it("skips an event nothing maps to, and says which", () => {
    const decision = decideEvent("issues", {}, "auto");
    expect(decision.kind).toBe("skip");
    if (decision.kind === "skip") expect(decision.reason).toContain("issues");
  });

  it("skips when the payload cannot be read, instead of failing the job", () => {
    expect(decideEvent("push", null, "auto").kind).toBe("skip");
    expect(decideEvent("push", { ref: 42 }, "auto").kind).toBe("skip");
  });

  it("lets an explicit pass override the event", () => {
    expect(decideEvent("schedule", {}, "commit").kind).toBe("skip");
    expect(decideEvent("push", push(), "commit").kind).toBe("commit");
    expect(decideEvent("pull_request", { pull_request: { number: 3 } }, "scheduled")).toEqual({
      kind: "scan",
      pass: "scheduled",
    });
    expect(decideEvent("pull_request", { pull_request: { number: 3 } }, "manual")).toEqual({
      kind: "scan",
      pass: "manual",
    });
  });

  it("refuses pass: commit on an event that is not a push", () => {
    const decision = decideEvent("pull_request", { pull_request: { number: 3 } }, "commit");
    expect(decision.kind).toBe("skip");
    if (decision.kind === "skip") expect(decision.reason).toContain("push");
  });

  it("refuses pass: pr without a pull request number", () => {
    expect(decideEvent("push", push(), "pr").kind).toBe("skip");
  });

  it("reports a renamed branch as it was pushed", () => {
    const decision = decideEvent("push", push({ ref: "refs/heads/deep/name/with/slashes" }), "auto");
    expect(decision).toMatchObject({ kind: "commit", branch: "deep/name/with/slashes" });
  });

  it("keeps the commit list in the order the payload gave it", () => {
    const decision = decideEvent(
      "push",
      push({ commits: [{ id: "1".repeat(40) }, { id: "2".repeat(40) }] }),
      "auto",
    );
    expect(decision).toMatchObject({ kind: "commit", commits: ["1".repeat(40), "2".repeat(40)] });
  });
});

describe("commitShaOrNull", () => {
  it("accepts a 40-character sha and rejects anything else", () => {
    expect(commitShaOrNull(after)).toBe(after);
    expect(commitShaOrNull("abc")).toBeNull();
    expect(commitShaOrNull("../../../etc/passwd")).toBeNull();
  });

  it("skips a push whose head is not a sha, rather than building a request from it", () => {
    expect(decideEvent("push", push({ after: "HEAD" }), "auto").kind).toBe("skip");
  });
});
