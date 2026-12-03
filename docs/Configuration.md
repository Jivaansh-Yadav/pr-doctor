# Configuration

One file at the root of the repository: `.repo-doctor.yml`. It is read from the **base ref** of the
pull request (and from the **previous commit** for a push), never from the change itself, so a
contribution cannot loosen the rules that judge it.

The version 1 file (`.prdoctor.yml`) is still read when the new one is absent, and every setting is
mapped: `failOn` to both gates, `ignorePaths` to `ignore.paths`, `ignoreRules` to `ignore.rules`, and
each `rules.*` block to the rule ids it used to control. A warning in the check summary says the file
is deprecated; `repo-doctor init --migrate` rewrites it.

```yaml
version: 2
preset: vibecoder # vibecoder | strict | minimal

passes:
  commit:
    categories: [secrets, agent-safety, test-integrity, verify]
    failOn: critical
    minConfidence: high
    perCommitChecks: false
    criticalCommitComment: true
    criticalIssue: true
  pr:
    categories: all
    failOn: critical
    minConfidence: medium
  scheduled:
    cron: "0 3 * * 1"
    categories: all
    history: false
    openIssue: true
    badge: true
    failOn: never

rules:
  AGT-016: { severity: medium, options: { maxFiles: 40, maxLines: 1500 } }
  WEB-024: off
  AIR-001: off

verify:
  commands:
    lint: pnpm lint
    typecheck: pnpm typecheck
    test: pnpm test
    build: pnpm build
  timeoutSec: 600

agents:
  detect:
    branchPrefixes: ["claude/", "copilot/", "cursor/", "codex/", "agent/"]
    trailers: ["Co-authored-by: Claude", "Co-authored-by: Copilot", "Generated with"]
    bots: ["copilot", "claude", "codex", "cursor", "devin", "dependabot[bot]"]
  profile: strict # extra rules and a severity bump when the change was agent-authored

ignore:
  paths: ["bench/cases/**", "**/fixtures/**"]
  rules: []

baseline: .repo-doctor/baseline.json
```

Anything you leave out takes the default above.

## Passes

The same file configures five passes. Each one decides which rules run, how confident a rule must be
before it speaks, and what to do when it is unhappy.

| Pass        | Triggered by                          | Rules allowed    | Gate default |
| ----------- | ------------------------------------- | ---------------- | ------------ |
| `commit`    | `push` (App) or `pass: auto` (Action) | `fast` only      | `critical`   |
| `pr`        | `pull_request`                        | `fast`, `medium` | `critical`   |
| `scheduled` | cron or `workflow_dispatch`           | everything       | `never`      |
| `manual`    | `/repodoctor scan`, CLI `scan`        | everything       | `never`      |
| `local`     | CLI `check`, pre-commit hook, MCP     | `fast`           | `critical`   |

`failOn` values are `critical`, `high`, `medium` and `never`:

| `failOn`   | `failure` when                            | Otherwise                                                    |
| ---------- | ----------------------------------------- | ------------------------------------------------------------ |
| `critical` | a critical finding exists                 | `neutral` if there are findings, `success` if there are none |
| `high`     | a critical or high finding exists         | same                                                         |
| `medium`   | a critical, high or medium finding exists | same                                                         |
| `never`    | never                                     | always `success`                                             |

`info` findings never block, whatever the gate. `failOn: never` still reports everything — it only
refuses to block.

`minConfidence` is the floor for the whole pass: `high` keeps only findings the engine is sure about,
`low` shows everything a rule can produce. The default is `high` for commits (fewer interruptions) and
`medium` for pull requests.

### Reporting options on the commit pass

A commit pass has no conversation to reply in, so where its result goes is configuration:

| Key                     | Default | Effect                                                                                      |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `perCommitChecks`       | `false` | Also publish a `repo-doctor / commit` check on every analyzed commit, not only on the head. |
| `criticalCommitComment` | `true`  | On the default branch, comment on the commit that introduced a critical finding.            |
| `criticalIssue`         | `true`  | Maintain one issue labelled `repo-doctor` listing critical findings on the default branch.  |

The issue needs the App's optional `Issues: write` permission; without it the pass logs a note and
everything else still publishes. A push is deduped on `(repository, pass, commit)`, so a retry never
publishes twice; these settings apply to the next push, not retroactively to a commit already scored.

