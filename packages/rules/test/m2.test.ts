import { describe, expect, it } from "vitest";
import { looksLikePlaceholder, maskValue, parsePatch, shannonEntropy, toEnvName } from "@repo-doctor/core";
import { expandCredentials } from "../src/fake-credentials.js";
import { containsSecret, redactDiff, redactText } from "../src/redact.js";
import { isSecretScannableFile } from "../src/sec/scan.js";
import { findEntropyMatch } from "../src/sec/table.js";
import { dbConfig } from "./config-fixture.js";
import { analyzeSecrets, contextWith, fakeJwt, fileWithLines, fixOf, readFixture } from "./utils.js";

const s = (line: string) => fileWithLines("src/config.ts", [line]);

/**
 * Built from adjacent literals on purpose: no file in this repository contains a credential-shaped
 * string, so a clone does not trip GitHub's push protection or any other scanner. The rule under test
 * still sees the assembled value.
 */
const fake = (name: string) => expandCredentials(`{{${name}}}`);

/**
 * The credential-shaped values these tests need, assembled from parts: no file in this
 * repository holds one as a literal, so a clone trips no push protection on our behalf.
 */
const AWS_KEY = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const AWS_KEY_ALT = ["AKIA", "3J7QK2M5XWZ8YV4T"].join("");
const GH_TOKEN = ["gh", "p_", "1234567890abcdefghijklmnopqrstuvwxyz"].join("");
const PEM = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
const PEM_END = ["-----END ", "PRIVATE KEY-----"].join("");
const DB_PASSWORD = ["Xk9pQ", "2wZ"].join("");

/** A connection string whose password is assembled, like every other credential here. */
const dbUrl = () => `const url = "postgres://admin:${DB_PASSWORD}@db.example.com:5432/app";`;

describe("secrets: rule table positives", () => {
  it("flags an AWS access key with a process.env suggestion", async () => {
    const file = parsePatch("src/config.ts", "modified", readFixture("secrets", "aws.diff"));
    const findings = await analyzeSecrets(contextWith([file]));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: "SEC-001",
      severity: "critical",
      file: "src/config.ts",
      line: 2,
      category: "secrets",
    });
    expect(fixOf(findings[0])).toBe('export const awsKey = process.env.AWS_KEY;');
    expect(JSON.stringify(findings[0])).not.toContain(AWS_KEY);
    expect(findings[0]?.why).toContain("AKIA...");
  });

  it("flags GitHub tokens (one finding per line)", async () => {
    const file = parsePatch("src/client.ts", "modified", readFixture("secrets", "github-token.diff"));
    const findings = await analyzeSecrets(contextWith([file]));

    expect(findings).toHaveLength(2);
    expect(findings.every((f) => f.ruleId === "SEC-002")).toBe(true);
    expect(findings.map((f) => f.line)).toEqual([11, 12]);
    expect(JSON.stringify(findings)).not.toContain("ghp_1234567890");
  });

  it("flags a private key header and offers no misleading fix", async () => {
    const file = parsePatch("src/sign.ts", "modified", readFixture("secrets", "private-key.diff"));
    const findings = await analyzeSecrets(contextWith([file]));

    expect(findings).toHaveLength(1);
    expect(findings[0]?.ruleId).toBe("SEC-003");
    expect(findings[0]?.fix).toBeUndefined();
  });

  it.each([
    ["slack token", `const t = "${fake("SLACK_BOT_TOKEN")}";`, "SEC-004"],
    ["stripe live key", `const k = "${fake("STRIPE_LIVE_KEY")}";`, "SEC-005"],
    ["google api key", `const k = "${fake("GOOGLE_API_KEY")}";`, "SEC-006"],
    ["database url", dbUrl(), "SEC-009"],
    ["supabase secret key", `const k = "${fake("SUPABASE_SECRET_KEY")}";`, "SEC-007"],
  ])("flags a %s", async (_label, line, rule) => {
    const findings = await analyzeSecrets(contextWith([s(line)]));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.ruleId).toBe(rule);
  });

  it("flags a service-role JWT but accepts a public anon key", async () => {
    const service = fakeJwt({ role: "service_role", iss: "supabase" });
    const anon = fakeJwt({ role: "anon", iss: "supabase" });

    const flagged = await analyzeSecrets(
      contextWith([s(`const supabaseKey = "${service}";`)]),
    );
    expect(flagged).toHaveLength(1);
    expect(flagged[0]?.ruleId).toBe("SEC-008");
    expect(flagged[0]?.severity).toBe("critical");

    const clean = await analyzeSecrets(contextWith([s(`const supabaseAnonKey = "${anon}";`)]));
    expect(clean).toEqual([]);
  });

  it("flags high-entropy values assigned to sensitive names", async () => {
    const value = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY";
    const findings = await analyzeSecrets(contextWith([s(`const clientSecret = "${value}";`)]));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: "SEC-011", severity: "high" });
    expect(fixOf(findings[0])).toBe("const clientSecret = process.env.CLIENT_SECRET;");
    expect(JSON.stringify(findings[0])).not.toContain(value);
  });

  it("reports the new-file line number, not the diff position", async () => {
    const patch = [
      "@@ -1,4 +1,5 @@",
      " const a = 1;",
      "-const old = 2;",
      " const b = 3;",
      " context();",
      `+const token = "${GH_TOKEN}";`,
    ].join("\n");
    const file = parsePatch("src/config.ts", "modified", patch);
    const findings = await analyzeSecrets(contextWith([file]));
    expect(findings[0]?.line).toBe(4);
  });
});

