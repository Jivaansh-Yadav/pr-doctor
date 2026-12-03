# Configuration

One file at the root of the repository: `.prdoctor.yml`. It is read from the **base ref** of the pull
request, never from the head, so a contribution cannot loosen the rules that judge it.

```yaml
version: 1
failOn: critical # critical | high | never
ignorePaths: [] # globs, relative to the repository root
ignoreRules: [] # rule ids or globs to drop altogether: secrets/high-entropy, ai/*, deps/*

rules:
  secrets:
    enabled: true
  supabaseRls:
    enabled: true
    publicTables: [] # ["public.events", "events"]
  dependencies:
    enabled: true
    minSeverity: high # critical | high | medium | low
  aiReview:
    enabled: true
    maxFiles: 15
```

Anything you leave out takes the default above. `version: 1` is the only accepted version today.

## `failOn`

Controls the conclusion of the check run **and** the exit code of the Action:

| `failOn`             | `failure` when                    | Otherwise                                                    |
| -------------------- | --------------------------------- | ------------------------------------------------------------ |
| `critical` (default) | a critical finding exists         | `neutral` if there are findings, `success` if there are none |
| `high`               | a critical or high finding exists | same                                                         |
| `never`              | never                             | always `success`                                             |

`failOn: never` still reports every finding — it only refuses to block. The Action input `fail-on`
overrides this key for that workflow.

## `ignorePaths`

A small, deliberately predictable glob dialect — the subset people actually write:

| Pattern                      | Matches                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| `docs/`                      | everything under `docs/`, at any depth (`docs/` is shorthand for `docs/**`) |
| `**/*.sql`                   | every `.sql` file anywhere                                                  |
| `src/**/*.test.ts`           | test files under `src` at any depth                                         |
| `apps/dashboard/src/mock.ts` | exactly that path                                                           |
| `?`                          | one character, never `/`                                                    |
| leading `./` or `/`          | ignored                                                                     |

Ignored paths are skipped by every analyzer, not filtered afterwards — an ignored file is never
parsed, never sent to OSV and never sent to the model.

Typical uses:

```yaml
ignorePaths:
  - "**/*.test.ts" # tests contain fake credentials
  - "docs/**" # documentation shows key formats
  - "packages/**/fixtures/**" # fixtures are fake by definition
  - "bench/cases/**" # this repository's own benchmark data
```

## `ignoreRules`

The per-rule switch. `ignorePaths` decides *where* a rule looks; `ignoreRules` decides *which* rules
are allowed to speak, and it applies to every analyzer at once:

```yaml
ignoreRules:
  - "secrets/high-entropy" # one rule
  - "ai/*" # the whole model pass
  - "deps/*" # every dependency finding
```

Matching is the same glob dialect as `ignorePaths`, applied to the rule id instead of a path, so
`supabase/*` and `*` both work. Suppressed findings are dropped before scoring and before rendering —
they cannot fail the check — and the count is reported as a note in the check summary, never silently:

```
1 finding suppressed by `ignoreRules` in `.prdoctor.yml`.
```

| Prefer | When |
| ------ | ---- |
| `ignoreRules` | A rule is wrong for this repository, for every pull request. |
| `/prdoctor ignore <id>` | One finding is wrong for this pull request, this once. |

A rule id that does not exist is not an error — a typo simply matches nothing. `describeConfig` prints
the list in the job log, so a surprising result can be traced back to the line that caused it.

## `rules.secrets.enabled`

Turns the whole secrets analyzer off. Useful when another scanner owns that job and you do not want
two comments on the same line.

## `rules.supabaseRls`

`enabled: false` disables all five Supabase rules.

`publicTables` lists tables that are _supposed_ to be readable without RLS. Both `public.events` and
`events` are accepted; quotes are stripped. A listed table produces no `rls-missing` finding, and if
the same table also has an open policy the policy still fires — the allowlist is about intent, not
about silencing everything.

## `rules.dependencies`

`minSeverity` is the floor for `deps/osv`: with the default `high`, a medium advisory on a bumped
package is not reported. `enabled: false` skips OSV entirely, which also makes the whole review
offline.

## `rules.aiReview`

`enabled: false` is the right setting for a deterministic pipeline — the model pass adds variance to
the score. `maxFiles` caps how many files are sent (default 15, accepted range 1–50), which is also
the main cost control. Each file is clipped to 12k characters and the whole prompt to 60k.

The pass additionally requires an API key: `llm-api-key` on the Action, `LLM_API_KEY` on the Worker.
Without one, `aiReview.enabled: true` is simply ignored — no key, no cost, no findings.

## Precedence

| Setting   | Wins                                                                         |
| --------- | ---------------------------------------------------------------------------- |
| `failOn`  | Action input `fail-on` > `.prdoctor.yml` > default `critical`                |
| AI review | Action input `ai-review: "false"` > `.prdoctor.yml` `rules.aiReview.enabled` |
| OSV       | Action input `osv: "false"` > `.prdoctor.yml` `rules.dependencies.enabled`   |

## Broken configuration is not fatal

A review must not be blocked because the config file has a typo. Every problem is collected as a
warning and shown under **Review notes** in the check summary, next to the findings:

| Problem                                   | Behaviour                                             |
| ----------------------------------------- | ----------------------------------------------------- |
| File is not valid YAML                    | defaults used, `configuration could not be parsed: …` |
| `version` missing or not `1`              | defaults used, warning                                |
| Unknown top-level key                     | key ignored, warning names it                         |
| Unknown key inside a rule block           | key ignored, warning names it                         |
| `failOn: sometimes`                       | default `critical`, warning                           |
| `ignorePaths: "docs/"` (string, not list) | default `[]`, warning                                 |
| `.prdoctor.yml` cannot be fetched         | defaults used, warning names the reason               |
| `rules.aiReview.maxFiles: 100`            | default 15, warning                                   |

That is the whole contract: **the review always runs**, and anything surprising is visible in the
summary instead of silently changing the result.

## Complete example

A strict monorepo configuration:

```yaml
version: 1
failOn: high

ignorePaths:
  - "**/*.test.ts"
  - "**/*.stories.tsx"
  - "docs/**"
  - "fixtures/**"

rules:
  secrets:
    enabled: true
  supabaseRls:
    enabled: true
    publicTables:
      - "public.events"
      - "public.pricing_plans"
  dependencies:
    enabled: true
    minSeverity: medium
  aiReview:
    enabled: false
```

A permissive one for a repository that is still adopting the tool:

```yaml
version: 1
failOn: never
ignorePaths:
  - "legacy/**"
rules:
  dependencies:
    enabled: false
```

## Where the file is read from

Both hosts call the same helper:

```
GET /repos/{owner}/{repo}/contents/.prdoctor.yml?ref={pull.base.sha}
```

with `contents: read`, which the default `GITHUB_TOKEN` already has. The checkout in the workflow is
irrelevant — the file is read from the **base commit** through the API. A pull request that edits
`.prdoctor.yml` gets judged by the old rules, and the new ones apply from the next pull request
onward. That is the point: configuration is not part of the diff being reviewed.