## Presets

A preset picks a starting point; explicit keys always win over it.

| Preset      | What it means                                                                        |
| ----------- | ------------------------------------------------------------------------------------ |
| `minimal`   | `secrets`, `supabase` and `cicd` only, on the commit and PR passes.                  |
| `vibecoder` | Every Tier 1 and Tier 2 rule, agent-safety and test-integrity everywhere, verify on. |
| `strict`    | Every rule, and `failOn: high` on the commit and PR passes.                          |

## `rules`

Per-rule overrides, keyed by the permanent rule id from [Rules](Rules):

```yaml
rules:
  WEB-024: off # turn one rule off, repo-wide
  SEC-*: off # a whole family, by glob
  *: off # everything (then re-enable what you want below)
  AGT-016: { severity: medium, options: { maxFiles: 40 } }
```

Resolution is most-specific-first: `SEC-001` beats `SEC-*`, which beats `*`. `severity` changes the
reported level without changing what the rule detects. `options` is per rule; unknown options are
ignored with a warning rather than failing the run.

An id that does not exist is not an error — a typo matches nothing.

## `ignore`

`ignore.paths` is the glob dialect people actually write, applied before any work happens:

| Pattern                      | Matches                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| `docs/`                      | everything under `docs/`, at any depth (`docs/` is shorthand for `docs/**`) |
| `**/*.sql`                   | every `.sql` file anywhere                                                  |
| `src/**/*.test.ts`           | test files under `src` at any depth                                         |
| `apps/dashboard/src/mock.ts` | exactly that path                                                           |
| `?`                          | one character, never `/`                                                    |
| leading `./` or `/`          | ignored                                                                     |

An ignored file is never parsed, never sent to OSV and never sent to the model.

`ignore.rules` drops findings by rule slug before scoring and rendering. The count is reported, never
silently dropped:

```
1 finding suppressed by `ignore.rules` in `.repo-doctor.yml`.
```

| Prefer                    | When                                                     |
| ------------------------- | -------------------------------------------------------- |
| `ignore.rules`            | A rule is wrong for this repository, for every change.   |
| `repo-doctor-ignore`      | One line is wrong, and the reason is worth writing down. |
| `/repodoctor ignore <id>` | One finding is wrong for this pull request, this once.   |

## Inline ignores

```
// repo-doctor-ignore SEC-011: generated fixture, not a real credential
```

The comment goes on the same line or the line above, in any of `//`, `#`, `--` or `<!-- -->`. The
reason is required: `AGT-024` reports an ignore without one, and more than three ignores in a single
change is reported as a mass suppression.

## `verify`

The `VER` pack runs the repository's own commands. Nothing here runs unless the caller asked for it:
the Action with `verify: true`, the CLI with `check --verify`, or MCP with the same flag. The Worker
has no checkout, and the commit pass never executes a pull request's code.

```yaml
verify:
  commands:
    build: make dist # only for the step you want to override
  timeoutSec: 600
```

