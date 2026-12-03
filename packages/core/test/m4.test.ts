import { describe, expect, it } from "vitest";
import { analyzeDependencies } from "../src/analyzers/deps.js";
import { collectDependencies, exactVersionFromSpec, lowestFixedVersion } from "../src/dependencies.js";
import { cvssBaseScore } from "../src/cvss.js";
import { createOsvClient, mapOsvVuln, severityFromScore } from "../src/osv.js";
import { parsePatch } from "../src/diff.js";
import type { OsvClient, OsvQuery, OsvVuln } from "../src/types.js";
import { dbConfig } from "./config-fixture.js";
import { contextWith, fileWithLines } from "./utils.js";

function fakeOsv(map: Record<string, OsvVuln[]>): OsvClient & { calls: OsvQuery[] } {
  const calls: OsvQuery[] = [];
  return {
    calls,
    async query(pkg) {
      calls.push(pkg);
      return map[`${pkg.name}@${pkg.version}`] ?? [];
    },
  };
}

const LODASH_VULN: OsvVuln = {
  id: "GHSA-35jh-r3h4-6jhm",
  severity: "high",
  summary: "Prototype pollution in lodash",
  fixedIn: "4.17.21",
};

const PKG_PATCH = [
  "@@ -1,3 +1,5 @@",
  " {",
  '   "dependencies": {',
  '-    "lodash": "^4.17.10",',
  '+    "lodash": "^4.17.20",',
  '+    "axios": "^0.21.1",',
  '     "zod": "^3.22.4"',
].join("\n");

const packageJson = (patch = PKG_PATCH) => parsePatch("package.json", "modified", patch);

describe("collectDependencies", () => {
  it("finds added dependencies with their line numbers and sections", () => {
    const deps = collectDependencies([packageJson()]);
    expect(deps).toEqual([
      { file: "package.json", line: 3, name: "lodash", spec: "^4.17.20", section: "dependencies" },
      { file: "package.json", line: 4, name: "axios", spec: "^0.21.1", section: "dependencies" },
    ]);
  });

  it("tracks devDependencies separately and ignores removals", () => {
    const patch = [
      "@@ -1,4 +1,5 @@",
      " {",
      '   "devDependencies": {',
      '-    "vitest": "^1.0.0",',
      '+    "vitest": "^2.1.8",',
      '+    "typescript": "^5.7.2",',
      "   }",
    ].join("\n");
    const deps = collectDependencies([parsePatch("package.json", "modified", patch)]);
    expect(deps.map((d) => d.name)).toEqual(["vitest", "typescript"]);
    expect(deps[0]?.section).toBe("devDependencies");
  });

  it("never treats the package's own name/version fields as dependencies", () => {
    const patch = [
      "@@ -1,4 +1,5 @@",
      " {",
      '-  "name": "old-name",',
      '+  "name": "new-name",',
      '+  "version": "2.0.0",',
      '   "private": true,',
    ].join("\n");
    expect(collectDependencies([parsePatch("package.json", "modified", patch)])).toEqual([]);
  });

  it("ignores non-package.json files", () => {
    expect(collectDependencies([fileWithLines("src/config.json", ['"lodash": "^4.17.20"'])])).toEqual([]);
  });
});

describe("exactVersionFromSpec", () => {
  it("strips caret and tilde but refuses ranges it cannot pin", () => {
    expect(exactVersionFromSpec("^4.17.20")).toEqual({ version: "4.17.20", exact: false });
    expect(exactVersionFromSpec("~1.2.3")).toEqual({ version: "1.2.3", exact: false });
    expect(exactVersionFromSpec("1.2.3")).toEqual({ version: "1.2.3", exact: true });
    expect(exactVersionFromSpec(">=1.2.3")).toBeNull();
    expect(exactVersionFromSpec("1.x")).toBeNull();
    expect(exactVersionFromSpec("workspace:*")).toBeNull();
    expect(exactVersionFromSpec("latest")).toBeNull();
  });

  it("picks the lowest fixed version", () => {
    expect(lowestFixedVersion([{ fixedIn: "4.17.21" }, { fixedIn: "4.17.20" }])).toBe("4.17.20");
    expect(lowestFixedVersion([{}])).toBeUndefined();
  });
});

