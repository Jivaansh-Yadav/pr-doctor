/**
 * The Supabase scan. Migrations are read as statements, not as lines: an RLS policy and the table
 * it protects are usually a dozen lines apart, and `create table` inside a comment is not a table.
 */

import type { AddedLine, RuleContext } from "@repo-doctor/core";
import {
  isIgnored,
  maskSql,
  parseTableName,
  splitSql,
  SQL_PATTERNS,
  type TableName,
} from "@repo-doctor/core";

export const SERVER_PATH =
  /(^|\/)(server|api|actions|middleware|jobs|workers)\/|\.server\.[cm]?[jt]sx?$|\/(route|middleware)\.[cm]?[jt]sx?$/i;
export const CLIENT_PATH = /\.(tsx|jsx)$|(^|\/)(components|hooks|pages|public)\//i;
export const CLIENT_NAME = /(^|\/)(client|browser)\.[cm]?[jt]sx?$/i;
export const USE_CLIENT = /^\s*["']use client["']/;
export const SERVICE_KEY_PATTERNS = [
  /\bSUPABASE_SERVICE_ROLE_KEY\b/,
  /\bservice_role\b/,
  /\bsb_secret_/,
];

/** Client code means "runs in the browser": the service key must never appear there. */
export function isClientFile(path: string, additions: readonly AddedLine[]): boolean {
  if (SERVER_PATH.test(path)) return false;
  if (additions.some((addition) => USE_CLIENT.test(addition.text))) return true;
  return CLIENT_PATH.test(path) || CLIENT_NAME.test(path);
}

export function isPublicTable(table: TableName, allowlist: readonly string[]): boolean {
  return allowlist.some((entry) => {
    const normalized = entry
      .toLowerCase()
      .trim()
      .replace(/^public\./, "")
      .replace(/"/g, "");
    return normalized === table.name || normalized === table.key;
  });
}

export type SbaKind =
  "rls-missing" | "policy-open" | "anon-grant" | "public-bucket" | "service-key-client";

export interface SbaHit {
  kind: SbaKind;
  file: string;
  line: number;
  table?: TableName;
}

interface SqlHit {
  file: string;
  line: number;
  table?: TableName;
  text: string;
}

const cache = new WeakMap<RuleContext, Promise<SbaHit[]>>();

async function scan(ctx: RuleContext): Promise<SbaHit[]> {
  const hits: SbaHit[] = [];
  const files = await ctx.view.files();

  const sqlPaths = files
    .map((info) => info.path)
    .filter(
      (path) => path.toLowerCase().endsWith(".sql") && !isIgnored(path, ctx.config.ignore.paths),
    );

  const rlsEnabled = new Set<string>();
  const createdTables: SqlHit[] = [];
  const openPolicies: SqlHit[] = [];
  const anonGrants: SqlHit[] = [];
  const publicBuckets: SqlHit[] = [];

  for (const path of sqlPaths) {
    const additions = await ctx.view.added(path);
    if (additions.length === 0) continue;
    const chunk = splitSql(additions);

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
          file: path,
          line: chunk.lineAt(statement.offset + created.index),
          table: parseTableName(created[1]),
          text,
        });
      }

      const policy = SQL_PATTERNS.createPolicy.exec(sql);
      if (policy?.[1] && SQL_PATTERNS.openPolicy.test(sql)) {
        openPolicies.push({
          file: path,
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
          anonGrants.push({ file: path, line: chunk.lineAt(statement.offset), text });
        }
      }

      if (SQL_PATTERNS.bucketInsert.test(sql) && /\bpublic\b/i.test(sql) && /\btrue\b/i.test(sql)) {
        publicBuckets.push({ file: path, line: chunk.lineAt(statement.offset), text });
      }
    }
  }

  const seenTables = new Set<string>();
  for (const hit of createdTables) {
    const table = hit.table;
    if (!table) continue;
    if (seenTables.has(table.key)) continue;
    seenTables.add(table.key);
    if (rlsEnabled.has(table.key)) continue;
    hits.push({ kind: "rls-missing", file: hit.file, line: hit.line, table });
  }

  for (const hit of openPolicies) {
    hits.push({ kind: "policy-open", file: hit.file, line: hit.line, table: hit.table });
  }

  for (const hit of anonGrants) {
    hits.push({ kind: "anon-grant", file: hit.file, line: hit.line });
  }

  for (const hit of publicBuckets) {
    hits.push({ kind: "public-bucket", file: hit.file, line: hit.line });
  }

  for (const info of files) {
    if (isIgnored(info.path, ctx.config.ignore.paths)) continue;
    const additions = await ctx.view.added(info.path);
    if (additions.length === 0) continue;
    if (!isClientFile(info.path, additions)) continue;

    for (const addition of additions) {
      if (!SERVICE_KEY_PATTERNS.some((pattern) => pattern.test(addition.text))) continue;
      hits.push({ kind: "service-key-client", file: info.path, line: addition.line });
    }
  }

  return hits;
}

/** Every Supabase hit in this view, scanned once per context. */
export function scanSupabase(ctx: RuleContext): Promise<SbaHit[]> {
  const existing = cache.get(ctx);
  if (existing) return existing;
  const started = scan(ctx);
  cache.set(ctx, started);
  return started;
}
