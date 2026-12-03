import { describe, expect, it } from "vitest";
import { analyzeSupabase, isClientFile } from "../src/analyzers/supabase.js";
import { parsePatch } from "../src/diff.js";
import { maskSql, parseTableName, splitSql } from "../src/sql.js";
import { dbConfig } from "./config-fixture.js";
import { contextWith, fileWithLines, readFixture } from "./utils.js";

const sqlFile = (name: string, path = "supabase/migrations/0001_init.sql") =>
  parsePatch(path, "added", readFixture("supabase", name));

describe("splitSql", () => {
  it("splits on semicolons but not inside strings, dollar quotes or comments", () => {
    const chunk = splitSql([
      { line: 1, text: "create table a (x text default 'a;b');" },
      { line: 2, text: "insert into a values (';');" },
      { line: 3, text: "create function f() returns void as $$ begin; end; $$ language plpgsql;" },
    ]);
    expect(chunk.statements).toHaveLength(3);
    expect(chunk.statements[2]?.text).toContain("begin; end;");
  });

  it("maps offsets back to the new-file line", () => {
    const chunk = splitSql([
      { line: 7, text: "select 1;" },
      { line: 8, text: "select 2;" },
    ]);
    expect(chunk.lineAt(0)).toBe(7);
    expect(chunk.lineAt(chunk.length - 1)).toBe(8);
  });

  it("parses quoted and schema-qualified table names", () => {
    expect(parseTableName('"public"."My Table"')).toMatchObject({
      schema: "public",
      name: "my table",
      display: "public.my table",
    });
    expect(parseTableName("Orders")).toMatchObject({ key: "public.orders" });
    expect(parseTableName("auth.users")).toMatchObject({ schema: "auth", name: "users" });
  });
});

describe("maskSql", () => {
  it("blanks strings, dollar-quoted bodies and comments without moving anything", () => {
    const source = [
      "-- create table fake (id int);",
      "insert into log (m) values ('create table fake (id int)');",
      "create function f() returns void as $body$",
      "  alter table users enable row level security;",
      "$body$ language plpgsql;",
      "create table real (id int); /* create table hidden (id int); */",
    ].join("\n");

    const masked = maskSql(source);
    expect(masked).toHaveLength(source.length);
    expect(masked.match(/create table/g)).toHaveLength(1);
    expect(masked).toContain("create table real");
    expect(masked).not.toContain("fake");
    expect(masked).not.toContain("enable row level security");
    // Quoted identifiers are preserved: they name objects, not text.
    expect(maskSql('create table "public"."Orders" (id int)')).toContain('"public"."Orders"');
  });
});

describe("supabase: RLS", () => {
  it("flags a table created without RLS at the create-table line", async () => {
    const findings = await analyzeSupabase(contextWith([sqlFile("table-no-rls.sql.diff")]));

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "supabase/rls-missing",
      severity: "critical",
      file: "supabase/migrations/0001_init.sql",
      line: 1,
      source: "supabase",
    });
    expect(findings[0]?.explanation).toContain(
      "alter table public.orders enable row level security;",
    );
    expect(findings[0]?.explanation).toContain("migration outside this PR");
  });

  it("accepts a table whose RLS is enabled in the same file (quoted identifiers)", async () => {
    expect(await analyzeSupabase(contextWith([sqlFile("table-with-rls.sql.diff")]))).toEqual([]);
  });

  it("accepts RLS enabled in another migration of the same PR", async () => {
    const created = fileWithLines("supabase/migrations/0001_init.sql", [
      "create table invoices (id uuid primary key);",
    ]);
    const altered = fileWithLines("supabase/migrations/0002_rls.sql", [
      "ALTER TABLE   PUBLIC . invoices",
      "  ENABLE ROW LEVEL SECURITY;",
    ]);

    expect(await analyzeSupabase(contextWith([created, altered]))).toEqual([]);
  });

  it("can be told that a table is public on purpose", async () => {
    const config = dbConfig();
    config.rules["SBA-001"] = { options: { publicTables: ["orders"] } };
    const findings = await analyzeSupabase(contextWith([sqlFile("table-no-rls.sql.diff")], { config }));
    expect(findings).toEqual([]);
  });

  it("flags every table when one migration creates several", async () => {
    const file = fileWithLines("supabase/migrations/0003.sql", [
      "create table if not exists a (id int); create table b (id int);",
    ]);
    const findings = await analyzeSupabase(contextWith([file]));
    expect(findings.map((f) => f.line)).toEqual([1, 1]);
    expect(findings).toHaveLength(2);
  });
});

