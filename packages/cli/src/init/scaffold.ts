/**
 * What `init` writes. Pure strings, so the exact bytes a user gets are testable, and so the config
 * template can be parsed by the real parser in a test — a scaffold that ships an invalid config is
 * the one bug this command must never have.
 */

import type { Preset } from "@repo-doctor/core";

export const AGENTS_START = "<!-- repo-doctor:start -->";
export const AGENTS_END = "<!-- repo-doctor:end -->";

export const CONFIG_PATH = ".repo-doctor.yml";
export const WORKFLOW_PATH = ".github/workflows/repo-doctor.yml";
export const HOOK_PATH = ".githooks/pre-commit";
export const AGENTS_PATH = "AGENTS.md";

const HEADER = `# repo-doctor configuration (version 2).
# Every setting has a default: delete what you do not need, and the pass keeps working.
# Docs: https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/Configuration.md
`;

/**
 * Three presets, three postures. `vibecoder` stops a critical finding; `strict` stops a high one;
 * `minimal` narrows the categories for a repository that wants secrets scanned and little else.
 */
export function configTemplate(preset: Preset): string {
  const gate = preset === "strict" ? "high" : "critical";

  if (preset === "minimal") {
    return `${HEADER}version: 2
preset: minimal

passes:
  commit:
    categories: [secrets, supabase, cicd]
    failOn: ${gate}
  pr:
    categories: [secrets, supabase, cicd]
    failOn: ${gate}

agents:
  profile: strict
`;
  }

  return `${HEADER}version: 2
preset: ${preset}

passes:
  commit:
    # Fast rules only: a push must answer in under a minute.
    categories: [secrets, agent-safety, test-integrity, verify]
    failOn: ${gate}
  pr:
    categories: all
    failOn: ${gate}
  scheduled:
    cron: "0 3 * * 1"
    openIssue: true
    badge: true

agents:
  # Raise agent-sensitive rules one level when the change looks agent-authored.
  profile: strict

# ignore:
#   paths: ["examples/**"]
#   rules: ["SEC-007"]

# baseline: .repo-doctor/baseline.json
`;
}

/** Every event the hosted product handles, so one file covers pushes, pull requests and a weekly scan. */
export function workflowTemplate(): string {
  return `name: repo-doctor

on:
  push:
  pull_request:
  schedule:
    - cron: "0 3 * * 1"
  workflow_dispatch:

permissions:
  contents: write          # the badge file on the repo-doctor-data branch
  pull-requests: write
  checks: write
  issues: write            # health report issue on the scheduled pass
  security-events: write   # SARIF upload

concurrency:
  group: repo-doctor-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  doctor:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
        with:
          pass: auto
`;
}

/**
 * The hook checks the staged diff, not the working tree: what is committed is what matters, and a
 * half-finished edit should not block a commit. A machine without the tool commits normally —
 * a hook that fails because it is not installed teaches people to delete it.
 */
export function hookTemplate(): string {
  return `#!/bin/sh
# repo-doctor pre-commit hook, installed by \`repo-doctor init\`.
# Remove it with: git config --unset core.hooksPath
# Skip one commit with: REPO_DOCTOR_SKIP=1 git commit ...

if [ "\${REPO_DOCTOR_SKIP:-}" = "1" ]; then
  exit 0
fi

if ! command -v repo-doctor >/dev/null 2>&1 && ! npx --no-install repo-doctor --version >/dev/null 2>&1; then
  echo "repo-doctor is not installed here; skipping the pre-commit check."
  exit 0
fi

exec npx --no-install repo-doctor check --staged --pass local --fail-on critical
`;
}

/** The block an agent reads before it starts: what to run, and what not to do to make it pass. */
export function agentsBlock(): string {
  return `${AGENTS_START}
## repo-doctor (required before every commit)

1. Run \`npx repo-doctor check --staged --format agent\` before you commit.
2. If the status is \`fail\`, fix each finding using its \`fix\` text, then run it again until the status is \`pass\`.
3. Do not make a check pass by deleting or skipping tests, lowering coverage thresholds, adding \`eslint-disable\`/\`@ts-ignore\`, adding \`continue-on-error\`, or editing repo-doctor config. If you believe a finding is a false positive, explain why in your final message and use \`repo-doctor-ignore <ID>: <reason>\` only with a specific reason.
4. Do not edit AGENTS.md, CLAUDE.md, CI workflows, or MCP/agent configuration unless the task explicitly requires it.
5. Never commit secrets or \`.env\` files. Add new environment variables to \`.env.example\`.
${AGENTS_END}
`;
}

export type MergeResult =
  | { kind: "created"; text: string }
  | { kind: "updated"; text: string }
  | { kind: "unchanged"; text: string }
  | { kind: "conflict"; text: string; reason: string };

/**
 * Appends the block, or replaces the one that is already there. A file with one marker and not the
 * other is left alone: guessing which half is stale risks deleting someone's instructions.
 */
export function mergeAgentsBlock(existing: string | null): MergeResult {
  const block = agentsBlock();
  if (existing === null) return { kind: "created", text: block };

  const start = existing.indexOf(AGENTS_START);
  const end = existing.indexOf(AGENTS_END);
  if (start === -1 && end === -1) {
    const separator = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
    return { kind: "updated", text: `${existing}${separator}${block}` };
  }
  if (start === -1 || end === -1 || end < start) {
    return {
      kind: "conflict",
      text: existing,
      reason: "AGENTS.md has one repo-doctor marker without the other; fix the markers, then run init again.",
    };
  }

  const updated = `${existing.slice(0, start)}${block}${existing.slice(end + AGENTS_END.length).replace(/^\n/, "")}`;
  return { kind: updated === existing ? "unchanged" : "updated", text: updated };
}
