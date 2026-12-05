# Architecture

A pnpm monorepo with one rule: the engine has no I/O, and everything that talks to the network sits
outside it. That single constraint is what makes the unit suite run in a couple of seconds and the
benchmark reproducible offline.

```
packages/core      contracts, config, diff model, runner, scoring, renderers  (no network, no fs)
packages/rules     every rule the product ships + its fixtures                 (no network itself)
packages/node      git, commands and the filesystem as a RepoView             (process, fs)
packages/github    Octokit wrappers: pulls, checks, reviews, DiffView, auth     (network)
packages/action    the Action entry point: event → pass → check run            (network + fs)
packages/cli       `repo-doctor`: check, scan, fix, baseline, explain, rules, init
apps/worker        Hono app: webhook, queue consumer, public API               (network, KV, queue)
apps/dashboard     React + Vite dashboard                                      (browser)
bench/             benchmark cases + runner                                    (stub network)
supabase/          migrations
```

Dependency direction is one-way:

```
apps/worker ────┐
apps/dashboard  │
packages/action ┴─▶ packages/github ──▶ packages/rules ──▶ packages/core
packages/cli ─────▶ packages/node ────▶ packages/core ──▶ (rules)
```

`core` also owns the renderers, so the App writes its review and the CLI writes its terminal report
from the same functions. `node` is the only package that runs `git` or a child process; the Action
uses it for the scan pass, the CLI for everything.

`core` never imports from `github`, and nothing in `core` imports `node:*` beyond types. It is
importable from a Worker, a Node action and a test file without a polyfill.

## The engine, in five steps

1. **Diff → files.** `parseDiff` turns unified patch text into `DiffFile[]`, each with the added lines
   and their real new-file line numbers. Deleting a line is not evidence of anything, so it is not
   represented. Binary files, renamed files without hunks, and patches beyond the 300-file cap are
   counted but not analysed.
2. **Rules.** A view (`RepoView`) answers questions about the change; every rule is
   `(ctx) => Promise<DraftFinding[]>` and receives the same context: the view, the resolved config,
   per-rule options, the clock, the injected `osv` / `llm` / `registry` / `exec` clients, and a `note()`
   for anything that degraded. `runRules` selects the rules the pass allows, runs them in parallel
   with a per-rule timeout, and merges what they return. Thirty-seven rules ship today —
   `SEC-001..011`, `SBA-001..005`, `DEP-001`, `AIR-001`, `AGT-001..005`, `AGT-007`, `AGT-016`,
   `AGT-022`, `AGT-024`, `TST-001..005`, `VER-001..005` — and [Rules](Rules.md) is generated from the
   registry. A rule that needs a shell says so with `needs: ["exec"]`; when the pass has none it is
   skipped with a note, never reported as passing.
3. **Excuse what has been excused.** `runPass` applies the two mechanisms a human has already ruled
   on: inline `repo-doctor-ignore` directives next to the line, and `.repo-doctor/baseline.json`,
   whose fingerprints mark findings as known. Both are counted in the notes; neither is silent.
   Known findings never decide the conclusion.
4. **Score and conclusion.** `score = max(0, 100 − Σ weight)` with weights 25/10/3/1, over the
   findings that are new and above the pass's confidence floor. `conclusion` compares the highest
   severity against `passes.<pass>.failOn`. One call decides this for every pass, so a commit check
   and a pull request review cannot disagree about what "blocked" means.
5. **Render.** The same `Finding[]` is turned into a check summary, a review body, annotations and
   inline comments by pure functions in `render.ts`.

Because step 5 is pure, the exact text posted to GitHub is asserted in tests —
`renderSummary` has a snapshot, and the review body is checked for its table, its links and the
absence of duplicates.

## The interfaces that make it testable

```ts
interface OsvClient {
  query(input: OsvQuery): Promise<OsvVuln[]>;
} // real: packages/core/src/osv.ts
interface LlmClient {
  complete(input: LlmInput): Promise<string>;
} // real: packages/core/src/llm.ts
```