describe("supabase: policies, grants, buckets", () => {
  it("flags a policy that allows every row", async () => {
    const findings = await analyzeSupabase(contextWith([sqlFile("open-policy.sql.diff")]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: "supabase/policy-open", severity: "high", line: 5 });
  });

  it("does not flag a scoped policy", async () => {
    const file = fileWithLines("supabase/migrations/0004.sql", [
      "create table docs (id uuid primary key, owner uuid);",
      "alter table docs enable row level security;",
      "create policy own_docs on docs for select using (auth.uid() = owner);",
    ]);
    expect(await analyzeSupabase(contextWith([file]))).toEqual([]);
  });

  it("flags writes granted to anon, but not reads", async () => {
    const findings = await analyzeSupabase(contextWith([sqlFile("anon-grant.sql.diff")]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: "supabase/anon-grant", severity: "high", line: 2 });
  });

  it("flags only the public storage bucket", async () => {
    const findings = await analyzeSupabase(contextWith([sqlFile("public-bucket.sql.diff")]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: "supabase/public-bucket", severity: "medium", line: 1 });
  });
});

describe("supabase: service keys in client code", () => {
  it("flags a service key in a client component", async () => {
    const file = parsePatch(
      "src/components/UploadButton.tsx",
      "modified",
      readFixture("supabase", "service-key-client.diff"),
    );
    const findings = await analyzeSupabase(contextWith([file]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "supabase/service-key-client",
      severity: "critical",
      line: 3,
    });
  });

  it("does not flag the same key in a server module", async () => {
    const server = fileWithLines("src/lib/supabase/server.ts", [
      'import { createClient } from "@supabase/supabase-js";',
      "export const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!);",
    ]);
    expect(await analyzeSupabase(contextWith([server]))).toEqual([]);
  });

  it("does not flag route handlers under app/api", async () => {
    const route = fileWithLines("app/api/admin/route.ts", [
      "const key = process.env.SUPABASE_SERVICE_ROLE_KEY;",
    ]);
    expect(await analyzeSupabase(contextWith([route]))).toEqual([]);
  });

  it("treats a `use client` directive as browser code", async () => {
    const file = fileWithLines("src/lib/data.ts", [
      '"use client";',
      "const key = process.env.SUPABASE_SERVICE_ROLE_KEY;",
    ]);
    expect(await analyzeSupabase(contextWith([file]))).toHaveLength(1);
  });

  it("classifies paths the way the rule table promises", () => {
    expect(isClientFile("src/components/Card.tsx", [])).toBe(true);
    expect(isClientFile("src/pages/index.tsx", [])).toBe(true);
    expect(isClientFile("src/lib/supabase/client.ts", [])).toBe(true);
    expect(isClientFile("src/lib/db.ts", [])).toBe(false);
    expect(isClientFile("app/api/webhook/route.ts", [])).toBe(false);
    expect(isClientFile("packages/server/keys.ts", [])).toBe(false);
  });

  it("ignores SQL that only looks like a table or a policy", async () => {
    const file = fileWithLines("supabase/migrations/0002_log.sql", [
      "insert into audit_log (message) values ('create table leaks (id uuid)');",
      "create function noop() returns void as $body$",
      "  alter table orders enable row level security;",
      "$body$ language plpgsql;",
      "create table orders (id uuid);",
    ]);

    const findings = await analyzeSupabase(contextWith([file]));
    expect(findings.map((finding) => finding.rule)).toEqual(["supabase/rls-missing"]);
    expect(findings[0]?.explanation).toContain("public.orders");
  });

  it("does not accept RLS enabled inside a comment or a body for a real table", async () => {
    const file = fileWithLines("supabase/migrations/0003_orders.sql", [
      "create table orders (id uuid);",
      "-- alter table orders enable row level security;",
      "insert into notes (body) values ('alter table orders enable row level security');",
    ]);

    const findings = await analyzeSupabase(contextWith([file]));
    expect(findings.map((finding) => finding.rule)).toEqual(["supabase/rls-missing"]);
  });

  it("respects ignorePaths and the enabled flag", async () => {
    const file = fileWithLines("src/components/Upload.tsx", [
      "const key = process.env.SUPABASE_SERVICE_ROLE_KEY;",
    ]);
    expect(
      await analyzeSupabase(contextWith([file], { config: dbConfig({ ignore: { paths: ["src/components/**"], rules: [] } }) })),
    ).toEqual([]);

    const config = dbConfig();
    config.rules["SBA-*"] = "off";
    expect(await analyzeSupabase(contextWith([file], { config }))).toEqual([]);
  });
});
