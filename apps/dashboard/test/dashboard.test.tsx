/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.js";

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function latest(over: Record<string, unknown> = {}) {
  return {
    pullNumber: null,
    headSha: "head01",
    commitSha: "abcdef1234",
    pass: "scheduled",
    score: 62,
    conclusion: "failure",
    counts: { critical: 1, high: 0, medium: 0, low: 0, info: 0 },
    findings: 1,
    createdAt: new Date().toISOString(),
    ...over,
  };
}

function reportBody() {
  return {
    repository: { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false },
    reviews: [
      {
        ...latest(),
        ref: "refs/heads/main",
        agentAuthored: false,
        findings: [
          { id: "fp1", rule: "SEC-002", severity: "critical", path: "src/keys.ts", line: 9, title: "Private key in the repository" },
        ],
      },
    ],
    generatedAt: new Date().toISOString(),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
  localStorage.clear();
  sessionStorage.clear();
});

beforeEach(() => {
  window.location.hash = "#/";
});

describe("dashboard", () => {
  it("shows the empty state when no repository is tracked", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));
    render(<App />);
    expect(await screen.findByText("No repositories yet")).toBeTruthy();
  });

  it("falls back to the sample estate when the API is unreachable", async () => {
    window.location.hash = "#/r/northwind/payments-api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    render(<App />);
    expect((await screen.findAllByText(/Sample data/)).length).toBeGreaterThan(0);
    expect(await screen.findByText("northwind/payments-api", { selector: "h1" })).toBeTruthy();
    expect(screen.getByLabelText(/Health score \d+ out of 100/)).toBeTruthy();
    expect(screen.getAllByText("Test panels").length).toBeGreaterThan(0);
  });

  it("renders the report from the live API", async () => {
    window.location.hash = "#/r/acme/api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report")
          ? jsonResponse(reportBody())
          : jsonResponse({
              repositories: [
                { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false, latest: latest(), latestScan: latest() },
              ],
            }),
      ),
    );

    render(<App />);
    expect(await screen.findByText("acme/api", { selector: "h1" })).toBeTruthy();
    expect(screen.getByLabelText("Health score 62 out of 100")).toBeTruthy();
    expect(screen.getAllByText("SEC-002").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Secrets" })).toBeTruthy();

    const hrefs = screen.getAllByRole("link").map((node) => node.getAttribute("href"));
    expect(hrefs).toContain("https://github.com/acme/api/blob/abcdef1234/src/keys.ts#L9");
  });

  it("labels the trend axis once per date, however short the series", async () => {
    // One review is one point: first, middle and last are the same review.
    window.location.hash = "#/r/acme/api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });
    const trend = document.querySelector("svg[aria-label^='Score trend']");
    expect(trend?.querySelectorAll("text.tick")).toHaveLength(1);
  });

  it("exports the analysis as a PDF", async () => {
    window.location.hash = "#/r/acme/api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );

    const createObjectURL = vi.fn(() => "blob:report");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true, writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true, writable: true });
    const clicked: HTMLAnchorElement[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this);
      });

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));

    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0]!.download).toMatch(/^repo-doctor-acme-api-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(clicked[0]!.href).toBe("blob:report");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Export PDF" })).toBeTruthy();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:report");
    click.mockRestore();
  });

  it("summarises the estate on the portfolio page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({
          repositories: [
            { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false, latest: latest(), latestScan: latest() },
            {
              owner: "acme",
              name: "docs",
              fullName: "acme/docs",
              isPrivate: false,
              latest: latest({ score: 97, counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, findings: 0 }),
              latestScan: latest({ score: 97, counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, findings: 0 }),
            },
          ],
        });
      }),
    );

    render(<App />);
    expect(await screen.findByRole("heading", { name: "Portfolio" })).toBeTruthy();
    const register = await screen.findByRole("table");
    expect(within(register).getByText("api", { exact: false })).toBeTruthy();
    expect(screen.getByText("2", { selector: ".kpi strong" })).toBeTruthy();
    expect(screen.getByText(/2 repositories, 1 healthy/)).toBeTruthy();
  });

  it("keeps the tall cards in the main column", async () => {
    // The sidebar sits beside the main column with `align-items: start`, so a short main
    // column leaves a void. Both pages therefore put the tallest card on the left.
    window.location.hash = "#/";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    render(<App />);
    await screen.findByRole("heading", { name: "Portfolio" });

    const columns = [...document.querySelectorAll<HTMLElement>(".portfolio-grid > .stack")];
    expect(columns).toHaveLength(2);
    const [main, side] = columns as [HTMLElement, HTMLElement];
    expect(main.querySelector(".card-title")?.textContent).toContain("Risk register");
    expect(within(main).getByText("Exposure")).toBeTruthy();
    expect(within(side).queryByText("Exposure")).toBeNull();
  });

  it("links each scored pass to the pull request it read", async () => {
    window.location.hash = "#/r/northwind/payments-api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    render(<App />);
    await screen.findByText("northwind/payments-api", { selector: "h1" });

    const hrefs = screen.getAllByRole("link").map((node) => node.getAttribute("href") ?? "");
    expect(hrefs.some((href) => /^https:\/\/github\.com\/northwind\/payments-api\/pull\/\d+$/.test(href))).toBe(
      true,
    );
    expect(
      hrefs.some((href) => /^https:\/\/github\.com\/northwind\/payments-api\/commit\/[0-9a-z]+$/.test(href)),
    ).toBe(true);
  });

  it("keeps the worst files under the prescription", async () => {
    window.location.hash = "#/r/northwind/payments-api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    render(<App />);
    await screen.findByText("northwind/payments-api", { selector: "h1" });

    const split = document.querySelector(".split");
    const main = split?.firstElementChild as HTMLElement | null;
    const side = split?.lastElementChild as HTMLElement | null;
    expect(main && within(main).getByText("Worst files")).toBeTruthy();
    expect(side && within(side).queryByText("Worst files")).toBeNull();
  });

  it("refuses a repository name that is not owner/name", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));
    render(<App />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Add repository/ }))[0]!);

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "not a repo" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add and open" }));

    expect(await within(dialog).findByText("That is not a repository. Use owner/name.")).toBeTruthy();
  });
});