describe("analyzeDependencies", () => {
  it("reports a vulnerable package with an upgrade suggestion", async () => {
    const osv = fakeOsv({ "lodash@4.17.20": [LODASH_VULN] });
    const { findings, notes } = await analyzeDependencies(
      contextWith([packageJson()], { osv }),
    );

    expect(notes).toEqual([]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "deps/osv",
      severity: "high",
      file: "package.json",
      line: 3,
      source: "deps",
    });
    expect(findings[0]?.title).toContain("lodash@4.17.20");
    expect(findings[0]?.explanation).toContain("GHSA-35jh-r3h4-6jhm");
    expect(findings[0]?.explanation).toContain("declared range");
    expect(findings[0]?.fix?.replacement).toBe('    "lodash": "^4.17.21",');
    expect(osv.calls[0]).toEqual({ name: "lodash", version: "4.17.20", ecosystem: "npm" });
  });

  it("stays quiet for clean packages", async () => {
    const osv = fakeOsv({});
    const { findings } = await analyzeDependencies(contextWith([packageJson()], { osv }));
    expect(findings).toEqual([]);
  });

  it("uses the lockfile version when the PR contains it", async () => {
    const lock = fileWithLines("pnpm-lock.yaml", [
      "lockfileVersion: '9.0'",
      "packages:",
      "  lodash@4.17.21:",
      "    resolution: {integrity: sha512-x}",
    ]);
    const osv = fakeOsv({ "lodash@4.17.21": [LODASH_VULN] });
    const { findings } = await analyzeDependencies(contextWith([packageJson(), lock], { osv }));

    expect(osv.calls[0]?.version).toBe("4.17.21");
    expect(findings[0]?.explanation).toContain("resolved from the lockfile");
    expect(findings[0]?.title).toContain("4.17.21");
  });

  it("resolves from package-lock.json as well", async () => {
    const lock = fileWithLines("package-lock.json", [
      '    "node_modules/lodash": {',
      '      "version": "4.17.21",',
      '      "license": "MIT"',
      "    },",
    ]);
    const osv = fakeOsv({});
    await analyzeDependencies(contextWith([packageJson(), lock], { osv }));
    expect(osv.calls[0]).toEqual({ name: "lodash", version: "4.17.21", ecosystem: "npm" });
  });

  it("degrades to a note when OSV fails", async () => {
    const osv: OsvClient = {
      async query() {
        throw new Error("OSV request timed out after 8000ms");
      },
    };
    const { findings, notes } = await analyzeDependencies(contextWith([packageJson()], { osv }));
    expect(findings).toEqual([]);
    expect(notes[0]).toContain("Dependency check unavailable");
  });

  it("stops asking OSV after a few failures instead of timing out on every package", async () => {
    const lines = [" {", '   "dependencies": {'];
    for (let i = 0; i < 12; i += 1) lines.push(`+    "pkg-${i}": "1.0.0",`);
    const patch = ["@@ -1,2 +1,14 @@", ...lines].join("\n");

    const calls: string[] = [];
    const osv: OsvClient = {
      async query(pkg) {
        calls.push(pkg.name);
        throw new Error("connect ETIMEDOUT");
      },
    };

    const { findings, notes } = await analyzeDependencies(
      contextWith([parsePatch("package.json", "modified", patch)], { osv }),
    );

    expect(findings).toEqual([]);
    // Six queries may already be in flight when the third failure trips the breaker; the rest of
    // the packages are never asked about.
    expect(calls.length).toBeLessThan(12);
    expect(calls.length).toBeLessThanOrEqual(9);
    expect(notes[0]).toContain("Dependency check unavailable: connect ETIMEDOUT");
    expect(notes[1]).toContain("stopped after 3 failed OSV requests");
  });

  it("asks OSV a few packages at a time rather than one after another", async () => {
    const lines = [" {", '   "dependencies": {'];
    for (let i = 0; i < 6; i += 1) lines.push(`+    "pkg-${i}": "1.0.0",`);
    const patch = ["@@ -1,2 +1,8 @@", ...lines].join("\n");

    let inFlight = 0;
    let peak = 0;
    const osv: OsvClient = {
      async query() {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return [];
      },
    };

    await analyzeDependencies(contextWith([parsePatch("package.json", "modified", patch)], { osv }));
    expect(peak).toBeGreaterThan(1);
  });

  it("notes when no OSV client is configured", async () => {
    const { findings, notes } = await analyzeDependencies(contextWith([packageJson()]));
    expect(findings).toEqual([]);
    expect(notes[0]).toContain("OSV client is not configured");
  });

  it("caps the number of queries and says so", async () => {
    const lines = [" {", '   "dependencies": {'];
    for (let i = 0; i < 55; i += 1) lines.push(`+    "pkg-${i}": "1.0.0",`);
    const patch = ["@@ -1,2 +1,57 @@", ...lines].join("\n");
    const osv = fakeOsv({});
    const { notes, findings } = await analyzeDependencies(
      contextWith([parsePatch("package.json", "modified", patch)], { osv }),
    );

    expect(findings).toEqual([]);
    expect(osv.calls).toHaveLength(50);
    expect(notes[0]).toContain("limited to 50");
  });

  it("respects minSeverity", async () => {
    const medium: OsvVuln = { id: "GHSA-medium", severity: "medium" };
    const osv = fakeOsv({ "lodash@4.17.20": [medium] });

    const strict = dbConfig();
    strict.rules["DEP-001"] = { severity: "high" };
    expect((await analyzeDependencies(contextWith([packageJson()], { osv, config: strict }))).findings).toEqual([]);

    const loose = dbConfig();
    loose.rules["DEP-001"] = { severity: "medium" };
    expect((await analyzeDependencies(contextWith([packageJson()], { osv, config: loose }))).findings).toHaveLength(1);
  });

  it("does nothing when the rule is disabled or the path is ignored", async () => {
    const osv = fakeOsv({ "lodash@4.17.20": [LODASH_VULN] });
    const disabled = dbConfig();
    disabled.rules["DEP-*"] = "off";
    expect((await analyzeDependencies(contextWith([packageJson()], { osv, config: disabled }))).findings).toEqual([]);

    expect(
      (
        await analyzeDependencies(
          contextWith([packageJson()], { osv, config: dbConfig({ ignore: { paths: ["package.json"], rules: [] } }) }),
        )
      ).findings,
    ).toEqual([]);
  });
});

