import { describe, expect, it } from "vitest";
import { parseWorkflow } from "../src/workflow.js";
import { parseYaml } from "../src/yaml.js";

const WORKFLOW = [
  "name: CI",
  "on:",
  "  push:",
  "    branches: [main]",
  "  pull_request_target:",
  "permissions: write-all",
  "jobs:",
  "  build:",
  "    runs-on: [self-hosted, linux]",
  "    timeout-minutes: 10",
  "    steps:",
  "      - uses: actions/checkout@v7",
  "        with:",
  "          ref: ${{ github.event.pull_request.head.sha }}",
  "      - run: |",
  '          echo "${{ github.event.pull_request.title }}"',
  "          pnpm test",
  "",
].join("\n");

describe("yml reader", () => {
  it("positions keys and values on their real lines", () => {
    const doc = parseYaml(WORKFLOW);
    expect(doc).not.toBeNull();
    // A mapping node starts at its first key, so the line of `jobs:` comes from its entry.
    expect(doc!.entriesAt([]).find((entry) => entry.key === "jobs")?.line).toBe(7);
    const ref = doc!.get(["jobs", "build", "steps", 0, "with", "ref"]);
    expect(doc!.value(ref!).line).toBe(14);
    expect(doc!.value(ref!).text).toBe("${{ github.event.pull_request.head.sha }}");
  });

  it("tells a missing key from one written with no value", () => {
    const doc = parseYaml("jobs:\n  build:\npermissions:\n");
    expect(doc!.has(["permissions"])).toBe(true);
    expect(doc!.value(doc!.get(["permissions"])!).text).toBe("");
    expect(doc!.has(["concurrency"])).toBe(false);
  });

  it("refuses a document it cannot parse instead of guessing", () => {
    expect(parseYaml("jobs: [\n")).toBeNull();
  });
});

describe("workflow reader", () => {
  it("reads triggers, permissions, jobs and steps", () => {
    const workflow = parseWorkflow(WORKFLOW);
    expect(workflow).not.toBeNull();
    expect(workflow!.triggers.map((trigger) => trigger.name)).toEqual([
      "push",
      "pull_request_target",
    ]);
    expect(workflow!.permissions?.all?.text).toBe("write-all");
    expect(workflow!.jobs).toHaveLength(1);
    expect(workflow!.jobs[0]!.id).toBe("build");
    expect(workflow!.jobs[0]!.runsOn?.text).toBe("[self-hosted, linux]");
    expect(workflow!.jobs[0]!.timeout?.value.text).toBe("10");
    expect(workflow!.jobs[0]!.steps).toHaveLength(2);
    expect(workflow!.jobs[0]!.steps[0]!.uses?.text).toBe("actions/checkout@v7");
    expect(workflow!.jobs[0]!.steps[0]!.with[0]?.key).toBe("ref");
  });

  it("keeps a block scalar's line span, which is where an expression hides", () => {
    const workflow = parseWorkflow(WORKFLOW)!;
    const run = workflow.jobs[0]!.steps[1]!.run!;
    expect(run.line).toBe(15);
    expect(run.endLine).toBeGreaterThanOrEqual(16);
    expect(workflow.lines[15]).toContain("github.event.pull_request.title");
  });

  it("accepts every way `on` is written", () => {
    expect(parseWorkflow("on: push\n")!.triggers).toEqual([{ name: "push", line: 1 }]);
    expect(parseWorkflow("on: [push, pull_request]\n")!.triggers.map((t) => t.name)).toEqual([
      "push",
      "pull_request",
    ]);
    expect(parseWorkflow("on:\n  release:\n    types: [published]\n")!.triggers).toEqual([
      { name: "release", line: 2 },
    ]);
  });

  it("reads a reusable workflow call and its secrets mode", () => {
    const workflow = parseWorkflow(
      [
        "jobs:",
        "  call:",
        "    uses: org/repo/.github/workflows/x.yml@v1",
        "    secrets: inherit",
        "",
      ].join("\n"),
    )!;
    expect(workflow.jobs[0]!.uses?.text).toBe("org/repo/.github/workflows/x.yml@v1");
    expect(workflow.jobs[0]!.secrets?.text).toBe("inherit");
  });

  it("reports a workflow with no jobs as empty rather than throwing", () => {
    const workflow = parseWorkflow("name: empty\n")!;
    expect(workflow.jobs).toEqual([]);
    expect(workflow.triggers).toEqual([]);
  });
});