The analyzers only ever see these two interfaces. The benchmark passes stubs that read from JSON files
next to the diff, so "the OSV lookup succeeded and reported GHSA-x" is a fixture, not a live request.
A live request in a test would be a flake generator; the only place `fetch` is called is inside the
two clients.

## Where each concern lives

| Concern                                    | File                                                            |
| ------------------------------------------ | --------------------------------------------------------------- |
| Which lines count as added                 | `packages/core/src/diff.ts`                                     |
| Rule registry, selection, validation       | `packages/rules/src/registry.ts`                                |
| Every rule, and the fixtures that prove it | `packages/rules/src/<family>/`, `packages/rules/fixtures/<ID>/` |
| Rule runner: timeouts, dedupe, floors      | `packages/core/src/run.ts`                                      |
| One pass: baseline, ignores, score, gate   | `packages/core/src/engine.ts`                                   |
| Inline `repo-doctor-ignore` directives     | `packages/core/src/ignores.ts`                                  |
| `.repo-doctor/baseline.json`               | `packages/core/src/baseline.ts`                                 |
| Was this change written by an agent?       | `packages/core/src/agent.ts`                                    |
| Which commit introduced a finding          | `packages/core/src/attribution.ts`                              |
| The change as a view                       | `packages/core/src/view.ts`, `packages/github/src/diff-view.ts` |
| Tolerant SQL statement splitting           | `packages/core/src/sql.ts`                                      |
| YAML with line numbers                     | `packages/core/src/yaml.ts`                                     |
| Workflow reader (triggers, jobs, steps)    | `packages/core/src/workflow.ts`                                 |
| Dockerfile and compose readers             | `packages/core/src/container.ts`                                |
| Fingerprints / finding ids                 | `packages/core/src/id.ts`                                       |
| Placeholder detection, masking, entropy    | `packages/core/src/entropy.ts`                                  |
| `.repo-doctor.yml` parsing and warnings    | `packages/core/src/config.ts`                                   |
| Score and conclusion                       | `packages/core/src/score.ts`                                    |
| Everything rendered for GitHub             | `packages/core/src/render.ts`                                   |
| Octokit, retries, pagination               | `packages/github/src/*`                                         |
| Compare, commit detail, commit comments    | `packages/github/src/commits.ts`                                |
| The health issue: find, create, update     | `packages/github/src/issues.ts`                                 |
| A file on a data branch (the badge)        | `packages/github/src/data-branch.ts`                            |
| Health report, trend marker, badge JSON    | `packages/core/src/health.ts`                                   |
| Scan outputs: issue, badge, job summary    | `packages/action/src/health.ts`, `packages/action/src/scan.ts`  |
| Webhook decision table                     | `apps/worker/src/webhook.ts`                                    |
| Push payload → commit job                  | `apps/worker/src/push.ts`                                       |
| Commit pass orchestration                  | `apps/worker/src/commit-pass.ts`                                |
| Command parsing and authorization          | `apps/worker/src/commands.ts`                                   |
| Review orchestration and error reporting   | `apps/worker/src/review.ts`                                     |
| Dedupe, rate limit, routing                | `apps/worker/src/index.ts`                                      |
| Persistence (optional)                     | `apps/worker/src/supabase-store.ts`                             |

## The worker

Hono, four routes:

| Route                                        | Purpose                                         |
| -------------------------------------------- | ----------------------------------------------- |
| `POST /webhook`                              | verify HMAC, dedupe, decide, enqueue            |
| `GET /healthz`                               | `{ ok, version }`                               |
| `GET /api/public/repos`                      | repositories with public visibility, newest first |
| `GET /api/public/repos/:owner/:repo`         | one repository, last 30 reviews                 |
| `GET /api/public/repos/:owner/:repo/report`  | one repository, the last 120 reviews with their findings |

The webhook handler is intentionally thin: verify, dedupe, and call a **pure** `decide(event, payload,
deliveryId)` that returns what to do. Every branch of that function — draft, bot, unhandled action,
command without argument, non-PR comment — is a unit test with no Worker runtime involved.