describe("CVSS and OSV mapping", () => {
  it("computes known base scores", () => {
    expect(cvssBaseScore("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBe(9.8);
    expect(cvssBaseScore("CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N")).toBe(6.1);
    expect(cvssBaseScore("CVSS:2.0/AV:N")).toBeNull();
    expect(cvssBaseScore("not-a-vector")).toBeNull();
  });

  it("maps scores to severity buckets", () => {
    expect(severityFromScore(9.8)).toBe("critical");
    expect(severityFromScore(7)).toBe("high");
    expect(severityFromScore(4)).toBe("medium");
    expect(severityFromScore(3.9)).toBe("low");
  });

  it("maps an OSV record with a CVSS vector and a fixed event", () => {
    const mapped = mapOsvVuln({
      id: "GHSA-x",
      summary: "Something bad",
      severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }],
      affected: [{ ranges: [{ events: [{ introduced: "0" }, { fixed: "2.0.1" }] }] }],
    });
    expect(mapped).toEqual({ id: "GHSA-x", summary: "Something bad", severity: "critical", fixedIn: "2.0.1" });
  });
});

describe("createOsvClient", () => {
  it("posts the documented payload, caches the answer and surfaces HTTP errors", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const client = createOsvClient({
      fetchImpl: (async (url: string, init: RequestInit) => {
        requests.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(
          JSON.stringify({
            vulns: [
              {
                id: "GHSA-1",
                database_specific: { severity: "HIGH" },
                affected: [{ ranges: [{ events: [{ fixed: "1.2.4" }] }] }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const first = await client.query({ name: "left-pad", version: "1.2.3", ecosystem: "npm" });
    const second = await client.query({ name: "left-pad", version: "1.2.3", ecosystem: "npm" });

    expect(first).toEqual([{ id: "GHSA-1", severity: "high", fixedIn: "1.2.4" }]);
    expect(second).toBe(first);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.osv.dev/v1/query");
    expect(requests[0]?.body).toEqual({
      package: { name: "left-pad", ecosystem: "npm" },
      version: "1.2.3",
    });
  });

  it("throws a useful error on a non-200 response", async () => {
    const client = createOsvClient({
      fetchImpl: (async () => new Response("nope", { status: 503 })) as typeof fetch,
    });
    await expect(client.query({ name: "x", version: "1.0.0", ecosystem: "npm" })).rejects.toThrow(
      "OSV responded 503",
    );
  });
});
