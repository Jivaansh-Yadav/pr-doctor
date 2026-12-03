# GitHub App

The App is the multi-repository deployment: a Cloudflare Worker receives webhooks, verifies them,
enqueues a job, runs the same engine as the Action, and publishes a check run and a review as the
installation. It adds what an Action cannot do: fork PRs, slash commands, per-repository ignores, and
a dashboard.

## Create the App

GitHub → Settings → Developer settings → **New GitHub App** —
[github.com/settings/apps/new](https://github.com/settings/apps/new).

| Field                                  | Value                                                           |
| -------------------------------------- | --------------------------------------------------------------- |
| Homepage URL                           | your dashboard or repository URL                                |
| Webhook URL                            | `https://<worker-host>/webhook`                                 |
| Webhook secret                         | a long random string; the same value as `GITHUB_WEBHOOK_SECRET` |
| Repository permissions → Checks        | **Read and write**                                              |
| Repository permissions → Pull requests | **Read and write**                                              |
| Repository permissions → Contents      | **Read only**                                                   |
| Repository permissions → Metadata      | **Read only**                                                   |
| Everything else                        | No access                                                       |
| Subscribe to events                    | **Pull request**, **Issue comment**, **Ping**                   |

That is the entire permission set. There is no write access to code, no access to Actions secrets, no
organisation administration.

Then generate a private key (`.pem`), note the App ID, and install the App on the repositories you
want reviewed.

## What happens on a pull request

```
GitHub ──webhook──▶ POST /webhook
                      │ 1. HMAC-SHA256 over the raw body, timing-safe compare
                      │ 2. X-GitHub-Delivery recorded in KV (a retry is dropped)
                      │ 3. pure decide(): event → review | command | reply | ignored
                      ▼
                REVIEW_QUEUE (one message per review)
                      ▼
                consumer: bounded to 3 messages, 3 retries, then the DLQ
                      │ installation token → fetch diff → analyzers → score
                      ▼
          check run  +  review (edited in place)  +  inline comments
                      ▼
              Supabase (metadata only)  ──▶  dashboard
```

### Which events do something

| Event                           | Action                                                     |
| ------------------------------- | ---------------------------------------------------------- |
| `pull_request.opened`           | review                                                     |
| `pull_request.synchronize`      | review (new commits)                                       |
| `pull_request.reopened`         | review                                                     |
| `pull_request.ready_for_review` | review (drafts were skipped)                               |
| `pull_request.*` draft          | ignored until it is not a draft                            |
| `pull_request.*` from a bot     | ignored — this is what stops a loop with other bots        |
| `issue_comment.created` on a PR | command, if the first line starts with `/repodoctor`         |
| `issue_comment` on an issue     | ignored                                                    |
| `ping`                          | `200 { ok: true }` — the "test" button in the App settings |

Every other event, and every malformed payload, is ignored with a reason and a `200`. GitHub retries
anything that is not a 2xx, so an event repo-doctor does not understand must not be able to retry
forever.

### Idempotency

Two jobs for the same commit would post two reviews. Three things prevent it:

1. `X-GitHub-Delivery` is written to the `DEDUPE` KV namespace; a repeat delivery short-circuits.
2. The review comment carries `<!-- pr-doctor -->`; if it exists, it is **edited**, never duplicated.
3. The check run is created against the head SHA, so a rerun replaces the previous result for that
   commit.

## Commands

Comment on a pull request. Only the first non-empty line counts, and it must start with `/repodoctor`.

| Command                          | Effect                                               |
| -------------------------------- | ---------------------------------------------------- |
| `/repodoctor rerun`                | review the latest commit again                       |
| `/repodoctor explain <finding-id>` | what the finding means, where to look, how to fix it |
| `/repodoctor ignore <finding-id>`  | stop reporting that finding in this repository       |
| `/repodoctor` (alone)              | print the help text                                  |

Finding ids appear in the check summary and in every inline comment. `<finding-id>` is a 16-character
hash of rule, path and line text.

Authorization: state changes (`rerun`, `ignore`) require **push access** to the repository. The
permission check happens in the webhook handler, before the job is queued; a commenter without push
access gets no action and no error message, which keeps the bot from being an oracle for permissions.
Commands are rate-limited per actor per hour through the same KV namespace (20 per actor per hour).

`ignore` writes to the `ignores` table, so it survives the pull request — it is a repository-level
suppression, unlike `ignorePaths`, which is per configuration file.

## Dashboard

`apps/dashboard` is a React + Vite app that reads two public endpoints:

| Endpoint                             | Returns                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `GET /api/public/repos`              | repositories that opted into public visibility: `{ owner, name, fullName }` |
| `GET /api/public/repos/:owner/:repo` | the repository summary plus its last 30 reviews                             |
| `GET /healthz`                       | `{ ok: true, version }`                                                     |

Private repositories are **absent**, not forbidden: an unlisted repository and a private one return
the same `404`, so the endpoint cannot be used to enumerate private repositories. Responses are
`cache-control: public, max-age=60` and CORS is limited to `DASHBOARD_ORIGIN`.

With no `SUPABASE_URL`, the dashboard renders a bundled demo dataset instead of an empty page — that
is how it can be developed and shown without a database.

## What is stored

Metadata only: rule id, severity, path, line number, score, conclusion, duration, timestamps, and the
finding ids that were ignored. **No diff text, no line content, no file contents.** The dashboard can
never show you what the code said, only what was wrong with it.

## Operations

| Concern          | Where                                                                    |
| ---------------- | ------------------------------------------------------------------------ |
| Worker logs      | `wrangler tail`, plus Workers Logs (`observability.enabled = true`)      |
| Metrics          | optional Analytics Engine dataset, one data point per review             |
| Failed jobs      | dead-letter queue `prdoctor-review-dlq`                                  |
| Health           | `GET /healthz` returns the running version                               |
| Rate limits      | GitHub secondary limits are retried with backoff in `@repo-doctor/github`   |
| Rotating the key | new `.pem`, `wrangler secret put GITHUB_PRIVATE_KEY`, no redeploy needed |

A failed review reports itself before it is retried: the catch block patches the check to
`neutral` with the title "repo-doctor could not finish" and the error inside the summary, so a broken run
leaves an explanation rather than a check stuck on _pending_. The message is then retried up to three
times and finally lands in the dead-letter queue.

## Limits specific to the App

- One webhook endpoint; a second environment needs a second App or a proxy.
- The queue consumer batch is 3, so a burst of forty pull requests drains in roughly fourteen
  sequential iterations — fine for a team, not for a monorepo with hundreds of daily PRs.
- AI review runs on the Worker: 30 s timeout, 12k characters per file, 60k per prompt, 15 files by
  default (`rules.aiReview.maxFiles`, at most 50).
- The dashboard shows the last 30 reviews per repository.

See [Deployment](Deployment.md) for the infrastructure and [Security Model](Security-Model.md) for the
properties above in detail.
