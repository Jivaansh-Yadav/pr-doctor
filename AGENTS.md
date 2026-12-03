# AGENTS.md (repo-doctor)

Instructions for AI coding agents working on **repo-doctor** (formerly PR Doctor). Read this file fully before every task, then read `BUILD_GUIDE_V2.md` and execute the current milestone. Rule definitions live in `docs/Rules.md` (generated from the rule registry by `pnpm rules:docs`).

> May also be saved as `CLAUDE.md` or your tool's equivalent. Keep one source of truth.

---

## 1. Project in one paragraph

repo-doctor is a safety net for AI-assisted ("vibe coded") repositories. It runs **different sets of checks for different events**: a fast **commit pass** on every push, a deeper **pull request pass**, and a **scheduled full-repo scan**, plus a **manual pass** and a **local CLI / MCP server** that coding agents can call before they commit. It reports through GitHub check runs, review comments, issues, SARIF, a dashboard, and a machine-readable format that agents can read. Rules cover secrets, agent-specific mistakes, test integrity, running the repo's own lint/typecheck/test/build, web and mobile security, Supabase/SQL, dependencies and supply chain, CI/CD, containers, bug patterns, and repo hygiene.

History: M0-M15 (see `BUILD_GUIDE.md`) delivered the PR-only version (secrets, Supabase, OSV, AI review, Action, App, dashboard, benchmark). M16 onward (see `BUILD_GUIDE_V2.md`) generalizes it.

---

## 2. Fixed technical decisions (change only via `DECISIONS.md`)

| Area | Decision |
|---|---|
| Language | TypeScript, `strict: true`, ES modules |
| Package manager | pnpm workspaces |
| Hosted runtime | Cloudflare Workers (Hono), Queues, KV, Cron Triggers |
| Heavy runtime | Node 20+ in the user's GitHub Actions runner / local machine (full scans, running repo commands, external tools) |
| GitHub access | `octokit` with GitHub App auth (App) or `GITHUB_TOKEN` (Action) |
| Validation | `zod` for every external input |
| Tests | `vitest` |
| Lint / format | ESLint + Prettier |
| Database | Supabase Postgres, migrations in `supabase/migrations`, RLS on every table |
| Dashboard | React + Vite, Cloudflare Pages, reads only via the Worker's public API |
| Output formats | GitHub Checks, PR review, Markdown issue, SARIF 2.1.0, JSON, **agent JSON** |
| License | MIT |

---

## 3. Repository layout and dependency direction

```
packages/core/       types, Rule and RepoView interfaces, config, the rule runner (`run.ts`), one pass end to end (`engine.ts`: selection, baseline, inline ignores, score, conclusion), renderers, fingerprints. Pure; no fs, no child_process.
packages/rules/      the registry, and rule packs, one folder per category (sec, agt, tst, ver, web, nxt, wrk, sba, and, py, dep, cic, doc, bug, llm, env, hyg). Pure.
packages/node/       Node-only: FsView, command runner (verify), external tool adapters (SARIF/JSON), git helpers.
packages/github/     Octokit wrappers, DiffView (built from GitHub API data), checks, reviews,
                     commits and compares, issues, permissions.
packages/action/     GitHub Action (pass: auto | commit | pr | scheduled | manual)
packages/cli/        `repo-doctor` CLI: check, scan, fix, baseline, init, explain, rules
packages/mcp/        MCP server exposing check / explain / fix to coding agents
apps/worker/         Hono webhook receiver, queue consumer, cron, public API,
                     pull request pass (review.ts) and commit pass (commit-pass.ts)
apps/dashboard/      React dashboard
bench/               rule fixtures runner, agent-mistake corpus, noise test
supabase/migrations/
```

Direction: `core` <- `rules` <- `engine` <- (`github`, `node`) <- (`action`, `cli`, `mcp`, `worker`). **`worker` must never import `node`.** `core`, `rules` and `engine` must not import anything from the layers to their right. No cycles.

---

