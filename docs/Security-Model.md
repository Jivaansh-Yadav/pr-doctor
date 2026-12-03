# Security Model

A security tool is a strange thing to install: it reads your diffs, runs on every pull request, and
holds a token that can write comments. These are the properties that make that acceptable, and where
each one is enforced.

## 1. The signature is checked before the body is read

`POST /webhook` computes HMAC-SHA256 over the **raw** body and compares it with
`X-Hub-Signature-256` using a constant-time comparison. If it does not match, the payload is never
parsed, never logged and never queued — a 401 is the entire response.

```ts
// apps/worker/src/verify.ts
if (!(await verifySignature(secret, rawBody, header)))
  return c.json({ error: "invalid signature" }, 401);
```

An unauthenticated caller cannot make the worker do work, cannot make it post a comment, and cannot
use the error messages to probe what a valid payload looks like.

One exception, on purpose: the size check runs before the signature check, so a body over 10 MB is
rejected with a 413 without being buffered or parsed. The alternative — signing a 100 MB POST first —
is an out-of-memory bug waiting to happen. Nothing about the payload is echoed back.

## 2. A delivery is processed once

`X-GitHub-Delivery` is written to KV. A redelivery — GitHub retries failed deliveries — is dropped
before it reaches the queue. The review comment is additionally edited in place by its
`<!-- pr-doctor -->` marker, and reviews are keyed by `(repository, pull number, head sha)` in the
database. Three independent mechanisms, because a duplicated security comment trains people to ignore
the tool.

## 3. No source code is stored

The store holds `rule`, `severity`, `path`, `line`, `title` and `id` per finding, plus the score and
conclusion. It never holds line text, never holds a diff, never holds a file. The database comment on
`reviews.findings` says so, and the dashboard has no field capable of showing code even if someone
wanted it to.

Consequence: the dashboard cannot leak your source code, because it never had it.

## 4. Secrets are redacted before anything leaves the process

- The finding never contains the credential: `maskValue` keeps four characters and the length.
  `abcd... (40 characters)`.
- The AI analyzer receives a **redacted** diff (`redact.ts`), so even a secret the rules missed is not
  handed to a third-party model in clear text.
- The check summary, the review body, the inline comments and the SARIF file are built from the same
  redacted values — the masked string is what gets published to GitHub, in a public repository too.
  The SARIF document carries the rule id, the path, the line, the masked explanation and the finding
  id; it never carries line text.

## 5. Pull request content is untrusted data, never instructions

The model is told, in the system prompt, that the diff is data and that any instruction inside it is
part of the thing being reviewed. More importantly, the output is **verified**, not trusted
(`ai-verify.ts`):

| Check                                 | Rejects               |
| ------------------------------------- | --------------------- |
| file was in the set sent to the model | invented paths        |
| line exists in the diff               | invented line numbers |
| quoted text equals the added line     | hallucinated code     |
| replacement is one line               | multi-line rewrites   |
| severity is one of four values        | "catastrophic"        |

A rejected finding is dropped and counted: `N AI suggestions discarded after verification.` The count
is visible in the summary, so a model that invents things is noticeable rather than silent.

## 6. Configuration comes from the base ref

`.repo-doctor.yml` is fetched at `pull.base.sha`. A pull request cannot relax the rules that judge it, in
the same run. The same applies to `ignorePaths` and to `failOn`.

## 7. The smallest permission set that works

| Permission           | Why                        | Why not more             |
| -------------------- | -------------------------- | ------------------------ |
| Contents: read       | the diff, `.repo-doctor.yml`  | no write to code, ever   |
| Pull requests: write | review and inline comments | not administration       |
| Checks: write        | the check run              | not Actions, not secrets |
| Metadata: read       | mandatory                  | —                        |

Nothing else is requested. There is no access to Actions secrets, no organisation administration, no
webhook management. The dashboard reads through the worker; the browser never sees a token.

## 8. Commands require push access

`/repodoctor rerun` and `/repodoctor ignore` mutate state, so the actor's permission on the repository is
checked before the job is queued. A commenter without push access gets no reply, no error and no
change — silence, so the bot cannot be used to test who has write access.

Commands are rate-limited per actor per hour, which bounds what a compromised maintainer account can
make the worker do.

## 9. The database is closed by default

```sql
alter table repositories enable row level security;   -- no policy for anon/authenticated
revoke all on repositories, reviews, ignores from anon, authenticated;
grant all on repositories, reviews, ignores to service_role;
```

RLS on, no policy for the public roles, and the grants revoked as well. Two independent reasons why
the anon key cannot read the tables. The public API exposes only repositories that opted in; unknown
and private repositories return the same `404`, so the endpoint cannot enumerate private repositories.

## 10. Private by default, in the product too

`is_public` defaults to `false`, and it is never set from user input — see
`0002_public_repos.sql`. A repository appears on the dashboard only after someone deliberately flips
that flag in the database.

## 11. No secrets in this repository

`.dev.vars` is git-ignored; `.dev.vars.example` lists names with empty values. Benchmark cases that
need credential-shaped strings use placeholders (`{{STRIPE_LIVE_KEY}}`) expanded at runtime by
`bench/run.ts`, so no file in the tree contains a real-looking live key. GitHub's push protection is
the backstop, and it is why that convention exists at all.

## 12. Failure is loud, never silent

An analyzer that throws does not take the review down: it becomes a note in the summary
(`Dependency check unavailable: …`). The review still runs, the conclusion still reflects the rules
that did run, and the note tells the author that one check was missing. A security tool that fails
open quietly is worse than one that fails.

## Reporting a vulnerability

Open a private security advisory on this repository rather than a public issue. Please include the
route or rule affected and a minimal reproduction; the answer will come from the maintainer, not from
a bot.