describe("secrets: negatives", () => {
  it("ignores placeholders and environment reads", async () => {
    const placeholders = parsePatch("src/config.ts", "modified", readFixture("secrets", "placeholder.diff"));
    const reads = parsePatch("src/config.ts", "modified", readFixture("secrets", "env-read.diff"));

    expect(await analyzeSecrets(contextWith([placeholders]))).toEqual([]);
    expect(await analyzeSecrets(contextWith([reads]))).toEqual([]);
  });

  it("does not flag a documented placeholder connection string", async () => {
    // The README documents SEC-009 with exactly this line; the review that read the README
    // reported it as a leaked password, which is the false positive this asserts against.
    const doc = s('| `SEC-009` | `secrets/db-url-with-password` | high | `postgres://user:password@host` |');
    expect(await analyzeSecrets(contextWith([doc]))).toEqual([]);
  });

  it("ignores removed lines", async () => {
    const patch = [
      "@@ -1,3 +1,2 @@",
      " keep();",
      `-const token = "${GH_TOKEN}";`,
      " alsoKeep();",
    ].join("\n");
    const file = parsePatch("src/config.ts", "modified", patch);
    expect(file.additions).toEqual([]);
    expect(await analyzeSecrets(contextWith([file]))).toEqual([]);
  });

  it("ignores lockfiles, minified files and configured ignore paths", async () => {
    const lock = fileWithLines("pnpm-lock.yaml", ['  resolution: "sha512-abc1234567890abcdefghij"']);
    const minified = fileWithLines("public/app.min.js", [`const a="${AWS_KEY}"`]);
    const ignored = fileWithLines("src/vendor/key.ts", [`const k = "${AWS_KEY}"`]);

    expect(isSecretScannableFile("pnpm-lock.yaml", [])).toBe(false);
    expect(isSecretScannableFile("public/app.min.js", [])).toBe(false);
    expect(await analyzeSecrets(contextWith([lock, minified]))).toEqual([]);
    expect(
      await analyzeSecrets(
        contextWith([ignored], { config: dbConfig({ ignore: { paths: ["src/vendor/**"], rules: [] } }) }),
      ),
    ).toEqual([]);
  });

  it("ignores markdown documentation examples", async () => {
    const md = fileWithLines("docs/setup.md", [
      "### Example configuration",
      "",
      `export const awsKey = "${AWS_KEY}";`,
    ]);
    expect(await analyzeSecrets(contextWith([md]))).toEqual([]);
  });

  it("only looks ten lines back for a documentation context", async () => {
    const filler = Array.from({ length: 11 }, (_, index) => `Paragraph ${index}.`);
    const md = fileWithLines("docs/setup.md", [
      "### Example configuration",
      ...filler,
      `export const awsKey = "${AWS_KEY_ALT}";`,
    ]);

    // Far enough below the heading that it is prose, not an example block.
    expect((await analyzeSecrets(contextWith([md]))).map((finding) => finding.ruleId)).toEqual([
      "SEC-001",
    ]);
  });

  it("stays linear on a large file", async () => {
    const lines = Array.from({ length: 4000 }, (_, index) => `const value${index} = ${index};`);
    lines.push(`const awsKey = "${AWS_KEY}";`);
    const file = fileWithLines("src/generated.ts", lines);

    const started = performance.now();
    const findings = await analyzeSecrets(contextWith([file]));
    const elapsed = performance.now() - started;

    expect(findings).toHaveLength(1);
    // Generous: this took over a second per thousand lines before the history buffer was bounded.
    expect(elapsed).toBeLessThan(1500);
  });

  it("still flags a connection string whose host merely says example", async () => {
    const md = fileWithLines("README.md", [
      "## Setup",
      `DATABASE_URL=postgresql://admin:${DB_PASSWORD}@db.example.com:5432/app`,
    ]);
    const findings = await analyzeSecrets(contextWith([md]));
    expect(findings.map((finding) => finding.ruleId)).toEqual(["SEC-009"]);
  });

  it("ignores a private key template that ships a placeholder", async () => {
    // `.dev.vars.example` had exactly this line, and the first scheduled scan reported it as a
    // committed private key. `REPLACE_ME` is the file doing its job.
    const file = fileWithLines(".dev.vars.example", [
      `GITHUB_PRIVATE_KEY="${PEM}\\nREPLACE_ME\\n${PEM_END}"`,
    ]);
    expect(await analyzeSecrets(contextWith([file]))).toEqual([]);
  });

  it("still flags a real key pasted into a template", async () => {
    const file = fileWithLines(".dev.vars.example", [
      `GITHUB_PRIVATE_KEY="${PEM}\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\\n${PEM_END}"`,
    ]);
    const findings = await analyzeSecrets(contextWith([file]));
    expect(findings.map((finding) => finding.ruleId)).toEqual(["SEC-003"]);
  });

  it("does not treat an unsuffixed .env file as a template", async () => {
    const file = fileWithLines(".env", [
      `GITHUB_PRIVATE_KEY="${PEM}\\nREPLACE_ME\\n${PEM_END}"`,
    ]);
    const findings = await analyzeSecrets(contextWith([file]));
    expect(findings.map((finding) => finding.ruleId)).toEqual(["SEC-003"]);
  });

  it("does nothing when the rule is disabled", async () => {
    const file = parsePatch("src/config.ts", "modified", readFixture("secrets", "aws.diff"));
    const config = dbConfig();
    config.rules["SEC-*"] = "off";
    expect(await analyzeSecrets(contextWith([file], { config }))).toEqual([]);
  });

  it("does not suggest process.env inside a .env file", async () => {
    const file = fileWithLines(".env.production", [
      `AWS_ACCESS_KEY_ID="${AWS_KEY}"`,
    ]);
    const findings = await analyzeSecrets(contextWith([file]));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.fix).toBeUndefined();
  });
});

