import { describe, expect, it } from "vitest";
import {
  createIssue,
  ISSUE_LABEL,
  listIssuesByLabel,
  updateIssue,
  upsertIssue,
} from "../src/issues.js";
import { callsTo, fakeGh } from "./fake.js";

const ref = { owner: "acme", repo: "api" };
const MARKER = "<!-- repo-doctor:health";

function issue(number: number, body: string, extra: Record<string, unknown> = {}) {
  return { number, title: `Repo health: ${number}`, body, state: "open", ...extra };
}

describe("listIssuesByLabel", () => {
  it("drops pull requests, which the issues endpoint also returns", async () => {
    const client = fakeGh(() => ({
      data: [issue(1, "hello"), { ...issue(2, "a pr"), pull_request: { url: "x" } }],
    }));

    const issues = await listIssuesByLabel(client, { ...ref, label: ISSUE_LABEL });
    expect(issues.map((item) => item.number)).toEqual([1]);
  });

  it("treats a missing body as empty and a failed request as no issues", async () => {
    const client = fakeGh((_route, _params, index) =>
      index === 0
        ? { data: [{ number: 3, title: "t", state: "open" }] }
        : { status: 500, data: null },
    );

    expect((await listIssuesByLabel(client, { ...ref, label: ISSUE_LABEL }))[0]?.body).toBe("");
    expect(await listIssuesByLabel(client, { ...ref, label: ISSUE_LABEL })).toEqual([]);
  });
});

describe("upsertIssue", () => {
  it("creates the issue when no open one carries the marker", async () => {
    const client = fakeGh((route) => {
      if (route.startsWith("GET")) return { data: [issue(4, "the critical findings issue")] };
      return { data: { number: 9 } };
    });

    const outcome = await upsertIssue(client, {
      ...ref,
      label: ISSUE_LABEL,
      title: "Repo health: 87/100",
      body: `${MARKER} {} -->`,
      needle: MARKER,
    });

    expect(outcome).toEqual({ number: 9, created: true, closed: [] });
    const created = callsTo(client, "POST /repos/{owner}/{repo}/issues");
    expect(created).toHaveLength(1);
    expect(created[0]?.params?.labels).toEqual([ISSUE_LABEL]);
    expect(created[0]?.params?.title).toBe("Repo health: 87/100");
  });

  it("updates the open report instead of opening a second one", async () => {
    const client = fakeGh((route) => {
      if (route.startsWith("GET")) {
        return { data: [issue(11, `${MARKER} {"score":80} -->`)] };
      }
      return { data: { number: 11 } };
    });

    const outcome = await upsertIssue(client, {
      ...ref,
      label: ISSUE_LABEL,
      title: "Repo health: 87/100",
      body: `${MARKER} {"score":90} -->`,
      needle: MARKER,
    });

    expect(outcome).toEqual({ number: 11, created: false, closed: [] });
    expect(callsTo(client, "POST /repos/{owner}/{repo}/issues")).toHaveLength(0);
    const patch = callsTo(client, "PATCH /repos/{owner}/{repo}/issues/{issue_number}");
    expect(patch).toHaveLength(1);
    expect(patch[0]?.params).toMatchObject({
      issue_number: 11,
      title: "Repo health: 87/100",
      body: `${MARKER} {"score":90} -->`,
    });
  });

  it("keeps the oldest report and closes the copies", async () => {
    const client = fakeGh((route) => {
      if (route.startsWith("GET")) {
        return { data: [issue(21, MARKER), issue(12, MARKER), issue(7, "unrelated")] };
      }
      return { data: { number: 12 } };
    });

    const outcome = await upsertIssue(client, {
      ...ref,
      label: ISSUE_LABEL,
      title: "Repo health: 87/100",
      body: MARKER,
      needle: MARKER,
    });

    expect(outcome).toEqual({ number: 12, created: false, closed: [21] });
    const closed = callsTo(client, "PATCH /repos/{owner}/{repo}/issues/{issue_number}").find(
      (call) => call.params?.state === "closed",
    );
    expect(closed?.params?.issue_number).toBe(21);
  });

  it("reports a failed create rather than pretending it worked", async () => {
    const client = fakeGh((route) =>
      route.startsWith("POST") ? { status: 403, data: {} } : { data: [] },
    );

    const outcome = await upsertIssue(client, {
      ...ref,
      label: ISSUE_LABEL,
      title: "t",
      body: MARKER,
      needle: MARKER,
    });
    expect(outcome.number).toBeNull();
    expect(outcome.created).toBe(true);
  });
});

describe("issue writes", () => {
  it("sends the fields it was given and nothing else", async () => {
    const client = fakeGh(() => ({ data: { number: 5 } }));

    expect(await createIssue(client, { ...ref, title: "t", body: "b", labels: ["x"] })).toBe(5);
    expect(await updateIssue(client, { ...ref, issueNumber: 5, state: "closed" })).toBe(true);

    const patch = callsTo(client, "PATCH")[0]?.params ?? {};
    expect(Object.keys(patch).sort()).toEqual(["issue_number", "owner", "repo", "state"]);
  });
});