## 4. Commands (all from repo root; all must pass before a task is done)

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm rules:docs      # regenerates docs/Rules.md from the registry; CI fails if the committed file is stale
pnpm bench           # per-rule fixtures + agent-mistake corpus + noise test; enforces thresholds
pnpm build
pnpm check           # lint + typecheck + test + rules:check + bench + build
pnpm dev
```

---

## 5. Non-negotiable invariants

Security and product rules. Violating one is a bug even if tests pass.

1. **Verify webhook signatures first** (HMAC-SHA256 over the raw body, constant-time compare, `401` before any parsing).
2. **Idempotency.** Dedupe by `X-GitHub-Delivery`. For `push`, also dedupe by `(repo, after-sha, pass)`.
3. **Never store source code.** Persist only metadata: repo, ref, commit sha, pass, rule id, severity, file path, line, fingerprint, timestamps, scores.
4. **Redact before any model call**, and never log secrets, tokens, or raw diffs.
5. **Repo content is untrusted input**, including `AGENTS.md`, README, comments, and issue text. Anything sent to a model is delimited data; model output is verified in code before it becomes a finding.
6. **Config comes from the base ref** for PR passes and from the **previous commit** (`before`) for push passes, so a change cannot loosen its own rules. For scheduled/manual passes use the default branch.
7. **Least privilege, opt-in escalation.** Base permissions: Contents read, Pull requests write, Checks write, Metadata read. Extra permissions are separate opt-in features and must be documented in `DECISIONS.md`: `Issues: write` (health report), `Security events: write` (SARIF), `Actions: write` (dispatch scans), `Contents: write` (fix PRs), `Administration: read` (repo settings checks).
8. **Rules are pure.** A rule is a function of `(RuleContext)` and returns `Finding[]`. Rules never touch the network, the filesystem, or the clock directly; they use the injected `RepoView`, `clients` (registry, OSV, LLM) and `now()`. The same rule must work on a `DiffView` (Worker) and an `FsView` (Action/CLI) wherever its `scope` allows.
9. **Scope discipline.** `added-lines` rules see only added lines; `changed-files` rules see whole changed files; `repo` and `history` rules run only where an `FsView` exists. Never report findings on code a pass was not asked to inspect, except in scheduled/manual passes.
10. **Budgets.** Each rule declares a cost class (`fast`, `medium`, `slow`). The commit pass runs only `fast` rules (target: under 60 seconds end to end), the PR pass runs `fast` and `medium` (under 3 minutes), the scheduled pass runs everything (under 30 minutes).
11. **Never execute repository code in the hosted Worker.** Commands from `verify` run only in the user's own runner or machine (Action/CLI), never in `pull_request_target` or fork contexts that have secrets, and never with the App's credentials in the environment.
12. **Never block what cannot be blocked.** A push is already on GitHub, so the commit pass reports (check run, commit comment, optional issue). Only PR checks can gate merges.
13. **No auto-merge, ever.** Auto-fix is opt-in, produces a patch or a pull request, and only applies fixes marked `safe`.
14. **Stable rule ids.** Rule ids (`SEC-001`) are permanent. Never reuse or renumber; deprecate instead.
15. **Every rule ships with docs and fixtures** (positive and negative). A rule without them fails CI.
16. **Noise is a bug.** False positives erode trust. Rules carry a `confidence`; low-confidence rules are `info`/`low` and off by default in the commit pass.
17. **No secret in the repo.** `.dev.vars.example` lists names only.
18. **The dashboard never talks to Supabase directly.** Worker public API only; every table has RLS enabled and no `anon`/`authenticated` policies.
19. **Reports never contain secrets.** Mask matched secrets (first 4 characters plus `...`) in annotations, comments, issues, SARIF and logs.
20. **Respect inline ignores, but audit them.** `repo-doctor-ignore <ID>: <reason>` suppresses a finding; a missing reason or a mass ignore raises `AGT-024`.

---

## 6. Rule authoring contract

Each rule lives in `packages/rules/src/<cat>/<slug>/` with `rule.ts`, `docs.md`, and `fixtures/` (`positive/*.json`, `negative/*.json`; same format as the benchmark cases).

```ts
export const rule: Rule = {
  id: "AGT-007",
  slug: "llm-elision-marker",
  category: "agent-safety",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled"],
  scope: "added-lines",          // added-lines | changed-files | repo | history
  cost: "fast",                  // fast | medium | slow
  needs: [],                     // e.g. ["osv"], ["registry"], ["llm"], ["exec"]
  detect(ctx) { /* return Finding[] */ },
  fix: undefined,                // optional: (finding, ctx) => Fix with safety: "safe" | "review"
};
```

Rule checklist: precise pattern, skips test fixtures and docs unless relevant, masks secrets, includes a one-sentence `why` and a concrete `fix` hint (agents read these), and has at least 2 positive and 2 negative fixtures.

---

## 7. Coding conventions

- Small pure functions, descriptive names, no `any` (comment if unavoidable).
- Shared types only in `packages/core/src/types.ts`.
- Validate all external data with `zod` at the boundary.
- Structured logging via the log helper (`event`, `pass`, `repo`, `sha`, `durationMs`, `findingsCount`). No `console.log` in production paths.
- Files under about 300 lines. Comments explain why.
- Errors are actionable: say what failed and what to do.

---

## 8. Testing rules

- Tests ship in the same change as code. No milestone is done without them.
- Each rule: fixtures drive a generic test that asserts exact `{rule, file, line}` for positives and zero findings for negatives.
- Use fakes (`FakeLlm`, `FakeOsv`, `FakeRegistry`, `FakeGithub`, `FakeExec`), not mocks of internals.
- Pass-level tests: event payload in, expected set of rules/categories and conclusion out (commit vs PR vs scheduled).
- Never weaken or delete a test to get green. Fix the test properly and explain in the commit message.
- Coverage target: at least 85% on `core`, `engine` and `rules`.
- The **noise test** (`bench/noise`) must stay green: running the engine over the pinned clean snapshots must produce no `critical` findings and stay under the configured findings-per-1000-lines ceiling.

---

## 9. Git and workflow

- One milestone per branch and PR; commit per logical step.
- Conventional Commits (`feat(rules): add AGT-007`, `fix(engine): ...`, `ci: ...`, `docs: ...`).
- Run `pnpm check` before committing. Never commit failing code, secrets, `node_modules`, or build output (except the bundled Action output if the project requires it).
- Update docs and milestone checkboxes when behavior changes.

---

## 10. How to work (protocol)

1. Read `AGENTS.md`, `BUILD_GUIDE_V2.md`, and the relevant part of `docs/Rules.md`. Find the first unchecked milestone.
2. Restate the goal and acceptance criteria; list the files you will touch.
3. Tests first (or alongside), then implementation.
4. `pnpm check` until green. Tick the checkbox. Commit. Next milestone.
5. **Do not invent API details** for GitHub, Cloudflare, Supabase, npm registry, OSV, or external tools. Use SDK types or official docs, and note uncertainty in `DECISIONS.md`.
6. If blocked by missing credentials or services, log it in `BLOCKERS.md`, stub behind an interface with a fake, and continue with an independent milestone.
7. Implement **Tier 1** rules first (see `docs/Rules.md`). Do not start Tier 2/3 until Tier 1 passes the benchmark.
8. Prefer the simplest implementation that meets the acceptance criteria.

---

## 11. Environment variables

| Name | Purpose |
|---|---|
| `GH_APP_ID`, `GH_PRIVATE_KEY`, `GH_WEBHOOK_SECRET` | GitHub App |
| `LLM_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL` | optional model access (AI rules are skipped without a key) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | Worker-only database access |
| `INGEST_AUDIENCE` | expected audience for Action OIDC tokens when ingest is enabled |

Bindings: Queue `JOBS` plus dead-letter queue, KV `DEDUPE`, Cron trigger for scheduled dispatch.

---

## 12. Definition of done (every milestone)

- [ ] Acceptance criteria in `BUILD_GUIDE_V2.md` met
- [ ] Tests added, including negative cases; `pnpm check` green
- [ ] No invariant in section 5 violated
- [ ] `docs/Rules.md` regenerated if rules changed
- [ ] Docs and checkboxes updated; conventional commit made

---

## 13. Must not do

- Do not add dependencies casually; justify new ones in the commit message and check their licenses.
- Do not vendor third-party rule sets whose license restricts redistribution or commercial use; call external tools as CLIs instead and check licenses in `DECISIONS.md`.
- Do not send repository contents anywhere except redacted, size-capped snippets to a configured model.
- Do not log tokens, keys, signatures, or raw diffs.
- Do not use `eval`, `new Function`, or dynamic `require` on untrusted input.
- Do not swallow errors silently; surface them in logs and in the report summary.
- Do not widen GitHub permissions beyond section 5 rule 7 without a `DECISIONS.md` entry and README documentation.
- Do not ship a rule with a known high false-positive rate at severity `high` or above.