import { describe, expect, it } from "vitest";
import { analyzeSecrets, isSecretScannableFile } from "../src/analyzers/secrets.js";
import { parsePatch } from "../src/diff.js";
import { redactDiff, redactText, containsSecret } from "../src/redact.js";
import { findEntropyMatch } from "../src/secret-rules.js";
import { shannonEntropy, looksLikePlaceholder, toEnvName, maskValue } from "../src/entropy.js";
import { dbConfig } from "./config-fixture.js";
import { contextWith, fakeJwt, fileWithLines, readFixture } from "./utils.js";

const s = (line: string) => fileWithLines("src/config.ts", [line]);

/**
 * Built from adjacent literals on purpose: no file in this repository contains a credential-shaped
 * string, so a clone does not trip GitHub's push protection or any other scanner. The rule under test
 * still sees the assembled value.
 */
const STRIPE_LIVE_KEY = "sk_" + "live_" + "51Habcdefghijklmnopqrstuv";

describe("secrets: rule table positives", () => {
  it("flags an AWS access key with a process.env suggestion", async () => {
    const file = parsePatch("src/config.ts", "modified", readFixture("secrets", "aws.diff"));
    const findings = await analyzeSecrets(contextWith([file]));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "secrets/aws-access-key",
      severity: "critical",
      file: "src/config.ts",
      line: 2,
      source: "secrets",
    });
    expect(findings[0]?.fix?.replacement).toBe('export const awsKey = process.env.AWS_KEY;');
    expect(JSON.stringify(findings[0])).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(findings[0]?.explanation).toContain("AKIA...");
  });

  it("flags GitHub tokens (one finding per line)", async () => {
    const file = parsePatch("src/client.ts", "modified", readFixture("secrets", "github-token.diff"));
    const findings = await analyzeSecrets(contextWith([file]));

    expect(findings).toHaveLength(2);
    expect(findings.every((f) => f.rule === "secrets/github-token")).toBe(true);
    expect(findings.map((f) => f.line)).toEqual([11, 12]);
    expect(JSON.stringify(findings)).not.toContain("ghp_1234567890");
  });

  it("flags a private key header and offers no misleading fix", async () => {
    const file = parsePatch("src/sign.ts", "modified", readFixture("secrets", "private-key.diff"));
    const findings = await analyzeSecrets(contextWith([file]));

    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe("secrets/private-key");
    expect(findings[0]?.fix).toBeUndefined();
  });

  it.each([
    ["slack token", 'const t = "xoxb-1234567890-abcdefghij";', "secrets/slack-token"],
    ["stripe live key", `const k = "${STRIPE_LIVE_KEY}";`, "secrets/stripe-live-key"],
    ["google api key", 'const k = "AIzaSyA1234567890abcdefghijklmnopqrstuv";', "secrets/google-api-key"],
    [
      "database url",
      'const url = "postgres://admin:s3cretpassword@db.example.com:5432/app";',
      "secrets/db-url-with-password",
    ],
    ["supabase secret key", 'const k = "sb_secret_abcdefghijklmnopqrstuvwx";', "secrets/supabase-secret-key"],
  ])("flags a %s", async (_label, line, rule) => {
    const findings = await analyzeSecrets(contextWith([s(line)]));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe(rule);
  });

  it("flags a service-role JWT but accepts a public anon key", async () => {
    const service = fakeJwt({ role: "service_role", iss: "supabase" });
    const anon = fakeJwt({ role: "anon", iss: "supabase" });

    const flagged = await analyzeSecrets(
      contextWith([s(`const supabaseKey = "${service}";`)]),
    );
    expect(flagged).toHaveLength(1);
    expect(flagged[0]?.rule).toBe("secrets/supabase-service-role");
    expect(flagged[0]?.severity).toBe("critical");

    const clean = await analyzeSecrets(contextWith([s(`const supabaseAnonKey = "${anon}";`)]));
    expect(clean).toEqual([]);
  });

  it("flags high-entropy values assigned to sensitive names", async () => {
    const value = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY";
    const findings = await analyzeSecrets(contextWith([s(`const clientSecret = "${value}";`)]));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: "secrets/high-entropy", severity: "high" });
    expect(findings[0]?.fix?.replacement).toBe("const clientSecret = process.env.CLIENT_SECRET;");
    expect(JSON.stringify(findings[0])).not.toContain(value);
  });

  it("reports the new-file line number, not the diff position", async () => {
    const patch = [
      "@@ -1,4 +1,5 @@",
      " const a = 1;",
      "-const old = 2;",
      " const b = 3;",
      " context();",
      '+const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";',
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

  it("ignores removed lines", async () => {
    const patch = [
      "@@ -1,3 +1,2 @@",
      " keep();",
      '-const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";',
      " alsoKeep();",
    ].join("\n");
    const file = parsePatch("src/config.ts", "modified", patch);
    expect(file.additions).toEqual([]);
    expect(await analyzeSecrets(contextWith([file]))).toEqual([]);
  });

  it("ignores lockfiles, minified files and configured ignore paths", async () => {
    const lock = fileWithLines("pnpm-lock.yaml", ['  resolution: "sha512-abc1234567890abcdefghij"']);
    const minified = fileWithLines("public/app.min.js", ['const a="AKIAIOSFODNN7EXAMPLE"']);
    const ignored = fileWithLines("src/vendor/key.ts", ['const k = "AKIAIOSFODNN7EXAMPLE"']);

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
      'export const awsKey = "AKIAIOSFODNN7EXAMPLE";',
    ]);
    expect(await analyzeSecrets(contextWith([md]))).toEqual([]);
  });

  it("only looks ten lines back for a documentation context", async () => {
    const filler = Array.from({ length: 11 }, (_, index) => `Paragraph ${index}.`);
    const md = fileWithLines("docs/setup.md", [
      "### Example configuration",
      ...filler,
      'export const awsKey = "AKIA3J7QK2M5XWZ8YV4T";',
    ]);

    // Far enough below the heading that it is prose, not an example block.
    expect((await analyzeSecrets(contextWith([md]))).map((finding) => finding.rule)).toEqual([
      "secrets/aws-access-key",
    ]);
  });

  it("stays linear on a large file", async () => {
    const lines = Array.from({ length: 4000 }, (_, index) => `const value${index} = ${index};`);
    lines.push('const awsKey = "AKIAIOSFODNN7EXAMPLE";');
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
      "DATABASE_URL=postgresql://admin:S3cr3tP4ssw0rd@db.example.com:5432/app",
    ]);
    const findings = await analyzeSecrets(contextWith([md]));
    expect(findings.map((finding) => finding.rule)).toEqual(["secrets/db-url-with-password"]);
  });

  it("does nothing when the rule is disabled", async () => {
    const file = parsePatch("src/config.ts", "modified", readFixture("secrets", "aws.diff"));
    const config = dbConfig();
    config.rules["SEC-*"] = "off";
    expect(await analyzeSecrets(contextWith([file], { config }))).toEqual([]);
  });

  it("does not suggest process.env inside a .env file", async () => {
    const file = fileWithLines(".env.production", [
      'AWS_ACCESS_KEY_ID="AKIAIOSFODNN7EXAMPLE"',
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
    expect(looksLikePlaceholder("postgresql://admin:S3cr3tP4ssw0rd@db.example.com:5432/app")).toBe(false);
    expect(looksLikePlaceholder("postgresql://admin:changeme@db.internal.acme.dev:5432/app")).toBe(true);
    expect(looksLikePlaceholder("redis://user:your_password@localhost:6379")).toBe(true);
  });

  it("masks and converts names", () => {
    expect(maskValue("AKIAIOSFODNN7EXAMPLE")).toBe("AKIA...");
    expect(maskValue("short")).toBe("...");
    expect(toEnvName("serviceRoleKey")).toBe("SERVICE_ROLE_KEY");
    expect(toEnvName("api-key")).toBe("API_KEY");
  });

  it("finds nothing in ordinary code", () => {
    expect(findEntropyMatch('const greeting = "hello world, this is a normal string";')).toBeNull();
    expect(findEntropyMatch('const path = "/var/log/app.log";')).toBeNull();
  });
});

