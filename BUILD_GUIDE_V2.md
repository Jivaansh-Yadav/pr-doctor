# BUILD_GUIDE_V2.md: from PR Doctor to repo-doctor

Continuation of `BUILD_GUIDE.md` (M0-M15 are done). Rules of engagement are in `AGENTS.md`; read it first. Rule definitions are in `RULES.md`. Work through milestones **in order** unless the MVP cut below says otherwise. Tick a box only when its acceptance criteria are met and `pnpm check` passes.

**Kickoff prompt for the agent:**

> Read `AGENTS.md`, `BUILD_GUIDE_V2.md` and `RULES.md`. M0-M15 are complete. Find the first unchecked milestone in V2 and complete it following AGENTS.md section 10. Stop after each milestone and summarize what changed, what you tested, and anything added to `DECISIONS.md` or `BLOCKERS.md`.

**Milestone checklist**

- [x] M16 Rename and config v2
- [x] M17 Rule framework, RepoView, registry (migrate existing analyzers to rules)
- [x] M18 Pass system, profiles, baseline, inline ignores
- [x] M19 Commit pass (push webhook)
- [x] M20 Scheduled / full-scan pass
- [x] M21 CLI, agent output format, hooks, `init`
- [x] M22 Rule pack: agent safety (AGT)
- [x] M23 Rule pack: test integrity and verify (TST, VER)
- [ ] M24 Rule pack: web, Next.js, Workers, LLM, env (WEB, NXT, WRK, LLM, ENV)
- [ ] M25 Rule pack: Supabase and database (SBA)
- [ ] M26 Rule pack: dependencies and supply chain (DEP)
- [ ] M27 Rule pack: CI/CD and containers (CIC, DOC)
- [ ] M28 Rule pack: bug patterns and import graph (BUG)
- [ ] M29 External tool adapters (gitleaks, OSV-Scanner, Trivy, actionlint, zizmor, Semgrep)
- [ ] M30 Rule pack: repo hygiene and repository settings (HYG)
- [ ] M31 Rule packs: Android/Kotlin and Python (AND, PY)
- [ ] M32 Auto-fix engine
- [ ] M33 MCP server for coding agents
- [ ] M34 Dashboard v2
- [ ] M35 Benchmark v2, noise test, launch docs

**MVP cut (recommended order if time is short):** M16 -> M17 -> M18 -> M19 -> M21 -> M22 -> M23 -> M20 -> M27 -> M26 -> M34 (thin) -> M35. Everything else is a stretch. Ship fewer, better rules rather than many noisy ones.

---

## The pass model

| Pass        | Triggered by                                                | Scope                                             | Rule cost allowed     | Budget       | Outputs                                                                                                                                     |
| ----------- | ----------------------------------------------------------- | ------------------------------------------------- | --------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `commit`    | `push` to any branch (App webhook or Action)                | each pushed commit's diff; aggregated per push    | `fast`                | under 60 s   | check run `repo-doctor / commit` on the head commit, per-commit attribution, commit comment for criticals on default branch, optional issue |
| `pr`        | `pull_request` opened/synchronize/reopened/ready_for_review | full PR diff vs base, plus changed files          | `fast`, `medium`      | under 3 min  | check run `repo-doctor / pr`, annotations, review with suggestions, score                                                                   |
| `scheduled` | cron (weekly default) or `workflow_dispatch`                | **whole repository** (and optionally git history) | all                   | under 30 min | health report issue, SARIF upload, step summary, trend data, badge JSON                                                                     |
| `manual`    | `/repodoctor scan`, `workflow_dispatch`, CLI `scan`         | like `scheduled`                                  | all                   | none         | same as scheduled                                                                                                                           |
| `local`     | CLI `check` / pre-commit hook / MCP tool                    | staged files or working tree                      | `fast` (configurable) | seconds      | terminal output, `--format agent` JSON                                                                                                      |

Commit and PR passes report **new** findings only (diff plus baseline). The scheduled pass reports **everything not baselined**, plus "new since last scan" and trend.

If a push belongs to a branch with an open PR, the commit pass still runs (fast rules only) but uses a distinct check name so results do not collide with the PR pass.

---

## Shared contracts v2 (create in M17; supersede v1 types)

`packages/core/src/types.ts`

