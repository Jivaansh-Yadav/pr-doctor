import { describe, expect, it } from "vitest";
import { fakeGh } from "../../../packages/github/test/fake.js";
import { memoryStore } from "../src/store.js";
import { recordReview } from "../src/metrics.js";
import { reviewPullRequest } from "../src/review.js";
import type { ReviewJob } from "../src/jobs.js";

const job: ReviewJob = {
  installationId: 7,
  repositoryId: 42,
  owner: "acme",
  repo: "shop",
  pullNumber: 12,
  trigger: "opened",
  deliveryId: "delivery-1",
};

function sink() {
  const points: Array<{ blobs?: string[]; doubles?: number[]; indexes?: string[] }> = [];
  return { points, sink: { writeDataPoint: (point: (typeof points)[number]) => void points.push(point) } };
}

/** A pull request touching one file with a committed AWS key. */
function pipelineGh(key = ["AKIA", "IOSFODNN7EXAMPLE"].join("")) {
  return fakeGh((route) => {
    if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}") {
      return {
        data: {
          title: "Add config",
          draft: false,
          user: { login: "octocat" },
          head: { sha: "head-sha" },
          base: { ref: "main", sha: "base-sha" },
        },
      };
    }
    if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}/files") {
      return {
        data: [
          {
            filename: "src/config.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: `@@ -1 +1,2 @@\n export const region = "us-east-1";\n+export const awsKey = "${key}";`,
          },
        ],
      };
    }
    if (route === "GET /repos/{owner}/{repo}/contents/{path}") return { status: 404, data: {} };
    if (route === "POST /repos/{owner}/{repo}/check-runs") return { data: { id: 900 } };
    return undefined;
  });
}

describe("analytics", () => {
  it("records one data point per completed review", async () => {
    const { points, sink: analytics } = sink();
    const outcome = await reviewPullRequest(
      { client: pipelineGh(), store: memoryStore(), analytics },
      job,
    );

    expect(outcome.ok).toBe(true);
    expect(points).toHaveLength(1);
    expect(points[0]?.indexes).toEqual(["shop"]);
    expect(points[0]?.blobs?.slice(0, 3)).toEqual(["acme", "shop", "completed"]);
    expect(points[0]?.doubles?.[0]).toBe(12);
  });

  it("records an abort when the pull request cannot be read", async () => {
    const { points, sink: analytics } = sink();
    const client = fakeGh((route) =>
      route === "GET /repos/{owner}/{repo}/pulls/{pull_number}" ? { status: 404, data: {} } : undefined,
    );

    const outcome = await reviewPullRequest({ client, store: memoryStore(), analytics }, job);

    expect(outcome.ok).toBe(false);
    expect(points[0]?.blobs?.[2]).toBe("aborted");
  });

  it("never lets telemetry break a review", async () => {
    const analytics = {
      writeDataPoint: () => {
        throw new Error("analytics is down");
      },
    };

    const outcome = await reviewPullRequest({ client: pipelineGh(), store: memoryStore(), analytics }, job);

    expect(outcome.ok).toBe(true);
  });

  it("does nothing without a sink", () => {
    const point = {
      owner: "acme",
      repo: "shop",
      pullNumber: 1,
      outcome: "completed" as const,
      conclusion: "success",
      score: 100,
      findings: 0,
      durationMs: 10,
    };
    expect(() => recordReview(undefined, point)).not.toThrow();
  });
});
