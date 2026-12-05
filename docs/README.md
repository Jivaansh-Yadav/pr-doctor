# repo-doctor

Security review for pull request diffs. repo-doctor reads the **lines a pull request adds** and reports
leaked secrets, unsafe Supabase/SQL, vulnerable dependencies and risky code — as a check run, a
review with inline fixes, and a dashboard.

```
src/config.ts:12                       critical  secrets/aws-access-key     AWS access key committed
supabase/migrations/0003_orders.sql:1  critical  supabase/rls-missing       Table without RLS
package.json:14                        high      deps/osv                    axios@1.6.0 has 1 advisory
```

Nothing is computed from the whole repository: only added lines, so a pre-existing problem is never
re-reported on every pull request. No source code is stored. Nothing reaches a model before the
secrets in it have been redacted.

## Pick how to run it

|                    | [GitHub Action](GitHub-Action.md)      | [GitHub App](GitHub-App.md)                        |
| ------------------ | -------------------------------------- | -------------------------------------------------- |
| Install            | One workflow file in your repository   | Hosted worker + webhook                            |
| Needs              | Nothing but the default `GITHUB_TOKEN` | GitHub App credentials, a queue, optional database |
| Slash commands     | —                                      | `/repodoctor rerun`, `explain`, `ignore`             |
| Dashboard          | —                                      | Yes                                                |
| Retries, dedupe    | Workflow-level                         | Queue with a dead-letter queue                     |
| Fork pull requests | Cannot publish (read-only token)       | Works                                              |

Both paths run the same engine from `@repo-doctor/core`, so a finding on one is a finding on the other.

These pages are also published as a wiki: <https://github.com/Jivaansh-Yadav/repo-doctor/wiki>.

## Start here

- **[Quick Start](Quick-Start.md)** — the Action in five minutes, the App in twenty.
- **[Rules](Rules.md)** — every rule id, what makes it fire, how to fix it, and when it is wrong.
- **[Comparison](Comparison.md)** — what an agent gets back, how it differs from the reviewers and
  scanners already in the loop, and where it is weaker.
- **[Configuration](Configuration.md)** — the `.repo-doctor.yml` reference.
- **[GitHub Action](GitHub-Action.md)** — inputs, outputs, permissions, forks, cost.
- **[GitHub App](GitHub-App.md)** — app creation, webhook, commands, dashboard, operations.
- **[Architecture](Architecture.md)** — modules, request lifecycle, scoring, why `core` has no I/O.
- **[Deployment](Deployment.md)** — Supabase, Cloudflare Workers, Pages, secrets, rollback.
- **[Security Model](Security-Model.md)** — the ten properties and how each is enforced.
- **[Benchmark](Benchmark.md)** — 23 diffs, precision/recall gates, how to add a case.
- **[Development](Development.md)** — scripts, tests, releases, what CI checks.
- **[Limits and FAQ](Limits-and-FAQ.md)** — what it will not catch, and the questions that follow.

## Status of this repository

Everything below is produced by the workflows in `.github/workflows`, not by hand.

| Signal                                                | Where it comes from                                 |
| ----------------------------------------------------- | --------------------------------------------------- |
| `248` unit and integration tests                      | `pnpm test` — `CI` workflow                         |
| `23` benchmark diffs, precision `100%`, recall `100%` | `pnpm bench` — fails below 90% / 85%                |
| Action bundle reproducible                            | `git diff --exit-code -- packages/action/dist`      |
| Workflows linted                                      | `actionlint` job                                    |
| Releases                                              | `release-please` on conventional commits            |
| repo-doctor reviews repo-doctor                           | `repo-doctor` workflow dogfooding `./packages/action` |

## License

MIT.
