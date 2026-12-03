#!/usr/bin/env node
/**
 * Opens five pull requests against a scratch repository, one per finding repo-doctor can report, plus
 * one clean pull request that must stay quiet.
 *
 *   node demo/create-prs.mjs --dry-run     # print what would happen
 *   node demo/create-prs.mjs               # push branches and open the pull requests
 *
 * Everything it writes is fake: the AWS key is the canonical example value, the database has no
 * password, and the route deletes a user that does not exist. Run it against a repository you own.
 */

import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const dryRun = process.argv.includes("--dry-run");

/** The canonical example key, assembled so this file holds no credential-shaped literal. */
const AWS_KEY = ["AKIA", "IOSFODNN7EXAMPLE"].join("");

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: dryRun ? "pipe" : ["pipe", "pipe", "inherit"] }).trim();
}

function git(...args) {
  return run("git", args);
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  console.log(`  wrote ${path}`);
}

const scenarios = [
  {
    branch: "demo/leaked-aws-key",
    title: "Add payment config",
    body: [
      "Adds the configuration module for the payment processor.",
      "",
      "repo-doctor should report a **critical** `secrets/aws-access-key` finding on the added line.",
    ].join("\n"),
    write: () =>
      write(
        "src/config/payments.ts",
        [
          "export const payments = {",
          '  region: "eu-west-1",',
          `  accessKeyId: "${AWS_KEY}",`,
          '  bucket: "receipts",',
          "};",
          "",
        ].join("\n"),
      ),
  },
  {
    branch: "demo/supabase-table-without-rls",
    title: "Add the orders table",
    body: [
      "Creates the orders table used by checkout.",
      "",
      "repo-doctor should report a **critical** `supabase/rls-missing` finding: the table is created without",
      "`enable row level security`.",
    ].join("\n"),
    write: () =>
      write(
        "supabase/migrations/20240201000000_orders.sql",
        [
          "create table public.orders (",
          "  id uuid primary key default gen_random_uuid(),",
          "  customer_id uuid not null,",
          "  total integer not null,",
          "  created_at timestamptz not null default now()",
          ");",
          "",
        ].join("\n"),
      ),
  },
  {
    branch: "demo/vulnerable-dependency",
    title: "Add axios for the webhook client",
    body: [
      "Pins axios for the outgoing webhook client.",
      "",
      "repo-doctor should report a **high** `deps/osv` finding: axios 1.6.0 has a published advisory.",
    ].join("\n"),
    write: () => {
      const path = "package.json";
      const current = JSON.parse(git("show", `HEAD:${path}`) || "{}");
      current.dependencies = { ...(current.dependencies ?? {}), axios: "1.6.0" };
      current.dependencies = Object.fromEntries(Object.entries(current.dependencies).sort());
      write(path, `${JSON.stringify(current, null, 2)}\n`);
    },
  },
  {
    branch: "demo/risky-delete-route",
    title: "Add the account deletion endpoint",
    body: [
      "Adds `POST /api/delete-user` so the settings page can delete an account.",
      "",
      "The AI review should flag that the handler never authenticates the caller and trusts the `id`",
      "from the request body.",
    ].join("\n"),
    write: () =>
      write(
        "src/app/api/delete-user/route.ts",
        [
          'import { db } from "@/db";',
          "",
          "export async function POST(request: Request) {",
          "  const { id } = await request.json();",
          '  await db.from("users").delete().eq("id", id);',
          '  return Response.json({ ok: true });',
          "}",
          "",
        ].join("\n"),
      ),
  },
  {
    branch: "demo/clean-component",
    title: "Add a badge component",
    body: [
      "A small presentational component.",
      "",
      "repo-doctor must stay quiet here: no findings, score 100, a **success** check.",
    ].join("\n"),
    write: () =>
      write(
        "src/components/Badge.tsx",
        [
          "export function Badge({ label }: { label: string }) {",
          "  return <span className=\"badge\">{label}</span>;",
          "}",
          "",
        ].join("\n"),
      ),
  },
];

const base = (() => {
  try {
    return run("gh", ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]);
  } catch {
    console.error("This script needs the GitHub CLI, authenticated: `gh auth login`.");
    process.exit(1);
  }
})();

if (git("status", "--porcelain") !== "") {
  console.error("The working tree is dirty. Commit or stash first; this script checks out branches.");
  process.exit(1);
}

console.log(`base branch: ${base}`);
console.log(dryRun ? "dry run: nothing will be pushed\n" : "");

for (const scenario of scenarios) {
  console.log(`${scenario.branch}`);

  if (dryRun) {
    console.log(`  would branch from ${base}, write the scenario files, commit and open "${scenario.title}"`);
    continue;
  }

  git("checkout", "--quiet", base);
  git("pull", "--quiet", "--ff-only");
  git("checkout", "--quiet", "-B", scenario.branch);

  scenario.write();

  git("add", "--all");
  git("commit", "--quiet", "-m", scenario.title);
  git("push", "--quiet", "--force", "--set-upstream", "origin", scenario.branch);

  const existing = run("gh", [
    "pr",
    "list",
    "--head",
    scenario.branch,
    "--state",
    "open",
    "--json",
    "number",
    "--jq",
    "length",
  ]);

  if (existing !== "0") {
    console.log("  pull request already open, pushed an update");
  } else {
    run("gh", ["pr", "create", "--base", base, "--head", scenario.branch, "--title", scenario.title, "--body", scenario.body]);
    console.log("  pull request opened");
  }
}

git("checkout", "--quiet", base);
console.log("\nDone. Each pull request should now carry a check run named “repo-doctor / pr”.");