Queue consumption is one job per message, batch 3, 3 retries, then the DLQ. The consumer builds its
dependencies (installation Octokit, OSV client, optional LLM client, store) per message so a failure
cannot poison the next. One queue carries two job shapes, told apart by `kind`: `review` (a pull
request, or a command on one) and `push` (a commit pass).

## Storage

Optional, and metadata only:

```sql
repositories(id, owner, name, full_name, installation_id, is_private, is_public, created_at, updated_at)
reviews(id, repository_id, installation_id, owner, repo, pull_number, head_sha,
        pass, ref, commit_sha, agent_authored,
        score, conclusion, counts, findings, created_at)
ignores(repository_id, finding_id, actor, created_at)
```

`reviews` has `unique (repository_id, pass, commit_sha, pull_number)`. A commit pass writes
`pull_number = 0`, so a redelivered push is deduped on `(repository, pass, sha)` — exactly invariant
2 — while two pull requests that happen to share a head sha stay two rows. `pass`, `ref`,
`commit_sha` and `agent_authored` arrived in migration `0003`; the dashboard reads them through the
worker like everything else.

No column can hold source code: paths and line numbers, never line text. RLS is enabled on all three
tables with no policy for `anon` or `authenticated`, plus `revoke` grants as defence in depth — the
dashboard reads through the worker with the service key, and the public API is the only surface.

## The commit pass

A push is one analysis, not one per commit. `GET /compare/{before}...{after}` gives the diff the
score is computed from, so a twenty-commit push costs one pass; the per-commit endpoint is fetched
only to answer _which commit introduced this line_, and at most twenty times. The last twenty commits
are the ones analyzed individually — they are the ones a reviewer is looking at — and the note says
how many were only covered by the aggregate. GitHub truncates the payload's `commits` array at twenty
while always reporting `size`, so the omitted count comes from `size`; a truncated payload is not a
small push.

Five decisions are worth naming:

- **New branch.** `before` is all zeros, so there is no previous commit to read `.repo-doctor.yml`
  from. The oldest analyzed commit's parent is the commit the branch started from, and comparing
  against it gives the branch's real diff — a file added and removed again before the push does not
  show up as added. A branch that starts at a root commit has no parent, so its commits are the diff.
  Config comes from the default branch: a branch must not be born with rules that suit it.
- **Force push.** `forced: true` means history was rewritten. The pass still scores `before...after`
  and notes it, because the alternative — skipping — would let a rewritten branch land unreviewed.
- **Attribution.** Each finding is matched to the earliest commit whose diff added its line; when a
  later commit shifted the line, the commit that first touched the file is used and the check summary
  still names it. Attribution is a hint that is labelled as one, never a claim.
- **Agent detection.** Branch prefix, bot account (`[bot]` or a configured name) or a message marker
  makes the push agent-authored. Three independent signals, each recorded with its reason, so
  "agent-authored" in a report can be checked. The flag feeds the `strict` agent profile.
- **Publishing.** A commit pass has no conversation, so it writes one check run named
  `repo-doctor / commit` on the head of the push. Critical findings on the default branch also get a
  comment on the introducing commit and one repository issue listing every critical fingerprint;
  the issue is updated, never duplicated.

A result is published only when the ref still points at the analyzed sha: another push may have
landed while the pass ran, and the older result must not overwrite the newer one's check.

## The scheduled pass

The scheduled pass is the only one that reads files instead of a diff, so it is the only one that runs
where the files are: the Action's checkout (`packages/node`'s `FsView`), never the Worker. The Worker
has no filesystem, and a full scan needs one plus minutes of CPU.

What it writes is shaped by what is missing: no pull request, no conversation, and no database between
runs.

- **A check run** like every other pass, on `GITHUB_SHA`, scoped to the repository.
- **One issue**, found by a hidden marker in its body and rewritten in place. The title carries the
  score, so the title cannot be the identity; duplicates are closed rather than left to diverge.
- **The trend, inside that issue.** The previous score and every reported finding id live in the same
  hidden marker, as JSON closed by the comment's `-->` — the parser slices to that terminator instead
  of guessing which `}` ends an object that contains objects. The next scan reads it back: `new` is an
  id that was not there, `fixed` is an id that is gone. Storing history in the report costs no service and survives a fork; the cost is that a
  hand-edited issue loses its history, which the report admits by starting at `no prior scan`.