describe("panel folding", () => {
  async function openSampleReport() {
    window.location.hash = "#/r/northwind/payments-api";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    const view = render(<App />);
    await screen.findAllByText(/Sample data/);
    return view;
  }

  const panelToggles = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("[aria-controls^='panel-body-']"));

  it("opens a folded panel to what it found", async () => {
    await openSampleReport();

    const toggle = await screen.findByRole("button", { name: "Secrets" });
    const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);
    const summary = toggle.closest("article")!.querySelector(".panel-summary");
    expect(summary?.textContent).toBe("nothing open·100/100");

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(toggle.closest("article")!.querySelector(".panel-summary")).toBeNull();
  });

  it("starts folded and moves every panel from one control", async () => {
    await openSampleReport();
    expect(panelToggles()).toHaveLength(8);
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "true")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);
  });

  it("remembers an opened panel between visits", async () => {
    const view = await openSampleReport();
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    view.unmount();

    render(<App />);
    const again = await screen.findByRole("button", { name: "Verify" });
    expect(again.getAttribute("aria-expanded")).toBe("true");
    expect(panelToggles().filter((node) => node.getAttribute("aria-expanded") === "false")).toHaveLength(7);
  });

  it("keeps one repository's folding out of another's", async () => {
    const view = await openSampleReport();
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }));
    expect(JSON.parse(localStorage.getItem("repo-doctor.folded-panels:northwind/payments-api") ?? "[]")).toHaveLength(7);
    view.unmount();

    // A repository nobody has folded before opens the way every repository does.
    window.location.hash = "#/r/northwind/web-storefront";
    render(<App />);
    await screen.findByText("northwind/web-storefront", { selector: "h1" });
    expect(panelToggles().length).toBeGreaterThan(0);
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);
  });
});
