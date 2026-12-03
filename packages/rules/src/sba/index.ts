/**
 * Supabase rules. Focused on the mistakes that actually leak data: a table created without Row
 * Level Security, a policy that says `true`, anon writes, public buckets and a service key that
 * ends up in browser code.
 *
 * The five rules share one scan (`scan.ts`), so the SQL is parsed once and each rule reads the part
 * of the result it owns. `SBA-001 options.publicTables` is the escape hatch for tables that are
 * public by design.
 */

import type { DraftFinding, Rule, RuleContext } from "@repo-doctor/core";
import { isPublicTable, scanSupabase, type SbaHit, type SbaKind } from "./scan.js";

function publicTables(ctx: RuleContext): string[] {
  const value = ctx.options().publicTables;
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

interface Meta {
  severity: "critical" | "high" | "medium";
  title: string;
  why: (hit: SbaHit) => string;
  fixHint: (hit: SbaHit) => string;
  /** Rules that skip tables the project declared public on purpose. */
  skipPublic?: boolean;
}

function sbaRule(id: string, kind: SbaKind, slug: string, meta: Meta): Rule {
  return {
    id,
    slug,
    title: meta.title,
    category: "supabase",
    severity: meta.severity,
    confidence: "high",
    passes: ["commit", "pr", "manual", "local", "scheduled"],
    scope: "changed-files",
    cost: "fast",
    needs: [],
    tier: 1,
    agentSensitive: true,
    docs: {
      catches: meta.title,
      // The docs page has no finding to point at, so it shows the generic form.
      fix: meta.fixHint({ kind, file: "", line: 0 }),
    },
    async detect(ctx) {
      const allowlist = meta.skipPublic ? publicTables(ctx) : [];
      const findings: DraftFinding[] = [];

      for (const hit of await scanSupabase(ctx)) {
        if (hit.kind !== kind) continue;
        if (meta.skipPublic && hit.table && isPublicTable(hit.table, allowlist)) continue;

        findings.push({
          ruleId: id,
          legacyId: slug,
          category: "supabase",
          severity: meta.severity,
          confidence: "high",
          file: hit.file,
          line: hit.line,
          title: meta.title,
          why: meta.why(hit),
          fixHint: meta.fixHint(hit),
          // A statement can create several tables; each one is its own finding.
          ...(hit.table ? { fingerprintExtra: hit.table.key } : {}),
        });
      }

      return findings;
    },
  };
}

export const SBA_RULES: readonly Rule[] = [
  sbaRule("SBA-001", "rls-missing", "supabase/rls-missing", {
    severity: "critical",
    title: "Row Level Security is not enabled for a new table",
    why: (hit) =>
      `\`${hit.table?.display ?? "This table"}\` is created in this change without ` +
      "`alter table ... enable row level security`. With Supabase's anon key, any client can read " +
      "and write every row. A migration outside this change might already enable RLS for this " +
      "table — if it does, list the table in `SBA-001 options.publicTables` or ignore this finding.",
    fixHint: (hit) =>
      `Add \`alter table ${hit.table?.display ?? "…"} enable row level security;\` to the same migration.`,
    skipPublic: true,
  }),
  sbaRule("SBA-002", "policy-open", "supabase/policy-open", {
    severity: "high",
    title: "Permissive RLS policy allows every row",
    why: (hit) =>
      `The policy on \`${hit.table?.display ?? "this table"}\` uses \`using (true)\` or ` +
      "`with check (true)`, which removes the row filter for the role it applies to.",
    fixHint: () =>
      "Scope the policy to the owner instead, for example `using (auth.uid() = user_id)`.",
    skipPublic: true,
  }),
  sbaRule("SBA-003", "anon-grant", "supabase/anon-grant", {
    severity: "high",
    title: "Anonymous role can write to a table",
    why: () =>
      "`grant ... to anon` with INSERT, UPDATE or DELETE lets unauthenticated requests modify rows, " +
      "whatever the RLS policies say.",
    fixHint: () => "Grant only SELECT to anon and send writes through an authenticated role.",
  }),
  sbaRule("SBA-004", "public-bucket", "supabase/public-bucket", {
    severity: "medium",
    title: "Storage bucket created as public",
    why: () => "A public bucket serves every object to anyone who has the URL.",
    fixHint: () =>
      "If that is not intended, create the bucket as private and hand out signed URLs.",
  }),
  sbaRule("SBA-005", "service-key-client", "supabase/service-key-client", {
    severity: "critical",
    title: "Service-role key referenced in client code",
    why: () =>
      "This file runs in the browser, so the service-role key would be shipped to every user and " +
      "would bypass Row Level Security.",
    fixHint: () =>
      "Move the query into a server route or a server action and read the key from the server environment.",
  }),
];
