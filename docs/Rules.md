# Rules

Every rule reads added lines only. A finding carries: `rule`, `severity`, `file`, `line`, `title`,
`explanation`, an optional single-line `fix`, and a stable `id`.

The `id` is a hash of the rule, the path and the line text — so the same mistake in two files gets two
ids, and the same finding keeps its id across pushes. That is what `/repodoctor ignore <id>` and
`/repodoctor explain <id>` address.

| Severity   | Score penalty | Annotation level |
| ---------- | ------------- | ---------------- |
| `critical` | 25            | `failure`        |
| `high`     | 10            | `failure`        |
| `medium`   | 3             | `warning`        |
| `low`      | 1             | `notice`         |

A rule that is wrong for your repository can be dropped by id: `ignoreRules: ["secrets/high-entropy"]`
in `.repo-doctor.yml`, globs included. It is the narrow version of `rules.secrets.enabled`, and
[Configuration](Configuration.md#ignorerules) explains when to prefer one over the other.

---

## Secrets

All secrets rules are `critical` unless marked otherwise, and all of them mask the value: the finding
shows `abcd...` and the length, never the credential. A finding is suppressed when the value looks
like a placeholder (see below).

### `secrets/aws-access-key` — critical

Fires on an AWS access key id (`AKIA…`) on an added line. Fix: deactivate the key in IAM, issue a new
one, load it from a secret.

### `secrets/github-token` — critical

Fires on `ghp_`, `gho_`, `ghu_`, `ghs_` and `github_pat_` tokens. Tokens in git history stay valid
until revoked, so rotating is not optional.

### `secrets/private-key` — critical

Fires on a `-----BEGIN … PRIVATE KEY-----` header, including the `RSA`, `EC`, `OPENSSH` and `PGP`
variants.

### `secrets/slack-token` — critical

Fires on `xoxb-`, `xoxp-`, `xoxa-`, `xoxr-`, `xoxs-` tokens.

### `secrets/stripe-live-key` — critical

Fires on live Stripe keys (`sk_live_`, `rk_live_`). Live keys move money, so the explanation says so.

### `secrets/google-api-key` — critical

Fires on `AIza…` keys.

### `secrets/supabase-secret-key` — critical

Fires on Supabase's newer `sb_secret_…` keys.

### `secrets/supabase-service-role` — critical

Fires on a JWT whose payload says `"role":"service_role"`. This key bypasses Row Level Security
entirely: leaking it is equivalent to handing over the database.

### `secrets/db-url-with-password` — high

Fires on a connection string that carries a password in its userinfo (`scheme://user:<password>@host/db`).
The check looks at the password only, so a host like `db.example.com` does not hide it, and a
documented placeholder (`postgres://user:REPLACE_ME@host/db`) is suppressed like any other.

> The first version of this paragraph used a connection string with a realistic password in it, and
> repo-doctor flagged this page on the pull request that added the docs. The rule was right; the
> example was wrong.

### `secrets/jwt-in-secret-variable` — high

Fires when a variable whose name promises a secret (`secret`, `token`, `api_key`, `password`,
`credential`, `auth`) is assigned a JWT literal. Supabase `anon` keys are excluded on purpose: they
are meant to ship to browsers, and the service-role key has its own rule.

### `secrets/high-entropy` — high

Fires on a quoted literal of at least 20 characters whose Shannon entropy is above 4.0 bits per
character **and** whose identifier looks sensitive (`clientSecret`, `apiKey`, `dbPassword`,
`private_key`, …). Lockfiles, minified JS, source maps, binaries and fonts are skipped up front, as
are paths in `ignorePaths`.

### Placeholder suppression

A value is not reported when it is obviously not real:

- shorter than 8 characters, or all one character
- contains a space, starts with `<`, `{`, `$`, `.`, `/` or `~`
- contains `your`, `xxx`, `example`, `changeme` / `change_me` / `change-me`, `placeholder`,
  `replace`, `dummy`, `redacted`, `sample`, `fake`, `todo` or `fixme`
- starts with `test_` / `test-`
- contains four or more `*`

The same markers suppress a match in a Markdown file within ten lines of the match — so a README
that documents a key format does not fire. A URL is never treated as the word "example", even on
`db.example.com`.

---

## Supabase and SQL

Five rules, all restricted to `supabase/migrations/**` and `.sql` files unless noted.

### `supabase/rls-missing` — critical

Fires when a pull request creates a table (`create table public.x`) without a matching
`alter table … enable row level security` in the same diff. With the anon key, a table without RLS is
readable and writable by anyone holding the public key — which is everyone using the app.

The explanation admits the honest caveat: a migration outside the pull request might already enable
RLS, in which case the finding should be ignored.

Matching happens on SQL that actually runs: string literals, `$tag$` function bodies and comments are
blanked first, so a `create table` inside a log message is not a finding, and an
`enable row level security` inside a helper function does not silence one.

```sql
create table public.invoices ( … );                                  -- fires
alter table public.invoices enable row level security;               -- does not fire
```

### `supabase/policy-open` — high

Fires on a `create policy` whose `using` or `with check` clause is `true`. A policy that is always
true is the same as no policy, but it _looks_ protected.

### `supabase/anon-grant` — high

Fires on `grant all | insert | update | delete | truncate … to anon`. Reads for `anon` are a design
choice; writes usually are not.

### `supabase/public-bucket` — medium

Fires when a storage bucket is created with `public = true`. Public buckets are served to the internet
regardless of RLS.

### `supabase/service-key-client` — critical

Fires when `SUPABASE_SERVICE_ROLE_KEY`, `service_role` or an `sb_secret_…` key appears in a file
that runs in the browser: a `"use client"` module, a `.tsx`/`.jsx` file, anything under
`components/`, `hooks/`, `pages/` or `public/`, or a file named `client.*` / `browser.*`. Files under
`server/`, `api/`, `actions/`, `middleware/`, `jobs/`, `workers/` and `*.server.ts` are exempt — that
is where the key belongs.

Configuration: `rules.supabaseRls.publicTables` lists tables that are meant to be public. A table on
that list produces no `rls-missing` finding.

---

## Dependencies

### `deps/osv` — severity of the advisory

Fires when a dependency added or bumped in this pull request is affected by a known advisory in
[OSV](https://osv.dev). One finding per dependency, at the severity of the most severe advisory that
matches `rules.dependencies.minSeverity` (default `high`).

The finding lists every matching advisory, each with its fix version when OSV knows one, and the fix
is a single-line version bump in the manifest.

This rule needs the network. When OSV is unreachable the run continues and adds a note
(`Dependency check unavailable: …`) — an unavailable dependency database must not turn into a blocked
pull request.

---

## AI review

### `ai/<rule>` — as returned by the model

The model pass looks for problems the deterministic rules do not encode: an authorization check that
is missing, a query built by concatenation, a token compared with `!==`.

Every suggestion is verified before it is published:

1. The file must be one that was actually sent to the model.
2. The line number must exist in the diff and the quoted line must match the added line text.
3. If a replacement is offered, it must be a single line.
4. Anything that fails verification is dropped and counted in a note:
   `N AI suggestions discarded after verification.` — never silently.

The pass is off when there is no API key, when `rules.aiReview.enabled` is `false`, or when the
Action is given `ai-review: "false"`. It never runs on a fork PR through the Action, because the
token cannot read the diff there.

---

## What is not a rule

repo-doctor has no data-flow analysis, no taint tracking and no cross-file reasoning. It finds mistakes
that are wrong on their own line and reports them with the fix. Anything that needs to understand a
program as a whole belongs in a different tool — see [Limits and FAQ](Limits-and-FAQ.md).
