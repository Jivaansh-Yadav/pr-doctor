/**
 * Supabase / SQL analyzer. Focused on the mistakes that actually leak data: tables created without
 * Row Level Security, permissive policies, anon writes, public buckets and service keys that end up
 * in browser code.
 */

import type { Analyzer, AnalyzerContext, AddedLine, DiffFile, Finding } from "../types.js";
import { findingId } from "../id.js";
import { isIgnored } from "../globs.js";
import { SQL_PATTERNS, maskSql, parseTableName, splitSql, type TableName } from "../sql.js";
import { legacyRuleSettings } from "../config.js";

const SERVER_PATH =
  /(^|\/)(server|api|actions|middleware|jobs|workers)\/|\.server\.[cm]?[jt]sx?$|\/(route|middleware)\.[cm]?[jt]sx?$/i;
const CLIENT_PATH = /\.(tsx|jsx)$|(^|\/)(components|hooks|pages|public)\//i;
const CLIENT_NAME = /(^|\/)(client|browser)\.[cm]?[jt]sx?$/i;
const USE_CLIENT = /^\s*["']use client["']/;
const SERVICE_KEY_PATTERNS = [/\bSUPABASE_SERVICE_ROLE_KEY\b/, /\bservice_role\b/, /\bsb_secret_/];

/** Client code means "runs in the browser": the service key must never appear there. */
export function isClientFile(path: string, additions: readonly AddedLine[]): boolean {
  if (SERVER_PATH.test(path)) return false;
  if (additions.some((addition) => USE_CLIENT.test(addition.text))) return true;
  return CLIENT_PATH.test(path) || CLIENT_NAME.test(path);
}

function isPublicTable(table: TableName, allowlist: readonly string[]): boolean {
  return allowlist.some((entry) => {
    const normalized = entry.toLowerCase().trim().replace(/^public\./, "").replace(/"/g, "");
    return normalized === table.name || normalized === table.key;
  });
}

function textAt(file: DiffFile, line: number): string {
  return file.additions.find((addition) => addition.line === line)?.text ?? "";
}

interface SqlHit {
  file: DiffFile;
  line: number;
  table?: TableName;
  text: string;
}

export async function analyzeSupabase(ctx: AnalyzerContext): Promise<Finding[]> {
  const settings = legacyRuleSettings(ctx.config);
  if (!settings.supabaseRls.enabled) return [];

  const findings: Finding[] = [];
  const allowlist = settings.supabaseRls.publicTables;

  const sqlFiles = ctx.files.filter(
    (file) => file.path.toLowerCase().endsWith(".sql") && !isIgnored(file.path, ctx.config.ignore.paths),
  );

  const rlsEnabled = new Set<string>();
  const createdTables: SqlHit[] = [];
  const openPolicies: SqlHit[] = [];
  const anonGrants: SqlHit[] = [];
  const publicBuckets: SqlHit[] = [];

  for (const file of sqlFiles) {
    const chunk = splitSql(file.additions);

    for (const statement of chunk.statements) {
      const text = statement.text;
      // Literals, dollar-quoted bodies and comments are not executed: matching inside them would
      // invent findings (a `create table` in a log message) or hide real ones.
      const sql = maskSql(text);

      const rls = SQL_PATTERNS.enableRls.exec(sql);
      if (rls?.[1]) rlsEnabled.add(parseTableName(rls[1]).key);

      const created = SQL_PATTERNS.createTable.exec(sql);
      if (created?.[1]) {
        createdTables.push({
          file,
          line: chunk.lineAt(statement.offset + created.index),
          table: parseTableName(created[1]),
          text,
        });
      }

      const policy = SQL_PATTERNS.createPolicy.exec(sql);
      if (policy?.[1] && SQL_PATTERNS.openPolicy.test(sql)) {
        openPolicies.push({
          file,
          line: chunk.lineAt(statement.offset + policy.index),
          table: parseTableName(policy[1]),
          text,
        });
      }

      const grant = SQL_PATTERNS.grant.exec(sql);
      if (grant) {
        const privileges = grant[1] ?? "";
        const grantees = grant[3] ?? "";
        const writes = /\b(all|insert|update|delete|truncate)\b/i.test(privileges);
        const grantsAnon = /\banon\b/i.test(grantees);
        if (writes && grantsAnon) {
          anonGrants.push({ file, line: chunk.lineAt(statement.offset), text });
        }
      }

      if (SQL_PATTERNS.bucketInsert.test(sql) && /\bpublic\b/i.test(sql) && /\btrue\b/i.test(sql)) {
        publicBuckets.push({ file, line: chunk.lineAt(statement.offset), text });
      }
    }
  }

  const seenTables = new Set<string>();
  for (const hit of createdTables) {
    const table = hit.table;
    if (!table || isPublicTable(table, allowlist)) continue;
    if (seenTables.has(table.key)) continue;
    seenTables.add(table.key);
    if (rlsEnabled.has(table.key)) continue;

    findings.push({
      id: await findingId("supabase/rls-missing", hit.file.path, textAt(hit.file, hit.line)),
      rule: "supabase/rls-missing",
      severity: "critical",
      file: hit.file.path,
      line: hit.line,
      title: "Row Level Security is not enabled for a new table",
      explanation:
        `\`${table.display}\` is created in this pull request without ` +
        "`alter table ... enable row level security`. With Supabase's anon key, any client can read " +
        "and write every row. A migration outside this PR might already enable RLS for this table — " +
        "if it does, ignore this finding. Otherwise add:\n\n" +
        "```sql\n" +
        `alter table ${table.display} enable row level security;\n` +
        "```",
      source: "supabase",
    });
  }

  for (const hit of openPolicies) {
    if (hit.table && isPublicTable(hit.table, allowlist)) continue;
    const label = hit.table?.display ?? "this table";
    findings.push({
      id: await findingId("supabase/policy-open", hit.file.path, textAt(hit.file, hit.line)),
      rule: "supabase/policy-open",
      severity: "high",
      file: hit.file.path,
      line: hit.line,
      title: "Permissive RLS policy allows every row",
      explanation:
        `The policy on \`${label}\` uses \`using (true)\` or \`with check (true)\`, which removes the ` +
        "row filter for the role it applies to. Scope it to the owner instead, for example " +
        "`using (auth.uid() = user_id)`.",
      source: "supabase",
    });
  }

  for (const hit of anonGrants) {
    findings.push({
      id: await findingId("supabase/anon-grant", hit.file.path, textAt(hit.file, hit.line)),
      rule: "supabase/anon-grant",
      severity: "high",
      file: hit.file.path,
      line: hit.line,
      title: "Anonymous role can write to a table",
      explanation:
        "`grant ... to anon` with INSERT/UPDATE/DELETE lets unauthenticated requests modify rows, " +
        "regardless of RLS policies. Grant only SELECT to anon and send writes through an " +
        "authenticated role.",
      source: "supabase",
    });
  }

  for (const hit of publicBuckets) {
    findings.push({
      id: await findingId("supabase/public-bucket", hit.file.path, textAt(hit.file, hit.line)),
      rule: "supabase/public-bucket",
      severity: "medium",
      file: hit.file.path,
      line: hit.line,
      title: "Storage bucket created as public",
      explanation:
        "A public bucket serves every object to anyone who has the URL. Confirm that this is " +
        "intended; otherwise create the bucket as private and hand out signed URLs.",
      source: "supabase",
    });
  }

  for (const file of ctx.files) {
    if (isIgnored(file.path, ctx.config.ignore.paths)) continue;
    if (!isClientFile(file.path, file.additions)) continue;

    for (const addition of file.additions) {
      if (!SERVICE_KEY_PATTERNS.some((pattern) => pattern.test(addition.text))) continue;
      findings.push({
        id: await findingId("supabase/service-key-client", file.path, addition.text),
        rule: "supabase/service-key-client",
        severity: "critical",
        file: file.path,
        line: addition.line,
        title: "Service-role key referenced in client code",
        explanation:
          "This file runs in the browser, so the service-role key would be shipped to every user " +
          "and would bypass Row Level Security. Move the query into a server route or server " +
          "action and read the key from the server environment.",
        source: "supabase",
      });
    }
  }

  return findings;
}

export const supabaseAnalyzer: Analyzer = { name: "supabase", run: analyzeSupabase };
