# CLI

`repo-doctor` runs anywhere Node 20 runs: a terminal, a pre-commit hook, a CI job, or a coding agent
that wants to check its own work before it says it is done. Same rules, same score, same finders as
the App and the Action — only the host is different.

```bash
npx --no-install repo-doctor check --staged --format agent
```

Not published to npm yet: from a checkout of this repository, build it once and use the package
script.

```bash
pnpm install
pnpm build              # builds the Action, the worker, the dashboard and the CLI
pnpm cli --help         # node packages/cli/bin/repo-doctor.mjs --help
```

A project that vendored the CLI can also call `node_modules/.bin/repo-doctor`.

## Commands

| Command    | What it does                                                                    | Exit code                                  |
| ---------- | ------------------------------------------------------------------------------- | ------------------------------------------ |
| `check`    | Reviews one change: staged, a branch diff, named files, or the working tree.    | 0 clean / 1 blocked / 2 usage / 3 degraded |
| `scan`     | Reviews the whole repository, online, with every rule.                          | same                                       |
| `fix`      | Applies the fixes a rule marked `safe`.                                         | same                                       |
| `baseline` | `show` or `update` `.repo-doctor/baseline.json`.                                | same                                       |
| `explain`  | Explains a rule id, a rule slug, or a 16-character finding id.                  | same                                       |
| `rules`    | Lists the registry, filtered by category or tier.                               | 0 / 2                                      |
| `init`     | Writes the config, the workflow, the pre-commit hook and the `AGENTS.md` block. | 0 / 2 / 3                                  |

`repo-doctor help <command>` prints one command's usage.

## Exit codes

| Code | Meaning                                                                                 | What a script should do                     |
| ---- | --------------------------------------------------------------------------------------- | ------------------------------------------- |
| `0`  | Nothing at or above the gate.                                                           | Continue.                                   |
| `1`  | Findings at or above the gate.                                                          | Stop, or fix them.                          |
| `2`  | The command was used wrongly: unknown option, unknown format, missing path, bad ref.    | Fix the invocation.                         |
| `3`  | The check could not finish: a write failed, a rule crashed, the config would not parse. | Look at the message; do not treat as clean. |

Code `3` exists so "I could not look" is never confused with "I looked and found nothing".

## Formats

`--format text|json|agent|sarif|md`, default `text`.

| Format  | For                                                                               |
| ------- | --------------------------------------------------------------------------------- |
| `text`  | A person at a terminal. Colour only when stdout is a TTY and `NO_COLOR` is unset. |
| `json`  | A script: score, conclusion, stats, every finding with its patch.                 |
| `agent` | A model. Compact, stable keys, ASCII only, and a `next` line saying what to do.   |
| `sarif` | GitHub code scanning.                                                             |
| `md`    | A job summary or a comment.                                                       |

`agent` is the one to use in a loop with a coding agent:

```json
{
  "status": "fail",
  "pass": "local",
  "score": 62,
  "summary": "1 critical. Fix the critical-or-above findings before committing.",
  "findings": [
    {
      "id": "3f1c9b7a2d4e5f60",
      "rule": "SEC-001",
      "severity": "critical",
      "file": "src/config.ts",
      "line": 4,
      "why": "An AWS access key id in the diff is a live credential…",
      "fix": "Deactivate the key in IAM, issue a replacement, and load it from a secret manager.",
      "autofix": false
    }
  ],
  "next": "Fix the findings above, then run `repo-doctor check --staged --format agent` again."
}
```

`status` is `fail` when anything is at or above the gate, `warn` when there are findings below it,
and `pass` when there are none. A finding the baseline already knows carries `"baselined": true` — it
is reported, it does not block.

## Scopes

`check` reviews one scope, chosen by exactly one flag:

| Flag                | Reads                                        |
| ------------------- | -------------------------------------------- |
| `--staged`          | What the next commit would contain.          |
| `--diff <base>`     | `<base>...HEAD`.                             |
| `--paths <file...>` | The named files, whole.                      |
| _(none)_            | The working tree, including untracked files. |

A path that is not in the repository, or a ref that does not exist, is a usage error — not an empty
review.

## Which config a command uses

