# GitHub Action

The Action packages the same engine as the App: fetch the diff, run the analyzers, publish a check
run and a review, exit non-zero when `failOn` is met. No server, no database, no queue.

## Workflow

One workflow covers all three passes; `pass: auto` reads the event and runs the right one.

```yaml
name: repo-doctor
on:
  push:
  pull_request:
  schedule:
    - cron: "0 3 * * 1" # weekly full scan
  workflow_dispatch:

permissions:
  contents: read # read the diff, .repo-doctor.yml and (for a scan) the checkout
  pull-requests: write # post the review and inline comments
  checks: write # publish the check run

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
        with:
          ai-review: "false"
```

The checkout step is optional for the push and pull request passes (they talk to the API), but it
keeps the job usable as a normal CI step and costs a few seconds. **A scan needs it**: a scheduled or
manually dispatched run reads the files on disk.

## Passes

| Event                           | Pass that runs     | Check run                                   | Diff                                                                                                                          |
| ------------------------------- | ------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `push`                          | commit             | `repo-doctor / commit` on the pushed commit | `before...after`; for a new branch, its oldest commit's parent; for a branch that starts at a root commit, the pushed commits |
| `pull_request`                  | pr                 | `repo-doctor / pr` on the head commit       | The pull request's files, plus a review with inline comments                                                                  |
| `schedule`, `workflow_dispatch` | scheduled / manual | `repo-doctor / scan` on `GITHUB_SHA`        | The whole checkout                                                                                                            |

A push that deletes a branch or moves a tag is skipped with a line in the job log: there is no code
in it to review.

Set `pass` to force one — useful for a second opinion on a merged commit, or to run the full scan on
a pull request. An explicit `pass` that the event cannot satisfy (for example `pass: pr` on a push)
is skipped rather than failed.

## The scheduled pass: report, badge and trend

A scan has no pull request to comment on, so it writes where a maintainer looks once a week.

**One issue, updated forever.** The scan creates `Repo health: 87/100 (▲ +3)` labeled `repo-doctor`
and rewrites it on every run: score, severity and category breakdown, the ten worst findings, how
many are new since the last scan and how many are gone. The identity of that issue is a hidden
marker in its body, not its title — the title carries the score, and the score moves. A duplicate
that a crashed run or a reopened copy left behind is closed, so the repository keeps one report.

**The trend has no database.** The previous score and finding ids live inside the same hidden
marker, so the next run reads its own history out of the issue it is about to update. Nothing to
host, nothing to migrate, and the history survives a fork. It also means a hand-edited issue loses
its trend — the report says `no prior scan` and starts again from the current score.

**The badge.** `repo-doctor-badge.json` in shields.io's endpoint format is committed to the orphan
branch `repo-doctor-data`, one commit per score change and none when the score is stable. Add this
to a README:

```markdown
![repo-doctor](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/OWNER/REPO/repo-doctor-data/repo-doctor-badge.json)
```

The branch is public the moment the repository is, so the badge is only published for public
repositories. It needs `contents: write`; set `passes.scheduled.badge: false` to stop writing it
altogether. The issue needs `issues: write` and `passes.scheduled.openIssue: false` turns it off.

**The job summary.** The same report, minus the hidden marker, is written to the run's summary page,
so `workflow_dispatch` answers "how healthy is this repository?" without opening an issue.

None of this can fail the job. A missing permission becomes a note in the check summary — the scan
still reports what it found.

```yaml
permissions:
  contents: write # badge on repo-doctor-data
  issues: write # the health report
  checks: write
  security-events: write # SARIF upload
```

## Inputs