By default the steps come from the repository, not from config: the package manager is read from the
lockfile (`pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `package-lock.json`), and `lint`, `typecheck`,
`test` and `build` run only if `package.json` declares a script with that name — with `install
--frozen-lockfile` first. A project with no `lint` script is not made to run one.

`commands` replaces that detection per step. Any command works, so `build: make dist` is enough for a
Makefile project. An empty value (`lint: ""`) switches one step off and leaves the rest on.
`timeoutSec` is per command, and a command that overruns it is reported as a timeout rather than a
failure.

The steps run in this order and stop at the first failure: `install`, `lint`, `typecheck`, `test`,
`build`. A broken lockfile stops before `build`, and one failing step is one finding, not five. The
first error line the command printed becomes the `fixHint`, credentials in that line are redacted,
and the finding is reported against `package.json` because the manifest is what says what runs.

Verification commands run with a minimal environment: `PATH`, `HOME`, the locale and `CI=true`, and
nothing else. Repository code must not inherit the token that is reviewing it.

## `agents`

`detect` decides whether a change was authored by a coding agent: branch prefix, commit trailer or a
known bot author. `profile: strict` then bumps agent-sensitive rules by one severity level and lets
`low` confidence findings appear in the report (they still do not block).

Detection is a hint, never an accusation: the report says "agent-authored commit" and nothing else.

## `baseline`

A fingerprint list of findings that already existed when the team adopted the tool.

```json
{
  "version": 1,
  "createdAt": "2026-12-03T00:00:00.000Z",
  "fingerprints": ["0a713dfea620ca8c"]
}
```

Commit and pull request passes report a baselined finding as known, exclude it from the score and
never block on it; a scheduled scan reports totals plus everything that is new since the baseline.
The file is read from the **base ref**, so a pull request cannot excuse its own findings by editing
the baseline in the same change. A baseline that cannot be parsed is a note in the summary, never a
crashed review — and never a silent "clean".

```bash
repo-doctor baseline update   # rewrite the file from a full scan
repo-doctor baseline show     # what is in it
```

## The scheduled pass

`passes.scheduled` describes the one pass that runs without a diff: cron, `workflow_dispatch`, or
`repo-doctor scan`.

| Key         | Default     | Meaning                                                                                                               |
| ----------- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| `cron`      | `0 3 * * 1` | What the App schedules and what `init` writes into the workflow. Informational for the Action.                        |
| `history`   | `false`     | Reserve for the history rules; no rule reads it yet.                                                                  |
| `openIssue` | `true`      | Keep one `Repo health` issue up to date. Needs `issues: write`.                                                       |
| `badge`     | `true`      | Publish `repo-doctor-badge.json` on the `repo-doctor-data` branch. Needs `contents: write`; public repositories only. |

Both outputs are best-effort: without the permission the scan still runs and the check summary says
which grant is missing. See [GitHub Action](GitHub-Action.md#the-scheduled-pass-report-badge-and-trend).

## Precedence

| Setting   | Wins                                                                        |
| --------- | --------------------------------------------------------------------------- |
| `failOn`  | Action input `fail-on` > `.repo-doctor.yml` `passes.<pass>.failOn` > preset |
| AI review | Action input `ai-review: "false"` > `rules.AIR-001` > default on            |
| OSV       | Action input `osv: "false"` > `rules.DEP-*` > default on                    |

## Broken configuration is not fatal

A review must not be blocked because the config file has a typo. Every problem is collected as a
warning and shown under **Review notes** in the check summary, next to the findings:

| Problem                                    | Behaviour                                      |
| ------------------------------------------ | ---------------------------------------------- |
| File is not valid YAML                     | defaults used, `config: could not be parsed …` |
| Unknown top-level key                      | key ignored, warning names it                  |
| `passes.pr.failOn: sometimes`              | default `critical`, warning                    |
| `ignore.paths: "docs/"` (string, not list) | default `[]`, warning                          |
| `verify.timeoutSec: 0`                     | default 600, warning                           |
| `verify.commands.lint: 42`                 | override dropped, warning                      |
| `rules.SEC-001: sometimes`                 | override dropped, warning                      |
| `.repo-doctor.yml` cannot be fetched       | defaults used, warning names the reason        |
| version 1 file found                       | mapped to version 2, one deprecation warning   |

That is the whole contract: **the review always runs**, and anything surprising is visible in the
summary instead of silently changing the result.

## Complete example

A strict monorepo:

```yaml
version: 2
preset: strict

ignore:
  paths:
    - "**/*.test.ts"
    - "**/*.stories.tsx"
    - "docs/**"
    - "fixtures/**"

rules:
  AIR-001: off
  SBA-001: { options: { publicTables: ["events", "pricing_plans"] } }

verify:
  commands:
    lint: pnpm lint
    typecheck: pnpm typecheck
    test: pnpm test -- --reporter=json
```

A repository that is still adopting the tool:

```yaml
version: 2
preset: minimal
passes:
  pr: { failOn: never }
ignore:
  paths: ["legacy/**"]
```

## Where the file is read from

Both hosts call the same helper:

```
GET /repos/{owner}/{repo}/contents/.repo-doctor.yml?ref={pull.base.sha}
```

with `contents: read`, which the default `GITHUB_TOKEN` already has. The checkout in the workflow is
irrelevant — the file is read from the **base commit** through the API. A pull request that edits
`.repo-doctor.yml` gets judged by the old rules, and the new ones apply from the next pull request
onward. That is the point: configuration is not part of the diff being reviewed.