```ts
export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Pass = "commit" | "pr" | "scheduled" | "manual" | "local";
export type Category =
  | "secrets"
  | "agent-safety"
  | "test-integrity"
  | "verify"
  | "web"
  | "nextjs"
  | "workers"
  | "supabase"
  | "android"
  | "python"
  | "dependencies"
  | "cicd"
  | "containers"
  | "bugs"
  | "llm"
  | "env"
  | "hygiene";
export type Scope = "added-lines" | "changed-files" | "repo" | "history";
export type Cost = "fast" | "medium" | "slow";
export type Need = "osv" | "registry" | "llm" | "exec" | "github-api";

export interface Finding {
  id: string; // fingerprint: first 16 hex of sha256(ruleId|file|normalizedLine); stable across line moves
  ruleId: string; // "AGT-007"
  category: Category;
  severity: Severity;
  confidence: "high" | "medium" | "low";
  file: string;
  line: number;
  endLine?: number;
  title: string;
  why: string; // one sentence, shown to humans and agents
  fixHint: string; // concrete instruction an agent can follow
  fix?: Fix;
  pass: Pass;
  introducedIn?: string; // commit sha (commit/pr passes)
  baselined?: boolean;
}
export interface Fix {
  safety: "safe" | "review";
  edits: { file: string; line: number; replacement: string }[];
}

export interface RepoView {
  // implemented by DiffView (github pkg) and FsView (node pkg)
  kind: "diff" | "fs";
  files(): Promise<FileInfo[]>; // changed files (diff) or all tracked files (fs)
  read(path: string): Promise<string | null>;
  added(path: string): Promise<AddedLine[]>; // empty for fs scans of unchanged files
  isChanged(path: string): boolean;
  commit?: CommitInfo; // present in commit/pr passes
  listCommits?(): Promise<CommitInfo[]>;
  exec?(cmd: string, opts: { timeoutSec: number }): Promise<ExecResult>; // fs only
}
export interface CommitInfo {
  sha: string;
  message: string;
  authorName: string;
  authorEmail: string;
  trailers: string[];
  branch?: string;
  files: string[];
}

export interface RuleContext {
  pass: Pass;
  view: RepoView;
  config: ResolvedConfig;
  now(): Date;
  clients: { osv?: OsvClient; registry?: RegistryClient; llm?: LlmClient; github?: GithubClient };
  agentAuthored: boolean; // set by agent detection (M19)
}
export interface Rule {
  id: string;
  slug: string;
  category: Category;
  severity: Severity;
  confidence: "high" | "medium" | "low";
  passes: Pass[];
  scope: Scope;
  cost: Cost;
  needs: Need[];
  tier: 1 | 2 | 3;
  detect(ctx: RuleContext): Promise<Finding[]> | Finding[];
  fix?(finding: Finding, ctx: RuleContext): Fix | undefined;
}
export interface RegistryClient {
  // npm registry (and later PyPI)
  getPackage(
    name: string,
  ): Promise<{
    exists: boolean;
    createdAt?: string;
    latest?: string;
    latestPublishedAt?: string;
    deprecated?: string;
    license?: string;
    hasInstallScripts?: boolean;
    weeklyDownloads?: number;
  } | null>;
}
```

### Config v2 (`.repo-doctor.yml`; also read legacy `.prdoctor.yml` with a deprecation note)

```yaml
version: 2
preset: vibecoder # vibecoder | strict | minimal
passes:
  commit:
    {
      categories: [secrets, agent-safety, test-integrity, verify],
      failOn: critical,
      minConfidence: high,
    }
  pr: { categories: all, failOn: high, minConfidence: medium }
  scheduled:
    {
      cron: "0 3 * * 1",
      categories: all,
      scope: repo,
      history: false,
      openIssue: true,
      failOn: never,
    }
rules:
  AGT-016: { severity: medium, options: { maxFiles: 40, maxLines: 1500 } }
  WEB-024: off
verify:
  commands:
    { lint: "pnpm lint", typecheck: "pnpm typecheck", test: "pnpm test", build: "pnpm build" }
  timeoutSec: 600
agents:
  detect:
    {
      branchPrefixes: ["claude/", "copilot/", "cursor/", "codex/", "agent/"],
      trailers: ["Co-authored-by: Claude", "Co-authored-by: Copilot", "Generated with"],
    }
  profile: strict # extra rules/severity bump when agentAuthored
ignore: { paths: ["bench/cases/**", "**/fixtures/**"], rules: [] }
baseline: .repo-doctor/baseline.json
```