| Input          | Default                     | Meaning                                                                                                                             |
| -------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pass`         | `auto`                      | `auto` maps the event (see above). Force `commit`, `pr`, `scheduled` or `manual`.                                                   |
| `github-token` | `${{ github.token }}`       | Needs `contents: read`, `pull-requests: write`, `checks: write`; `issues: write` and `contents: write` for the scheduled pass.      |
| `fail-on`      | from `.repo-doctor.yml`     | `critical`, `high` or `never`. Overrides the config file.                                                                           |
| `ai-review`    | `true`                      | Run the model pass. Ignored when `llm-api-key` is empty.                                                                            |
| `llm-api-key`  | empty                       | Any OpenAI-compatible chat completions endpoint.                                                                                    |
| `llm-model`    | `gpt-4o-mini`               | Model name.                                                                                                                         |
| `llm-base-url` | `https://api.openai.com/v1` | Point it at a gateway, Azure, OpenRouter, a local vLLM.                                                                             |
| `osv`          | `true`                      | Query OSV for dependency advisories. `false` makes the run fully offline.                                                           |
| `verify`       | `false`                     | Run the repository's own install, lint, typecheck, test and build. Executes the pull request's code, so it is off unless asked for. |
| `sarif-file`   | `repo-doctor.sarif`           | Write SARIF 2.1.0 here for code scanning. Empty disables the file.                                                                  |

An input value that is not understood — `fail-on: severe`, `osv: no` — is never silently ignored: the
workflow gets a warning annotation and the check summary says which value was used instead.

## Outputs

| Output         | Example                                 | Use                                                      |
| -------------- | --------------------------------------- | -------------------------------------------------------- |
| `score`        | `75`                                    | Gate a later step, or publish it as a badge.             |
| `conclusion`   | `failure`                               | `success` / `neutral` / `failure`, same as the check.    |
| `findings`     | `1`                                     | Count of findings.                                       |
| `pass`         | `commit`                                | Which pass ran: `commit`, `pr`, `scheduled` or `manual`. |
| `sarif`        | `repo-doctor.sarif`                       | Absolute path of the SARIF file, empty when disabled.    |
| `health-issue` | `12`                                    | Number of the health report issue. Scheduled pass only.  |
| `badge`        | `https://raw.githubusercontent.com/...` | Raw URL of the badge JSON. Scheduled pass only.          |

```yaml
- id: doctor
  uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
- if: steps.doctor.outputs.conclusion == 'failure'
  run: echo "repo-doctor found ${{ steps.doctor.outputs.findings }} issue(s)"
```

## Code scanning (optional)

The Action writes SARIF 2.1.0 next to the check run, so the same findings can also land in the
Security tab — as alerts that survive the pull request, carry the rule id, and are visible to anything
that reads code scanning rather than Markdown:

```yaml
permissions:
  contents: read
  pull-requests: write
  checks: write
  security-events: write # only needed for the upload step

steps:
  - uses: actions/checkout@v7
  - id: doctor
    uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
  - if: always() # upload whatever was found, even when the check failed the job
    uses: github/codeql-action/upload-sarif@v3
    with:
      sarif_file: ${{ steps.doctor.outputs.sarif }}
      category: repo-doctor
```

`repo-doctor.sarif` lands in the workspace, so add it to `.gitignore` (or point `sarif-file` at
`${{ runner.temp }}/repo-doctor.sarif`). `category` keeps these alerts in their own bucket, separate
from CodeQL's. The file is written before the outputs and before `setFailed`, so a blocked pull
request still produces one.

The document holds the rule id, the path and line, the masked explanation and the finding id as its
fingerprint — no line text, no diff, no credential. `sarif-file: ""` turns it off for workflows that
only want the check run.

## What the job log shows

```
version: 2
preset: vibecoder
passes.commit: secrets+agent-safety+test-integrity+verify · failOn critical · minConfidence high
passes.pr: all · failOn critical · minConfidence medium
passes.scheduled: all · failOn never · minConfidence low (cron 0 3 * * 1, history false)
rules: SEC-011=off, DEP-001={"options":{"minSeverity":"high"}}
verify: none (timeout 600s)
agents.profile: balanced
ignore.paths: [bench/cases/**]
ignore.rules: []
baseline: off
repo-doctor: 75/100 (failure), 1 finding(s)
##[error]repo-doctor blocked this pull request: 1 finding(s) at or above critical
```