- **A badge file** on the orphan branch `repo-doctor-data`, written through the git data API because
  the contents API cannot create a branch with no parent. The blob is compared with the one already
  in the tree first, so an unchanged score makes no commit.
- **A job summary**, the same report without the marker.

None of it may fail the job: a workflow that forgot `issues: write` gets a note in the check summary,
not a red run. The alternative is a scanner that punishes a repository for a permissions mistake.

## Why a check run _and_ a review

They answer different questions. The check run is what branch protection understands, and it is where
the full report lives (annotations, notes, the configuration that was used). The review is what the
author reads in the conversation, with inline comments where the fix is one line. Writing both from
the same `Finding[]` keeps them from disagreeing.

A pull request keeps exactly one live review. Inline comments from the previous run are deleted, and
the previous review body is rewritten to "superseded". Dismissing it is not an option: GitHub only
dismisses reviews in the `APPROVED` or `CHANGES_REQUESTED` state, and repo-doctor always posts
`COMMENT`, so the dismissal endpoint answers `422` every time. A push that finds nothing to fix and
follows an already passing review posts nothing at all — otherwise a clean pull request collects one
identical review per push.

## The dashboard

`apps/dashboard` is a React + Vite single page with two reads and no writes:

- `GET /api/public/repos` answers the portfolio screen: one row per repository with its newest review
  (`latest`) and its newest **whole-repository** pass (`latestScan`).
- `GET /api/public/repos/:owner/:repo/report` answers the report screen: every stored review, oldest
  to newest, each with its findings. The limit is 120 reviews, which is six months of weekly scans on
  a busy repository.

Both routes read the same `reviews` table the App and the CLI write. No GitHub call is made on the
reader's behalf, so opening the dashboard costs no rate limit and needs no installation.

**A repository's score is the last full scan, never a pull request.** A `pr` review scores the
added lines of a diff: a clean diff on a branch that carries three criticals still scores 100. The
model in `src/model.ts` therefore reads the score, the open findings and the panels from the newest
`pass` in `scheduled | manual | local`, and uses the newest review of any pass only for the "last
activity" line. The delta is measured against the previous full scan, so "up 4 points" means the
repository improved, not that a small pull request was clean.

Everything else is derived from those two payloads:

| Layer | File | What it does |
| --- | --- | --- |
| Panel | `src/model.ts` | Groups open findings by rule family, scores each family like a lab result, and marks it within range / watch / out of range. |
| Prescription | `src/model.ts` | One row per rule: the rule's own `docs.fix` text, the paths it hits, the oldest first-seen date, and links to the exact line and the rule page. |
| Portfolio | `src/model.ts` | Bands, medians, exposure and the "what to fix first" list, which groups one rule across repositories. |
| Catalogue | `src/rules.generated.json` | Written by `pnpm rules:docs` from the registry, so the dashboard quotes the same fix text as `docs/Rules.md`; `--check` fails if the two drift. |
| Charts | `src/components/charts.tsx` | Hand-written SVG. No chart dependency, so the bundle stays under 240 kB and every chart is a plain function of the payload. |

When the API is unreachable the dashboard renders a deterministic sample estate instead of an error:
ten repositories, twenty-six weeks of weekly scans, pull requests and commit passes, generated from a
seeded PRNG in `src/mock.ts`. It is the same code path with different data, which is what makes the
preview useful before a Worker is deployed.

## Scaling notes

- One review = one diff + four analyzers + at most `n` OSV calls (`n` = changed dependencies, each
  cached for the invocation).
- The heavy part is GitHub API: listing files (paginated, 300 cap), posting annotations (50 per call),
  posting comments (30 max).
- A commit pass is bounded at 1 compare (2 for a new branch) + 20 commit reads + up to 21 check runs
  (`perCommitChecks`) + at most 10 commit comments + 1 issue read and 1 issue write.
- CPU is dominated by regex over added lines only, so a 5000-line PR is roughly as expensive as a
  500-line one with the same number of additions.
