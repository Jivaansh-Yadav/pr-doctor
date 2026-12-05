# repo-doctor

Security review for the lines a change adds. It reads a pull request **and** every push, and reports
leaked secrets, unsafe Supabase/SQL, vulnerable dependencies and risky code, as a check run, a review
with inline comments (pull requests) or a commit comment and issue (critical findings on the default
branch), and a dashboard.

Everything is computed from **added lines only**. No source code is stored, and nothing from the
pull request reaches a model before secrets have been redacted.

**Documentation:** [Quick Start](docs/Quick-Start.md) · [Rules](docs/Rules.md) ·
[Configuration](docs/Configuration.md) · [GitHub Action](docs/GitHub-Action.md) ·
[GitHub App](docs/GitHub-App.md) · [Comparison](docs/Comparison.md) ·
[Architecture](docs/Architecture.md) ·
[Deployment](docs/Deployment.md) · [Security Model](docs/Security-Model.md) ·
[Benchmark](docs/Benchmark.md) · [Development](docs/Development.md) ·
[Limits and FAQ](docs/Limits-and-FAQ.md) — also readable as a
[wiki](https://github.com/Jivaansh-Yadav/repo-doctor/wiki).

```
src/config.ts:12                       critical  SEC-001  AWS access key committed
supabase/migrations/0003_orders.sql:1  critical  SBA-001  Table without row level security
package.json:14                        high      DEP-001  axios@1.6.0 has 1 advisory
```

## Two ways to run it

|                     | GitHub App                                         | GitHub Action       | CLI                           |
| ------------------- | -------------------------------------------------- | ------------------- | ----------------------------- |
| Install             | Hosted worker + webhook                            | One workflow file   | `pnpm build`, then `pnpm cli` |
| Needs               | GitHub App credentials, a queue, optional database | Nothing but a token | Node 20, a checkout           |
| Slash commands      | Yes                                                | No                  | No                            |
| Commit pass on push | Yes                                                | Yes (`pass: auto`)  | `check --staged`              |
| Dashboard           | Yes                                                | No                  | No                            |
| Retries and dedupe  | Yes                                                | Workflow-level      | —                             |

Use the App for a whole organisation, the Action for a single repository, and the [CLI](docs/CLI.md)
when the check has to run before the push — in a pre-commit hook, or in the loop of a coding agent.
All three run exactly the same engine from `@repo-doctor/core`.

### Action

```yaml
name: repo-doctor
on: [push, pull_request]
permissions:
  contents: read
  pull-requests: write
  checks: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
        with:
          ai-review: "false"
```

| Input          | Default                     | Meaning                                                                                                                                                                         |
| -------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pass`         | `auto`                      | `auto` maps the event: push runs the commit pass, pull_request the pr pass, schedule and workflow_dispatch a full scan. Force one with `commit`, `pr`, `scheduled` or `manual`. |
| `github-token` | `${{ github.token }}`       | Needs `checks: write` and `pull-requests: write`.                                                                                                                               |
| `fail-on`      | from `.repo-doctor.yml`     | `critical`, `high` or `never`. Overrides the config file.                                                                                                                       |
| `ai-review`    | `true`                      | Adds the model pass. Ignored without `llm-api-key`.                                                                                                                             |
| `llm-api-key`  | empty                       | Any OpenAI-compatible chat completions endpoint.                                                                                                                                |
| `llm-model`    | `gpt-4o-mini`               | Model name.                                                                                                                                                                     |
| `llm-base-url` | `https://api.openai.com/v1` | Point it at your own gateway if you have one.                                                                                                                                   |
| `osv`          | `true`                      | Query OSV for dependency advisories.                                                                                                                                            |
| `sarif-file`   | `repo-doctor.sarif`         | Write SARIF 2.1.0 for code scanning; empty disables it.                                                                                                                         |

Outputs: `score` (0–100), `conclusion` (`success` / `neutral` / `failure`), `findings` (count),
`pass` (which pass ran) and `sarif` (the file's path); a scheduled run adds `health-issue` and
`badge`. Feed the SARIF to `github/codeql-action/upload-sarif` to see the same
findings in the Security tab; [GitHub Action](docs/GitHub-Action.md#code-scanning-optional) has the
workflow.

Add a `schedule:` trigger and the same workflow keeps a weekly **Repo health** issue — score, severity
and category breakdown, the ten worst findings, and how many are new or fixed since the last scan —
plus a job summary and a shields.io **badge** on the `repo-doctor-data` branch. It needs
`issues: write` and `contents: write`; without them the scan still runs and says which grant is
missing. [GitHub Action](docs/GitHub-Action.md#the-scheduled-pass-report-badge-and-trend) has the
four-line badge snippet for a README.

```yaml
on:
  push:
  pull_request:
  schedule:
    - cron: "0 3 * * 1" # the health report and the badge
```

Pull requests opened from a fork receive a read-only `GITHUB_TOKEN`, so the check run and the review
comment cannot be posted. Use the App, or a GitHub App installation token, for those.

### App

Create the GitHub App itself first — Settings → Developer settings → **New GitHub App**
([direct link](https://github.com/settings/apps/new)); [GitHub App](docs/GitHub-App.md) lists the six
fields it needs, and the private key it gives you becomes `GITHUB_PRIVATE_KEY`. Then deploy the worker:

```bash
pnpm install
cd apps/worker
wrangler kv namespace create DEDUPE       # paste the id into wrangler.toml
wrangler queues create prdoctor-review
wrangler queues create prdoctor-review-dlq
wrangler secret put GITHUB_APP_ID
wrangler secret put GITHUB_PRIVATE_KEY    # the .pem, newlines included
wrangler secret put GITHUB_WEBHOOK_SECRET
wrangler secret put LLM_API_KEY           # optional
wrangler secret put SUPABASE_URL          # optional, enables the dashboard
wrangler secret put SUPABASE_SERVICE_KEY
wrangler deploy
```

Point the GitHub App's webhook at `https://<worker>/webhook` and subscribe to
_Pull request_, _Issue comment_ and _Ping_. Repository permissions: **Contents: read**,
**Pull requests: write**, **Checks: write**, **Metadata: read**. No other permission is requested.

## What it finds

| Rule      | Alias (kept one release)         | Severity     | Fires on                                                                               |
| --------- | -------------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `SEC-001` | `secrets/aws-access-key`         | critical     | `AKIA…` access key IDs in an added line                                                |
| `SEC-002` | `secrets/github-token`           | critical     | `ghp_`, `gho_`, `ghu_`, `ghs_`, `github_pat_` tokens                                   |
| `SEC-003` | `secrets/private-key`            | critical     | `-----BEGIN … PRIVATE KEY-----` blocks                                                 |
| `SEC-004` | `secrets/slack-token`            | critical     | `xox[baprs]-…` tokens                                                                  |
| `SEC-005` | `secrets/stripe-live-key`        | critical     | `sk_live_…` keys                                                                       |
| `SEC-006` | `secrets/google-api-key`         | critical     | `AIza…` keys                                                                           |
| `SEC-007` | `secrets/supabase-secret-key`    | critical     | `sb_secret_…` keys                                                                     |
| `SEC-008` | `secrets/supabase-service-role`  | critical     | A JWT whose `role` claim is `service_role`                                             |
| `SEC-009` | `secrets/db-url-with-password`   | high         | `postgres://user:password@host` and friends                                            |
| `SEC-010` | `secrets/jwt-in-secret-variable` | high         | A JWT assigned to a secret-named variable                                              |
| `SEC-011` | `secrets/high-entropy`           | high         | A random-looking string assigned to a secret-named variable                            |
| `SBA-001` | `supabase/rls-missing`           | critical     | `create table public.…` with no `enable row level security`                            |
| `SBA-002` | `supabase/policy-open`           | high         | A policy that `using (true)` can satisfy                                               |
| `SBA-003` | `supabase/anon-grant`            | high         | `grant insert/update/delete … to anon`                                                 |
| `SBA-004` | `supabase/public-bucket`         | medium       | A storage bucket created with `public = true`                                          |
| `SBA-005` | `supabase/service-key-client`    | critical     | A service key inside browser code                                                      |
| `DEP-001` | `deps/osv`                       | per advisory | An added dependency version with a known advisory                                      |
| `AIR-001` | `ai/review`                      | per finding  | A risky pattern the model found **and** the diff confirms                              |
| `AGT-001` | `agent/instruction-change`       | high         | A change to agent instructions, editor rules or MCP configuration                      |
| `AGT-002` | `agent/hidden-unicode`           | high         | A zero-width, bidirectional or tag character in the change                             |
| `AGT-003` | `agent/hooks-disabled`           | high         | A command that skips the hooks, or a hook path pointed at nothing                      |
| `AGT-004` | `agent/package-does-not-exist`   | critical     | A dependency the npm registry has never heard of                                       |
| `AGT-005` | `agent/suppressed-failure`       | high         | A workflow step that can fail without failing the job                                  |
| `AGT-007` | `agent/elided-code`              | high         | A comment standing in for code the change never wrote                                  |
| `AGT-016` | `agent/oversized-change`         | medium       | More files or lines than a reviewer can check in one sitting                           |
| `AGT-022` | `agent/model-output-to-sink`     | critical     | A model answer passed to eval, a shell, SQL or a file path                             |
| `AGT-024` | `agent/ignore-without-reason`    | medium       | A `repo-doctor-ignore` without a rule, a reason, or with more than three in one change |
| `TST-001` | `tests/deleted`                  | high         | A test file deleted, or more tests removed than added                                  |
| `TST-002` | `tests/skipped`                  | high         | A `.skip`, `.only`, `xit`, `@Ignore` or `#[ignore]` added                              |
| `TST-003` | `tests/assertions-removed`       | medium       | A test file that loses more assertions than it gains                                   |
| `TST-004` | `tests/coverage-lowered`         | high         | A coverage threshold or `--cov-fail-under` lowered                                     |
| `TST-005` | `tests/config-relaxed`           | medium       | `strict: false`, a lint rule moved to `off`, or a batch of suppressions                |
| `VER-001` | `verify/install`                 | critical     | `install --frozen-lockfile` fails                                                      |
| `VER-002` | `verify/lint`                    | high         | The repository's own lint command fails                                                |
| `VER-003` | `verify/typecheck`               | high         | The repository's own type check fails                                                  |
| `VER-004` | `verify/build`                   | critical     | The repository's own build fails                                                       |
| `VER-005` | `verify/test`                    | critical     | The repository's own tests fail                                                        |

Ids are permanent; the alias is the v1 name, accepted in config and printed in output for one
release. [Rules](docs/Rules.md) is generated from the registry and has the full metadata for each one.

Placeholders (`your_key_here`, `xxxxxxxx`, `changeme`, `<token>`, `user:password@host`) and Markdown
examples are skipped.
For a URL, only the password decides — `db.example.com` is an ordinary host.

## How it differs

Most pull requests on an AI-built project are written by an agent, so a review is only useful if it
comes back as an instruction the agent can execute: a file, a line, the rule that fired, and — where
the fix is mechanical — the exact line to write instead. That is the whole design.

| Tool                                                            | What it does                                                                    | Where this differs                                                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent reviewers** (CodeRabbit, Greptile, Copilot code review) | A model reads the whole diff and writes prose                                   | Rules decide first and alone can fail the check; the model is optional, sees redacted text only, and its lines are verified against the diff. A mechanical fix arrives as a `suggestion` block, not a paragraph |
| **Lint, typecheck, tests**                                      | Everything a compiler can decide, before the push                               | Runs after those are green, and asks the one question they cannot: is this line safe to merge                                                                                                                   |
| **Dependabot**                                                  | Watches the dependency graph, opens upgrade pull requests, alerts on advisories | `deps/osv` checks the versions _this_ pull request adds (up to 50 packages) and fails the check. It opens no fix pull request and keeps no graph                                                                |
| **CodeQL / code scanning**                                      | Dataflow and taint tracking over whole languages                                | Seventeen line-level rules, no dataflow — shallower, but it speaks in the diff, where the edit happens, and it hands the same Security tab a SARIF file when you want it to                                     |
| **Secret scanning / push protection**                           | Full history, known token formats, blocks a push before it lands                | Added lines only, and it catches what format matching misses: a `service_role` JWT, a Supabase key in client code, a database URL where only the password matters                                               |
| **Snyk / Semgrep / SonarQube**                                  | Platforms: rule packs, SBOM, licence, IaC, dashboards, seats                    | One workflow file or webhook, no server, no stored code, a rule set you can read in one sitting                                                                                                                 |

What comes back on the pull request, on the added line, in the same order every time: `file:line` as
the anchor, the severity (highest first), the rule id, a 16-hex finding id that survives a rebase, an
instruction written as one, and a `suggestion` block when the fix is a single line — the env-var
swap, the version bump, the model's replacement after it was checked against the real diff. The
check conclusion `failure` is the gate; the Action also exposes `score`, `conclusion` and `findings`
as outputs, and `/repodoctor explain <id>` answers in a comment when an agent has no checkout.

It was built for one stack: AI-generated Next.js apps with Supabase behind them, where the recurring
mistake is a migration with RLS off or a service-role key in a client component — SQL that every
general scanner reads as ordinary. It does not replace the tools above: no dataflow, no history
scan, no upgrade automation, and a secret that is already in the repository is never reported.
[Comparison](docs/Comparison.md) is the long version, including where it is weaker.

## Configuration

`.repo-doctor.yml` in the repository root, read from the **base** ref of the pull request, so a pull
request cannot relax its own rules. Every problem degrades to a default and is reported as a note in
the check summary.

```yaml
version: 1
failOn: critical # critical | high | never
ignorePaths:
  - "bench/cases/**"
rules:
  secrets:
    enabled: true
  supabaseRls:
    enabled: true
    publicTables: [] # extra table names to treat as public
  dependencies:
    enabled: true
    minSeverity: high # critical | high | medium | low
  aiReview:
    enabled: true
    maxFiles: 15 # riskiest files first
```

## Slash commands

Comment on a pull request (author must have write access):

```
/repodoctor rerun            re-review the current head commit
/repodoctor explain <id>     explain one finding, with the fix
/repodoctor ignore <id>      dismiss a finding for this pull request
/repodoctor help             list the commands
```

## Score and conclusion

`score = 100 − Σ weight`, floored at zero, with weights `critical 25`, `high 10`, `medium 3`,
`low 1`. The conclusion follows `failOn`: a finding at or above the threshold is `failure`, any
other finding is `neutral`, nothing is `success`.

## How it works

```
GitHub webhook ─► verify HMAC ─► dedupe by delivery id ─► queue
                                                            │
                              ┌─────────────────────────────┘
                              ▼
                    read PR + files (added lines only)
                              │
        ┌───────────┬─────────┴────────┬──────────────┐
        ▼           ▼                  ▼              ▼
     secrets     supabase           deps(osv)     ai(redacted)
        └───────────┴─────────┬────────┴──────────────┘
                              ▼
                   score + conclusion + summary
                              │
                  ┌───────────┴───────────┐
                  ▼                       ▼
            check run (≤50           review with inline
            annotations/call)        comments + metadata
```

The dependency direction is one-way: `apps/*` and `packages/action` → `packages/github` →
`packages/core`. `core` has no network and no I/O, which is why every rule is testable in
milliseconds.

## Benchmark

`pnpm bench` runs 23 hand-written pull request diffs — 6 secrets, 6 Supabase, 3 dependency, 2 AI and
6 clean cases — and fails when recall drops below 85%, precision below 90%, or any clean case
produces a finding.

```
suite     cases  tp   fp   fn   clean
ai        2      2    0    0    0
clean     6      0    0    0    0
deps      3      3    0    0    0
secrets   6      6    0    0    0
supabase  6      6    0    0    0
all       23     17   0    0    0

precision 100.0%  recall 100.0%
```

`bench/RESULTS.md` is rewritten on every run, so the committed numbers are the last real ones.
A benchmark case is a JSON file with a diff and the findings it must produce; adding one is the
cheapest way to prove a new rule works.

## Limits

- **Added lines only.** Deleted and untouched code is never inspected, so a secret that already
  exists in the repository is not reported again.
- **300 files per pull request or compared range.** Beyond that the review is truncated and says so.
- **20 commits per push are analyzed individually.** GitHub truncates the payload's commit list at
  twenty, so the count of the rest comes from its reported `size`; they stay covered by the aggregate
  diff and the summary says how many. Attribution is a lookup, so a finding on a huge push still names
  the commit that added the line when that commit is inside the range that was read.
- **AI review:** 12k characters per file, 60k total, 15 files (`maxFiles`), 30 s timeout, one retry
  on unparsable output. Any failure is a note, not an error.
- **Check runs** hold at most 50 annotations per call; larger sets are chunked, and anything past
  GitHub's per-run ceiling is folded into the summary.
- **Not a scanner.** No data-flow analysis, no cross-file reasoning, no taint tracking. It finds
  patterns that are wrong on their own line, plus a model pass that is verified line by line.
- **Baselines hide, they do not forget.** A baselined finding is reported as known and never blocks;
  it is not removed from the file. `repo-doctor baseline show` is how a stale entry gets noticed.

## Security model

1. The webhook HMAC is verified before the body is parsed.
2. Deliveries are deduplicated by `X-GitHub-Delivery`, so a retry never posts twice.
3. No source code, diff text or line content is stored — only metadata (rule, severity, path, line).
4. Secrets are redacted before anything is sent to a model.
5. Pull request content is untrusted data: the prompt says so, and the model's output is verified
   against the real diff before it is published.
6. Configuration comes from the base ref, never from the pull request head — and from `before` for a
   push, never from the pushed commit.
7. The App requests the smallest permission set that lets it publish a check and a review.
8. Slash commands require write access on the repository.
9. Both tables have RLS enabled with no policy for `anon` or `authenticated`; the dashboard reads
   through the worker with the service key.
10. No secret is committed. `.dev.vars` is git-ignored and `.dev.vars.example` lists the names only.

Found a vulnerability? Open a private advisory rather than an issue.

## Development

```bash
pnpm install
pnpm check        # lint · typecheck · test · bench · build
pnpm dev          # dashboard on http://localhost:3000
pnpm dev:worker   # worker on http://localhost:8787 (needs .dev.vars)
pnpm bench        # rewrite bench/RESULTS.md
pnpm smoke        # check a deployed instance (SMOKE_URL=…)
```

```
packages/core      rules, diff parsing, scoring, renderers — no I/O
packages/github    Octokit wrappers: pulls, checks, reviews, permissions
packages/action    the GitHub Action entry point + esbuild bundle
apps/worker        Hono app, webhook, queue consumer, public API
apps/dashboard     React + Vite dashboard
bench/             the benchmark cases and the runner
supabase/          migrations
```

The dashboard ships with a bundled demo dataset: with no `SUPABASE_URL` it renders an example
repository instead of an empty page, and the query string is what selects which repository to show.

Every pass in a report links back to what it read: a pull request to its `#number`, a scan or commit
pass to the commit, and every finding to the exact line that carries it.

Every report exports as a PDF: cover with the score and verdict, test panels, the score trend, the
prescription and the full findings ledger. The document is drawn with `pdf-lib` from the same `Report`
the screen renders, so it paginates at row boundaries and carries the numbers the reader just saw.
The library is loaded on demand, in its own chunk, only when someone asks for the file.

Both two-column pages put the tall card in the main column — the risk register and its exposure on
the portfolio, the prescription and its worst files on a report — so the sidebar runs out of cards
before the main column runs out of height, instead of leaving a hole under a short list.

The test panels start folded: one line per rule family carrying its own status, open count and score,
so the card reads as an index before it reads as a report and a panel opens only when its row asks a
question. The fold state is remembered per repository, because a panel is not a global object — one
repository has a `Supabase and database` panel and the next does not.

## License

MIT