The first four lines are the resolved configuration — the file as it was actually read, after defaults
and after action inputs. When a run surprises you, look there first.

## When the job fails

`failOn` controls both the check conclusion and the process exit code. That is deliberate: a check
that says "failure" without failing the job cannot block a merge through branch protection.

| You want                                    | Set                                                    |
| ------------------------------------------- | ------------------------------------------------------ |
| Block merges on critical only (default)     | nothing                                                |
| Block merges on high and above              | `fail-on: high`                                        |
| Report without ever blocking                | `fail-on: never`                                       |
| Never fail the _job_, keep the check honest | `fail-on: never` + branch protection on the check name |

## Permissions and forks

A `pull_request` from a fork gets a **read-only** `GITHUB_TOKEN`. The Action can read the diff, run
every analyzer and print the score, but the check run and the review call fail with `403`. The Action
treats that as a warning, not an error, and the job still reports the score. Dependabot PRs are the
same story.

Three ways out:

1. Use the App — it authenticates as an installation, not as the PR author.
2. Use `pull_request_target` with a checkout of the base branch. This runs with write permissions and
   the _base_ code; never check out and execute the head branch under `pull_request_target`.
3. Accept the log-only result for forks.

## Runtime and bundle

`action.yml` declares `runs.using: node24` and a single `dist/index.cjs` (~1.5 MB) built by esbuild
from the workspace packages. There is no install step at runtime: the Action works on a runner with no
`node_modules`, which is why the bundle is committed.

CI enforces the bundle:

```yaml
- run: pnpm build
- run: git diff --exit-code -- packages/action/dist
```

If you change anything in `packages/core`, `packages/github` or `packages/action`, run `pnpm build`
and commit the regenerated bundle, or the build job fails. That check exists because a stale bundle
silently ships old rules to every consumer.

## Pinning a version

```yaml
- uses: Jivaansh-Yadav/repo-doctor/packages/action@v1 # moving major tag, follows every release
- uses: Jivaansh-Yadav/repo-doctor/packages/action@v0.2.4 # exact release, immutable
```

Releases are cut by `release-please` from conventional commits, tagged `vX.Y.Z`. `v1` is a tag, not a
branch: the maintainers move it onto the newest release with `pnpm tag:major`, so `@v1` picks up fixes
without you editing the workflow. Pin `@vX.Y.Z` when you want the bytes to stay
identical until you choose to move.

Never point the step at `@main`. A branch is whatever was pushed last, including a half-finished
change, and `uses:` resolves it at job start with no record of what you got.

The project is still `0.x`, so `v1` currently moves with `0.x` releases. The inputs and outputs on
this page are nonetheless the stable interface the tag promises, which is why it exists.

Using the Action from the same repository does not need a tag at all:

```yaml
- uses: ./packages/action
```

That is what this repository's own `repo-doctor.yml` does, so every pull request here is reviewed by the
code in the pull request.

## Cost

- Runner: one `ubuntu-latest` job, ~30 seconds.
- OSV: one HTTPS request per changed dependency, 8 s timeout, cached for the run.
- Model: only when `llm-api-key` is set and `ai-review` is on. 15 files, 12k characters each, one
  retry on unparsable output.
- Nothing else leaves the runner.

## Troubleshooting

| Symptom                                  | Cause                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| `Resource not accessible by integration` | permissions block missing `checks: write` / `pull-requests: write`           |
| No check run appears, job passes         | fork PR with a read-only token; look at the log                              |
| Score is always 100                      | `pull_request` event only sees the diff — confirm the PR actually adds lines |
| `Dependency check unavailable` note      | OSV unreachable or `osv: "false"`; the run continues by design               |
| Bundle drift in CI                       | `pnpm build` not run before committing                                       |