Presets:

- `minimal`: secrets, Supabase RLS, critical CI issues only.
- `vibecoder` (default): all Tier 1 and 2 rules, agent-safety and test-integrity enabled everywhere, `verify` on.
- `strict`: everything, `failOn: high` on PR and commit.

---

## M16 Rename and config v2

**Do:** rename packages `@prdoctor/*` to `@repo-doctor/*`; update README title, Action name, CLI binary name, slash command (`/repodoctor`, keep `/prdoctor` as an alias), check names (`repo-doctor / commit|pr|scan`). Implement config v2 parsing with `zod`, presets, per-rule overrides (`off` | severity | options), and legacy `.prdoctor.yml` mapping to v2 with a warning note. Before choosing the final public name, check npm and GitHub for collisions and record the decision in `DECISIONS.md`.

**Tests:** v1 file maps to v2 equivalent; unknown keys warn; invalid values fall back to defaults; preset expansion.
**Acceptance:** existing M0-M15 behavior unchanged and tests still pass.

---

## M17 Rule framework, RepoView, registry

**Do:**

1. Create `packages/rules` and move each existing analyzer behavior into individual rules with permanent ids: secrets -> `SEC-001..011`, Supabase -> `SBA-001..005`, dependencies -> `DEP-001`, AI review -> `AIR-001` (a special rule with `needs: ["llm"]`). Keep old rule slugs as aliases in output for one release.
2. Implement the `Rule` interface and a registry (`registry.ts`) that auto-collects rules, validates metadata (unique ids, required docs and fixtures), and exposes `selectRules({ pass, categories, cost, minConfidence, config })`.
3. Implement `DiffView` (in `packages/github`) and a test `MemoryView`. `FsView` comes in M20.
4. Convert the existing benchmark cases to the shared fixture format; add a generic fixture test that runs every rule's `fixtures/` automatically.
5. `pnpm rules:docs` generates `RULES.md` rows (id, catches, severity, passes, scope, cost, tier) from the registry; `--check` fails if stale.

**Tests:** registry validation failures (duplicate id, missing fixture), selection by pass/cost/confidence, aliasing.
**Acceptance:** all M0-M15 benchmark results are reproduced through the rule framework; no behavior regression.

---

## M18 Pass system, profiles, baseline, inline ignores

**Do:**

1. `engine.runPass({ pass, view, config, clients, baseline })` selects rules via the registry, runs them in parallel with per-rule timeouts and `allSettled` (a failing rule adds a note, never crashes the pass), merges and de-duplicates by fingerprint, applies `ignore.paths`, rule overrides, `minConfidence`, baseline suppression, and inline ignores, then scores and picks a conclusion using `passes.<pass>.failOn`.
2. **Baseline:** `.repo-doctor/baseline.json` stores `{ version, createdAt, fingerprints: string[] }`. Commit/PR passes suppress baselined findings (mark `baselined: true`, exclude from conclusion). Scheduled pass reports totals plus "new since baseline".
3. **Inline ignores:** `repo-doctor-ignore SEC-011: reason text` in a comment on the same or preceding line. Parse across `//`, `#`, `--`, `<!-- -->`. Suppress the finding; emit `AGT-024` when the reason is missing or too short, or when more than N ignores are added in one change.
4. **Agent profile:** when `ctx.agentAuthored` is true and `agents.profile = strict`, bump rules tagged `agentSensitive` by one severity level and include `low` confidence findings in the report (but not in the conclusion).
5. Score: `100 - (25*critical + 10*high + 3*medium + 1*low)`, floored at 0; `info` does not score.

**Tests:** pass selection matrix (commit excludes `medium` cost rules; scheduled includes all), baseline suppression, inline ignore with/without reason, agent profile bump, rule timeout handling.
**Acceptance:** one engine call produces different rule sets per pass, verified by tests.

---

## M19 Commit pass (push webhook)

**Do (App mode; the Action equivalent is in M21):**