describe("redaction", () => {
  it("removes every secret from the redacted diff and keeps the patch usable", async () => {
    const aws = parsePatch("src/config.ts", "modified", readFixture("secrets", "aws.diff"));
    const gh = parsePatch("src/client.ts", "modified", readFixture("secrets", "github-token.diff"));

    const result = redactDiff([aws, gh]);
    const serialized = JSON.stringify(result.files);

    expect(serialized).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(serialized).not.toContain("ghp_1234567890");
    expect(serialized).toContain("[REDACTED:secrets/aws-access-key]");
    expect(serialized).toContain("[REDACTED:secrets/github-token]");
    expect(result.redactions.map((r) => r.rule)).toEqual(
      expect.arrayContaining(["secrets/aws-access-key", "secrets/github-token"]),
    );
    expect(result.redactions).toHaveLength(3);
  });

  it("does not mutate the input diff", () => {
    const file = fileWithLines("src/a.ts", ['const k = "AKIAIOSFODNN7EXAMPLE";']);
    redactDiff([file]);
    expect(file.additions[0]?.text).toContain("AKIAIOSFODNN7EXAMPLE");
  });

  it("redacts high-entropy values too and detects leftovers", () => {
    const value = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY";
    const { text } = redactText(`const apiKey = "${value}";`);
    expect(text).toBe('const apiKey = "[REDACTED:secrets/high-entropy]";');
    expect(containsSecret(text)).toBe(false);
    expect(containsSecret(`const k = "AKIAIOSFODNN7EXAMPLE";`)).toBe(true);
  });

  it("redacts service-role JWTs but leaves public anon keys alone", () => {
    const service = fakeJwt({ role: "service_role" });
    const anon = fakeJwt({ role: "anon" });
    expect(redactText(`key = "${service}"`).text).toContain("[REDACTED:");
    expect(redactText(`key = "${anon}"`).text).toContain(anon);
  });
});
