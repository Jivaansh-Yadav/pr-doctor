/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.js";

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("dashboard states", () => {
  it("shows the empty state when no repository is public", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));
    render(<App />);
    expect(await screen.findByText("No repositories yet")).toBeTruthy();
  });

  it("falls back to sample data when the API is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    render(<App />);
    expect(await screen.findByText(/Sample data/)).toBeTruthy();
    expect(await screen.findByText("acme/storefront", { selector: "h1" })).toBeTruthy();
  });

  it("renders the score, trend and rules for a review", async () => {
    const summary = {
      repository: { owner: "acme", name: "api", fullName: "acme/api" },
      latest: {
        pullNumber: 12,
        headSha: "abc",
        score: 78,
        conclusion: "failure",
        counts: { critical: 1, high: 1, medium: 0, low: 0 },
        findings: 2,
        createdAt: new Date().toISOString(),
      },
      trend: [
        { createdAt: new Date().toISOString(), score: 78, pullNumber: 12 },
        { createdAt: new Date().toISOString(), score: 91, pullNumber: 11 },
      ],
      topRules: [{ rule: "secrets/aws-access-key", count: 2 }],
      recent: [
        { pullNumber: 12, score: 78, conclusion: "failure", findings: 2, createdAt: new Date().toISOString() },
      ],
      totals: { reviews: 2, findings: 2, critical: 1, high: 1, medium: 0, low: 0 },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/repos/")
          ? jsonResponse(summary)
          : jsonResponse({ repositories: [{ owner: "acme", name: "api", fullName: "acme/api" }] }),
      ),
    );

    render(<App />);
    expect(await screen.findByText("acme/api", { selector: "h1" })).toBeTruthy();
    expect(screen.getByLabelText("Health score 78 out of 100")).toBeTruthy();
    expect(screen.getByText("secrets/aws-access-key")).toBeTruthy();
    expect(screen.getByText("Blocked · PR #12 · just now")).toBeTruthy();
  });
});