1. Subscribe to the `push` event. Handle: new branch (`before` all zeros), force push (`forced: true`), branch deletion (ignore), tags (ignore unless configured), and pushes of many commits (cap per-commit analysis at 20; analyze the aggregate compare for the rest and say so).
2. Fetch changes: aggregate via the compare endpoint (`before...after`), and per commit via the commit endpoint for attribution. Build a `DiffView` with `CommitInfo` (message, author, trailers, branch).
3. **Agent detection:** `agentAuthored = true` when the branch matches `agents.detect.branchPrefixes`, the author/committer is a known bot, or a trailer or message matches `agents.detect.trailers`. Record it in the report ("agent-authored commit").
4. Read config from the `before` commit (invariant 6). Run `engine.runPass({ pass: "commit" })`.
5. **Attribution:** map each finding to the earliest commit in the push whose diff added the line (`introducedIn`).
6. **Publish:** a check run `repo-doctor / commit` on the head commit (summary lists findings with commit shas). Option `perCommitChecks: true` also creates a check run on each commit. For `critical` findings on the default branch, add a commit comment on the introducing commit and (if enabled) open or update one issue labeled `repo-doctor` titled "Critical finding on <branch>". Never open duplicate issues (match by fingerprint).
7. Dedupe by `(repo, after, pass)`; skip when a newer push already superseded the head (check the ref's current sha before publishing).
8. Persist metadata (M10 schema extended: add `pass`, `ref`, `commit_sha`, `agent_authored` columns via migration `0003`).

**Tests:** new branch, force push, delete push, 25-commit push (cap and note), attribution to the right commit, agent detection by branch/trailer/bot, config read from `before`, duplicate delivery, superseded head.
**Acceptance:** pushing a commit with a fake secret produces a failed `repo-doctor / commit` check on that commit within the time budget.

---

## M20 Scheduled / full-scan pass

**Why in the runner, not the Worker:** full scans need a filesystem, CLI tools, and CPU time that Workers do not offer, so they run in the user's GitHub Actions runner (generous limits). The Worker only coordinates.

**Do:**

1. Implement `FsView` in `packages/node`: lists tracked files (`git ls-files`), reads files, respects `.gitignore` and `ignore.paths`, skips binaries and files over a size cap, provides `exec` (used by verify rules) with timeouts and a minimal environment (no secrets passed through).
2. Action `pass: scheduled` (and `manual`): checkout with `fetch-depth: 0`, run all rules with scope `repo` (and `history` when enabled), apply baseline, compute score and trend.
3. **Outputs:** (a) one **Repo Health Report** issue, created once and updated each run, labeled `repo-doctor` (score, category breakdown, top 10 findings, new since last scan, trend arrow); (b) SARIF 2.1.0 uploaded to code scanning (`security-events: write`); (c) job summary markdown; (d) `repo-doctor-badge.json` (shields.io endpoint format) written to an orphan branch `repo-doctor-data` for public repos.
4. **App-side scheduling (optional):** Worker Cron Trigger iterates installations with scheduled scans enabled and dispatches the repo's `repo-doctor` workflow via `workflow_dispatch` (needs `Actions: write`; opt-in). Without it, the Action's own `schedule:` trigger runs.
5. **Ingest (optional):** the Action POSTs result metadata to the Worker `/api/ingest`, authenticated with the GitHub Actions OIDC token (`id-token: write`); the Worker verifies the JWT against GitHub's JWKS, checks `repository` and `aud` claims, then stores metadata only.
6. Trend: store a score per scan; compare with the previous scan for "new" and "fixed" counts.

**Tests:** FsView on a fixture repo, binary and size skipping, issue create-then-update (no duplicates), SARIF schema validity (`zod` or JSON schema), baseline interplay, OIDC verification (valid, wrong repo, wrong audience, expired).
**Acceptance:** a scheduled run on a fixture repo produces one issue, a valid SARIF file, and a badge JSON.

**Done:** items 1, 2, 3 and 6. `FsView` already existed from M21 (`git ls-files`, binary and size caps, `.gitignore`, `exec` behind `allowExec`). New: `packages/core/src/health.ts` (report, hidden snapshot marker, badge JSON), `packages/github/src/issues.ts` (`upsertIssue`, duplicates closed), `packages/github/src/data-branch.ts` (orphan branch via blob/tree/commit/ref, no commit when the blob is unchanged), `packages/action/src/health.ts` (issue + badge + job summary, every failure a note), wired into `scan.ts` before the check run so the notes reach it. Config gained `passes.scheduled.badge`.
**Deferred:** items 4 and 5 — the Worker cron dispatch and the OIDC ingest. Both are marked optional above and both need infrastructure the MVP does not otherwise use (an `Actions: write` installation token, a JWKS verifier, a metadata table); the Action's own `schedule:` trigger already runs the scan without either. `history` stays `false` until there are history rules to read it.

**Follow-up: the first real scan.** The workflow's first dispatch reported `0/100` on this repository: 25 findings, 22 of them critical, and every critical was a false positive. `AGT-022` matched `AGENTS_PATH` in a `writeFile` call, `SEC-003` matched the `REPLACE_ME` private key in `.dev.vars.example`, and the remaining twenty were credential-shaped literals in tests and the demo script, which the `pr` pass never reads because it only reads added lines. All three are fixed at the rule (`AGT-022` no longer treats `agent` as model context, template files are read like documentation, `AGT-007` honours a negation before its marker phrase), the literals are assembled from parts, and `pnpm scan:local` now runs the scheduled pass in the terminal, so the next false positive appears there instead of in CI.

---

## M21 CLI, agent output format, hooks, init

**Commands** (`packages/cli`, binary `repo-doctor`):

```
repo-doctor check [--staged|--diff <base>|--paths a b] [--pass commit|pr|local] [--format text|json|agent|sarif|md] [--fail-on critical|high|never]
repo-doctor scan  [--history] [--format ...]            # full repo, like the scheduled pass
repo-doctor fix   [--rule ID] [--dry-run]               # applies only fixes with safety "safe"
repo-doctor baseline [update|show]
repo-doctor explain <rule-id|finding-id>
repo-doctor rules [--category c] [--tier n]
repo-doctor init  [--preset vibecoder|strict|minimal] [--no-hook] [--no-workflow] [--no-agents-md]
```

Exit codes: `0` clean (or only below threshold), `1` findings at or above threshold, `2` usage/config error, `3` degraded or internal error (still prints what it has).

**Agent format** (`--format agent`): compact JSON designed for LLM consumption, no ANSI, stable keys:

```json
{
  "status": "fail",
  "pass": "local",
  "score": 62,
  "summary": "2 critical, 1 high. Fix critical findings before committing.",
  "findings": [
    {
      "id": "a1b2c3d4e5f60718",
      "rule": "TST-001",
      "severity": "high",
      "file": "src/auth/login.test.ts",
      "line": 1,
      "why": "A test file was deleted in this change.",
      "fix": "Restore the test or replace it with an equivalent. Do not delete tests to make a build pass.",
      "autofix": false
    }
  ],
  "next": "Run `repo-doctor check --staged --format agent` again after fixing."
}
```

**`init` scaffolds (idempotent, never overwrites without `--force`):**

1. `.repo-doctor.yml` from the preset.
2. `.github/workflows/repo-doctor.yml` (see Appendix A) with all triggers.
3. `.githooks/pre-commit` running `repo-doctor check --staged --pass local --fail-on critical` and `git config core.hooksPath .githooks` (document how to opt out).
4. An `AGENTS.md` block (create the file if missing, otherwise append between markers `<!-- repo-doctor:start -->` and `<!-- repo-doctor:end -->`) with the agent instructions in Appendix B.
5. `.repo-doctor/baseline.json` from a first scan, if the user agrees (`--baseline`).

**Action:** extend `packages/action` with `pass: auto`, which maps `push` -> `commit`, `pull_request` -> `pr`, `schedule` -> `scheduled`, `workflow_dispatch` -> `manual`. For `push`, use `github.event.before` and `after`, handling new branches and force pushes like M19.

**Tests:** each command's happy path and exit codes; `agent` format snapshot and schema; `init` idempotency; hook script; `pass: auto` mapping for each event payload fixture.
**Acceptance:** in a fresh repo, `npx repo-doctor init` followed by committing a fake secret is blocked locally by the hook and flagged in CI.

---

## M22 Rule pack: agent safety (AGT)

Implement Tier 1 AGT rules from `RULES.md`, then Tier 2. Special notes:

- **AGT-004 (hallucinated dependency):** `RegistryClient.getPackage(name)` returns `null` or `exists: false` -> `critical`. Only check names newly added in the change. Tolerate network failure with a note, never a false `critical`.
- **AGT-002 (hidden Unicode):** detect zero-width characters, bidirectional controls (U+202A-202E, U+2066-2069), and Unicode tag characters in code, docs, and config; report the code point names, not the raw characters.
- **AGT-001:** changes to agent instruction/config files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.cursor/**`, `.github/copilot-instructions.md`, `.claude/**`, `.windsurfrules`, MCP config files) always require human review, because they can silently change what an agent is allowed to do. Severity `high` in the PR pass, `info` in the commit pass.
- **AGT-007 (elision markers):** patterns such as "... existing code ...", "rest of the implementation", "same as before" inside source files. Exclude markdown prose and test fixtures.
- **AGT-022:** model output flowing into `eval`, `exec`, SQL, or file paths.

**Acceptance:** each rule has at least 2 positive and 2 negative fixtures; all Tier 1 AGT rules pass the benchmark.

---

## M23 Rule pack: test integrity and verify (TST, VER)

- **TST rules** inspect diffs: deleted tests, added `.skip`/`.only`, net assertion removal, lowered coverage thresholds, relaxed lint/TS settings, `continue-on-error`/`|| true` added to CI.
- **Assertion counting:** language-aware patterns (`expect(`, `assert`, `assert.`, `should`, `XCTAssert`, `assertEquals`). Compare added vs removed counts per test file.
- **VER rules** (`needs: ["exec"]`, fs only): detect package manager and scripts; run `install --frozen-lockfile` (or equivalent), then `lint`, `typecheck`, `test`, `build` in order. Capture the last N lines of failing output, redact secrets, and report one finding per failing command with a `fixHint` pointing at the first error. Honor `verify.commands` overrides and `timeoutSec`.
- **Safety:** VER rules never run in the Worker, never in fork-with-secrets contexts, and receive a minimal environment.
- **Test count regression:** run the test command with a JSON/summary reporter when supported, compare with the base; flag decreases.

**Acceptance:** a commit that deletes a failing test is flagged `TST-001` and `TST-003`; a commit that breaks the build produces `VER-004` with the first error line.

---

## M24 Rule pack: web, Next.js, Workers, LLM, env

Implement Tier 1 then Tier 2 rules for WEB, NXT, WRK, LLM, ENV. Use a tolerant tokenizer or `tree-sitter` WASM if available; otherwise regex with strong exclusions (tests, docs, fixtures, vendored). Heuristic rules (for example "route handler without auth check") must have `confidence: low`, severity at most `medium`, and may use the AI reviewer for confirmation (verified by the M8 mechanism) before being promoted.
**Acceptance:** `NXT-001` flags `NEXT_PUBLIC_*` variables whose names look like secrets; `WRK-001` flags secret-looking keys in `wrangler.toml [vars]`; negatives include legitimate public keys (for example a Supabase anon key variable).

---

## M25 Rule pack: Supabase and database (SBA)

Extend M3 with the rules in `RULES.md`: `security definer` without fixed `search_path`, views without `security_invoker`, destructive migrations, edited historical migrations, `verify_jwt = false`, weak auth config in `config.toml`, storage without policies, etc. SQL handling: tolerant statement splitter that understands dollar-quoted bodies and comments.
**Acceptance:** zero false positives on the negative fixtures; repo scans cross-check tables across **all** migrations (RLS enabled in an earlier file counts), which removes the PR-mode ambiguity.

---

## M26 Rule pack: dependencies and supply chain (DEP)

- Implement `RegistryClient` against the npm registry (keep network code in `packages/node` and a Worker-safe variant in `packages/github` or a shared fetch-based module). Cache per invocation.
- Rules: deprecated, unmaintained, install scripts, git/URL deps, unpinned ranges, missing/out-of-sync lockfile, lockfile-only change, non-registry resolved hosts, license incompatibility (project license from `package.json`/`LICENSE`; copyleft deps in a permissive project), duplicate majors.
- Full-lockfile advisory scan in the scheduled pass via OSV batch queries (or adapter in M29).
  **Acceptance:** `FakeRegistry` drives all rules; network failures degrade to notes.

---

## M27 Rule pack: CI/CD and containers (CIC, DOC)

Native parsing of `.github/workflows/*.yml` (YAML with `yaml` library, keeping line numbers via the document's range info) for: unpinned actions, missing/broad `permissions`, `pull_request_target` with head checkout, script injection through `${{ github.event.* }}` in `run:`, `secrets: inherit`, self-hosted runners on public repos, missing `timeout-minutes`, artifact leaks, `persist-credentials`. Dockerfile and compose parsing for the DOC rules. Auto-fixes: add `permissions: contents: read`, pin actions to a SHA (requires a lookup, `safety: review`).
**Acceptance:** every CIC Tier 1 rule validated against crafted workflow fixtures, including the classic script-injection and `pull_request_target` examples.

---

## M28 Rule pack: bug patterns and import graph (BUG)

- Pattern rules (empty catch, missing `res.ok`, leftover debug statements, async callbacks in `forEach`, listener/interval leaks, money in floats).
- **Import graph rules** reuse the parser from the reposi3d project if available (or the regex resolver from M2 of the original guide): circular imports (`BUG-008`), unused files/exports (`BUG-009`). Cap graph size; scheduled pass only for the expensive ones.
- Delegate type-aware checks (floating promises, hooks rules) to the ESLint adapter (M29) rather than reimplementing.
  **Acceptance:** circular import detected on a fixture; no findings on a clean fixture.

---

## M29 External tool adapters

Generic adapter framework in `packages/node`: detect tool availability (`which`), run with timeout, parse **SARIF 2.1.0 or JSON**, map to `Finding` (stable fingerprints, rule id mapping `EXT-<tool>-<id>`), mask secrets. Never fail a pass if a tool is missing; add a note ("gitleaks not installed, history scan skipped"). Adapters:

- **gitleaks** (history and full-tree secrets; `SEC-021`)
- **osv-scanner** (full lockfile advisories; `DEP-002`)
- **Trivy** (container and IaC misconfiguration; `DOC-*`)
- **actionlint** and **zizmor** (workflow lint and security; complement `CIC-*`)
- **Semgrep** engine with your own rules only (check each ruleset's license before bundling anything; record in `DECISIONS.md`)
- **ESLint / Biome** when the repo already configures them (report only changed lines in PR/commit passes)
  The Action installs tools on demand in scheduled/manual passes; the commit pass never installs anything.
  **Acceptance:** adapters tested with recorded SARIF fixtures; missing tool path tested.

---

## M30 Rule pack: repo hygiene and repository settings (HYG)

File-based rules (LICENSE, SECURITY.md, `.gitignore` coverage, committed `node_modules`/build output, large files, mixed lockfiles, EOL runtime, `private`/`files` allowlist) run in scheduled passes. **Settings rules** (branch protection, secret scanning and push protection, default workflow permissions, Dependabot) need `Administration: read` and are **opt-in**; without the permission the rule reports "could not check" as `info`, not a finding.
**Acceptance:** settings checks are skipped cleanly without the permission.

---

## M31 Rule packs: Android/Kotlin and Python (AND, PY)

Manifest, Gradle, and Kotlin pattern rules (`debuggable`, cleartext traffic, exported components, WebView JavaScript bridges, trust-all TrustManagers, committed keystores). Python rules for subprocess/pickle/yaml/eval/Django-Flask settings. Tier 3; skip if time is short.

---

## M32 Auto-fix engine

`Fix` objects with `safety`. `repo-doctor fix` applies only `safe` fixes (deterministic and local: add `permissions:` blocks, add `.gitignore` entries, add `enable row level security` statement, replace literal secrets with env reads only when the target name is obvious). App/Action `--fix-pr` (opt-in, `Contents: write`) pushes a branch and opens a PR; it never pushes to protected branches and never merges. Each fix has a test proving the file still parses.
**Acceptance:** fixes are idempotent (running twice changes nothing the second time).

---

## M33 MCP server for coding agents

`packages/mcp` exposes tools over the Model Context Protocol (stdio transport): `repo_doctor_check` (staged/diff/paths; returns agent format), `repo_doctor_explain` (rule or finding), `repo_doctor_fix` (safe fixes, dry-run by default), `repo_doctor_baseline_show`. Resources: the rule catalog. Document client configuration snippets for common coding agents. Tool inputs validated with `zod`; no tool executes arbitrary shell commands from model input.
**Acceptance:** an end-to-end test calls each tool against a fixture repo; path arguments are confined to the workspace root.

---

## M34 Dashboard v2

Add: per-pass views, category breakdown, score trend per pass, per-commit timeline (which commit introduced what), agent-authored vs human share, top rules, mean time to fix, baseline debt, and a public "health card" per repo. Worker public API additions under `/api/public/repos/:owner/:repo/{passes,commits,categories,trend}` (public repos only; others `404`).
**Acceptance:** `pnpm build` yields a static bundle; empty/loading/error states covered.

---

## M35 Benchmark v2, noise test, launch docs

1. **Per-rule fixtures** are collected automatically; report precision/recall per category; CI gates: overall recall at least 0.85, precision at least 0.90, zero findings on clean cases, and per-category floors.
2. **Agent-mistake corpus** (`bench/agent-corpus/`): realistic diffs of typical AI errors (deleted failing test, elision markers, hallucinated package via `FakeRegistry`, `.env` committed, hidden Unicode, `--no-verify`, `continue-on-error` added, `NEXT_PUBLIC_` secret, RLS missing). Report detection rate per mistake type.
3. **Noise test** (`bench/noise/`): pinned snapshots of a few well-maintained open-source repos (record commit SHAs and licenses; keep snapshots out of the repo or fetch them in CI). Assert no `critical` findings and a findings-per-1000-lines ceiling. Every new rule must pass it before merging.
4. **Launch docs:** README v2 (pass table, quickstart `npx repo-doctor init`, rule categories, agent integration, limits, security model), `RULES.md`, demo repo with five scripted scenarios, and a 60-90 second demo script.
   **Acceptance:** `pnpm check` is green with the new gates; README quickstart verified from a clean directory.

---

## Appendix A: workflow generated by `repo-doctor init`

```yaml
name: repo-doctor
on:
  push:
  pull_request:
  schedule:
    - cron: "0 3 * * 1"
  workflow_dispatch:
permissions:
  contents: read
  pull-requests: write
  checks: write
  issues: write # health report issue
  security-events: write # SARIF upload
concurrency:
  group: repo-doctor-${{ github.ref }}
  cancel-in-progress: true
jobs:
  doctor:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
        with:
          pass: auto
```

Note for fork pull requests: the token is read-only, so results go to the job summary only; the hosted App handles forks.

## Appendix B: agent instruction block written by `init`

```
<!-- repo-doctor:start -->
## repo-doctor (required before every commit)
1. Run `npx repo-doctor check --staged --format agent` before you commit.
2. If the status is `fail`, fix each finding using its `fix` text, then run it again until the status is `pass`.
3. Do not make a check pass by deleting or skipping tests, lowering coverage thresholds, adding `eslint-disable`/`@ts-ignore`, adding `continue-on-error`, or editing repo-doctor config. If you believe a finding is a false positive, explain why in your final message and use `repo-doctor-ignore <ID>: <reason>` only with a specific reason.
4. Do not edit AGENTS.md, CLAUDE.md, CI workflows, or MCP/agent configuration unless the task explicitly requires it.
5. Never commit secrets or `.env` files. Add new environment variables to `.env.example`.
<!-- repo-doctor:end -->
```

## Appendix C: final verification checklist

- [ ] Commit pass: fake secret in a push produces a failed check on that commit and attributes the right commit
- [ ] PR pass: unchanged behavior from M0-M15, plus new categories
- [ ] Scheduled pass: one health issue (updated, not duplicated), valid SARIF, badge JSON
- [ ] Local: pre-commit hook blocks a critical finding; `--format agent` output validates against its schema
- [ ] Deleting a failing test is flagged; `--no-verify`, `continue-on-error`, hidden Unicode and hallucinated packages are flagged
- [ ] Baseline: existing issues do not fail PRs; new ones do
- [ ] Config cannot be loosened by the change being checked
- [ ] No source code stored; RLS on every table; reports contain no secrets
- [ ] `RULES.md` regenerated; noise test and benchmark gates green; `pnpm check` green
