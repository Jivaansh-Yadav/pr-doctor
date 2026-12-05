# Quick Start

Two ways in. The Action takes one file and five minutes; the App takes a Worker, a webhook and about
twenty minutes but adds commands, a dashboard and fork support.

## The Action — five minutes

Add `.github/workflows/repo-doctor.yml`:

```yaml
name: repo-doctor
on: pull_request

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

Commit it on a branch, open a pull request, and watch the **Checks** section. You should see one
check run named `repo-doctor / pr` within about thirty seconds.

`ai-review: "false"` is deliberate for the first run: the model pass needs an API key, and it is
better to see the deterministic rules on their own before adding an expensive one.

### What you get

1. **A check run.** Conclusion `success`, `neutral` or `failure` from `failOn`. Up to 50 annotations
   per call, chunked beyond that, each pointing at the exact added line.
2. **A review comment.** One comment, edited in place on later pushes (never a second copy), with the
   severity table, the top findings, and any review notes.
3. **Inline comments with fixes.** Up to 30, highest severity first. When the fix is a single line —
   a `process.env.NAME` replacement, a version bump in `package.json`, an
   `alter table … enable row level security` — it is posted as a GitHub suggestion block you can
   apply with one click.
4. **Outputs** for later steps: `score`, `conclusion`, `findings`.

### Prove it works

Open a pull request that adds this file:

```sql
-- supabase/migrations/0009_notes.sql
create table public.notes (
  id uuid primary key default gen_random_uuid(),
  body text
);
```

The check should fail with a `supabase/rls-missing` critical finding on line 1, and the inline
comment should carry the `alter table public.notes enable row level security;` fix. Delete the file
(or enable RLS) and the check turns green.

### When the job fails on purpose

`failOn: critical` (the default) makes the _job_ fail, not just the check, so branch protection
blocks the merge. If you want the check without blocking:

```yaml
with:
  fail-on: never # report, always conclude success
```

## The App — twenty minutes

Prerequisites: a Cloudflare account, Node 22, pnpm 9, and a GitHub account that can create a GitHub
App.

Create the App before the secrets below: Settings → Developer settings → **New GitHub App**
([direct link](https://github.com/settings/apps/new)). [GitHub App](GitHub-App.md) lists every field;
the App ID and the private key it gives you are the first two secrets.

```bash
pnpm install
cd apps/worker

pnpm exec wrangler kv namespace create DEDUPE     # paste the id into wrangler.toml
pnpm exec wrangler queues create prdoctor-review
pnpm exec wrangler queues create prdoctor-review-dlq

pnpm exec wrangler secret put GITHUB_APP_ID
pnpm exec wrangler secret put GITHUB_PRIVATE_KEY  # the .pem, newlines included
pnpm exec wrangler secret put GITHUB_WEBHOOK_SECRET
pnpm exec wrangler secret put LLM_API_KEY         # optional: enables the AI pass

pnpm deploy
```

Then, in the settings of the App you just created:

| Setting                | Value                                                               |
| ---------------------- | ------------------------------------------------------------------- |
| Webhook URL            | `https://<worker-host>/webhook`                                     |
| Webhook secret         | the value you gave `GITHUB_WEBHOOK_SECRET`                          |
| Events                 | _Pull request_, _Issue comment_, _Ping_                             |
| Repository permissions | Contents: read, Pull requests: write, Checks: write, Metadata: read (add Issues: write for critical-finding issues) |

Install it on one repository, open a pull request, and the same three artefacts appear within
seconds — this time from the queue, with delivery dedupe and retries.

Add the dashboard by setting `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` (see
[Deployment](Deployment.md)) and deploying `apps/dashboard` to Cloudflare Pages.

## Which one should I use?

- **One repository, or evaluating:** the Action. Nothing to host.
- **An organisation, or you want commands and history:** the App.
- **Forks and dependabot PRs:** the App. A `pull_request` from a fork gets a read-only token, so the
  Action cannot create a check or a comment. It still computes a score and logs it.

## Next

- Tune it with [Configuration](Configuration.md).
- Understand a finding in [Rules](Rules.md).
- Read [Limits and FAQ](Limits-and-FAQ.md) before you trust it blindly.