| Command             | Config from                                                                               | Baseline from    |
| ------------------- | ----------------------------------------------------------------------------------------- | ---------------- |
| `check`             | The working tree (`.repo-doctor.yml`, else the deprecated `.prdoctor.yml`, else defaults) | The working tree |
| `scan`              | The working tree                                                                          | The working tree |
| `init --migrate`    | The old `.prdoctor.yml`                                                                   | —                |
| Action, pr pass     | The base ref                                                                              | The base ref     |
| Action, commit pass | The commit before the push, or the default branch for a new branch                        | The same ref     |

The App and the Action read the config from a reference the change cannot edit. A local check cannot
do that — there is no server to ask — so it reads the working tree and says which file it used at
the top of the report. That is the honest trade: a contributor who loosens the config locally sees
the loosened answer locally, and the pull request is still judged by the base ref.

`check` is offline and never runs a command unless you pass `--verify`. `scan` is online (OSV) and may run the `verify`
commands declared in the config. The split is deliberate: a pre-commit hook must not wait on the
network or execute a project's test suite.

## Tuning the gate

```bash
repo-doctor check --staged --fail-on never     # report, never block
repo-doctor check --staged --fail-on high      # block on high and critical
repo-doctor check --staged --online            # add the OSV lookup
repo-doctor check --diff main --verify         # also run the repo's own lint/test/build
```

`--fail-on` overrides the config for this run only. `--pass local|commit|pr` decides which pass's
settings apply; `local` is the default and behaves like `commit`.

## Baseline

A repository with a lot of history adopts repo-doctor without a red build:

```bash
repo-doctor baseline update      # fingerprint every finding that exists today
repo-doctor baseline show        # print what is stored
```

`baseline update` scans the whole repository and writes `.repo-doctor/baseline.json` — fingerprints
only, no code and no secrets. Commit it. From then on those findings are reported as known and do
not block; anything new does. Fingerprints are `rule:path:line:hash`, so editing the file moves the
line and the finding comes back — that is intended: a known finding in code that is being changed
should be looked at again.

## Fix

```bash
repo-doctor fix --staged --dry-run     # what would change
repo-doctor fix --staged --rule DEP-001
```

Only fixes a rule declared `safe` are applied: a version bump in a dependency file, not "delete this
assertion". A `review` fix is a suggestion for a person or an agent, so `fix` prints it and leaves
the file alone. Edits are applied bottom-up, and a line that no longer exists is skipped rather than
guessed at.

## Init

```bash
repo-doctor init                          # config, workflow, hook, AGENTS.md block
repo-doctor init --preset strict
repo-doctor init --no-hook --no-workflow
repo-doctor init --migrate                # carry .prdoctor.yml settings into .repo-doctor.yml
```

What it writes:

| Path                                | What it is                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `.repo-doctor.yml`                  | The config, with the preset's categories spelled out. Validated by parsing it before writing.                        |
| `.github/workflows/repo-doctor.yml` | push, pull_request, schedule and workflow_dispatch, with `pass: auto`.                                               |
| `.githooks/pre-commit`              | `repo-doctor check --staged --fail-on critical`, plus `core.hooksPath .githooks`.                                    |
| `AGENTS.md`                         | A block between `<!-- repo-doctor:start -->` and `<!-- repo-doctor:end -->`, the only part `init` will ever rewrite. |

`init` is idempotent: it compares before writing, keeps a file that differs, and only replaces it
with `--force`. If `AGENTS.md` has one marker without the other it reports a conflict and changes
nothing — guessing which half is meant would lose text.

The hook is a guard, not a dependency. It exits 0 when `repo-doctor` is not installed (`command -v`,
then `npx --no-install`), so a teammate without the tool can still commit, and it honours
`REPO_DOCTOR_SKIP=1` for a deliberate bypass.

`--migrate` reads the old `.prdoctor.yml`, writes every setting it implied into a version 2 file, and
leaves the old file alone; delete it when you are ready. A version 2 file wins either way.

## In an agent loop

A prompt that works:

```
Before you say the task is done, run:
  repo-doctor check --staged --format agent
Fix every finding whose status makes it a failure, then run it again until status is "pass".
Do not edit .repo-doctor.yml, and do not add an ignore comment, unless I ask you to.
```

The `next` field repeats that instruction each run, so a fresh agent does not need to be told twice.