describe("entropy helpers", () => {
  it("computes Shannon entropy", () => {
    expect(shannonEntropy("")).toBe(0);
    expect(shannonEntropy("aaaaaaaa")).toBe(0);
    expect(shannonEntropy("abcd")).toBe(2);
  });

  it("recognises placeholders", () => {
    for (const value of ["your_api_key_here", "xxxxxxxxxxxx", "changeme", "REPLACE_ME", "<token>", "a".repeat(20)]) {
      expect(looksLikePlaceholder(value)).toBe(true);
    }
    expect(looksLikePlaceholder("aB3dE5fG7hJ9kL2mN4pQ6rS8")).toBe(false);
  });

  it("judges the password of a URL, not its host", () => {
    // `db.example.com` is a normal host; the password is what decides.
    expect(
      looksLikePlaceholder(`postgresql://admin:${DB_PASSWORD}@db.example.com:5432/app`),
    ).toBe(false);
    expect(looksLikePlaceholder("postgresql://admin:changeme@db.internal.acme.dev:5432/app")).toBe(true);
    expect(looksLikePlaceholder("redis://user:your_password@localhost:6379")).toBe(true);
    // The canonical documentation example. One rule's "fires on" example must not be a finding in
    // the README that documents it — that happened, and it is the reason these markers exist.
    expect(looksLikePlaceholder("postgres://user:password@host")).toBe(true);
    expect(looksLikePlaceholder("postgres://user:passwd@db.internal.acme.dev/app")).toBe(true);
  });

  it("masks and converts names", () => {
    expect(maskValue(AWS_KEY)).toBe("AKIA...");
    expect(maskValue("short")).toBe("...");
    expect(toEnvName("serviceRoleKey")).toBe("SERVICE_ROLE_KEY");
    expect(toEnvName("api-key")).toBe("API_KEY");
  });

  it("finds nothing in ordinary code", () => {
    const find = (line: string) => findEntropyMatch(line, shannonEntropy, looksLikePlaceholder);
    expect(find('const greeting = "hello world, this is a normal string";')).toBeNull();
    expect(find('const path = "/var/log/app.log";')).toBeNull();
  });
});

describe("redaction", () => {
  it("removes every secret from the redacted diff and keeps the patch usable", async () => {
    const aws = parsePatch("src/config.ts", "modified", readFixture("secrets", "aws.diff"));
    const gh = parsePatch("src/client.ts", "modified", readFixture("secrets", "github-token.diff"));

    const result = redactDiff([aws, gh]);
    const serialized = JSON.stringify(result.files);

    expect(serialized).not.toContain(AWS_KEY);
    expect(serialized).not.toContain("ghp_1234567890");
    expect(serialized).toContain("[REDACTED:SEC-001]");
    expect(serialized).toContain("[REDACTED:SEC-002]");
    expect(result.redactions.map((r) => r.rule)).toEqual(
      expect.arrayContaining(["SEC-001", "SEC-002"]),
    );
    expect(result.redactions).toHaveLength(3);
  });

  it("does not mutate the input diff", () => {
    const file = fileWithLines("src/a.ts", [`const k = "${AWS_KEY}";`]);
    redactDiff([file]);
    expect(file.additions[0]?.text).toContain(AWS_KEY);
  });

  it("redacts high-entropy values too and detects leftovers", () => {
    const value = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY";
    const { text } = redactText(`const apiKey = "${value}";`);
    expect(text).toBe('const apiKey = "[REDACTED:SEC-011]";');
    expect(containsSecret(text)).toBe(false);
    expect(containsSecret(`const k = "${AWS_KEY}";`)).toBe(true);
  });

  it("redacts service-role JWTs but leaves public anon keys alone", () => {
    const service = fakeJwt({ role: "service_role" });
    const anon = fakeJwt({ role: "anon" });
    expect(redactText(`key = "${service}"`).text).toContain("[REDACTED:");
    expect(redactText(`key = "${anon}"`).text).toContain(anon);
  });
});
