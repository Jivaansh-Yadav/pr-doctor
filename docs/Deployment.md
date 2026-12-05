# Deployment

Three pieces of infrastructure, each optional in a different way:

| Piece               | Needed for                              | Without it                                                                           |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
| Supabase (Postgres) | dashboard history, `/repodoctor ignore` | reviews work, dashboard shows the demo dataset, `ignore` returns "store unavailable" |
| Cloudflare Worker   | the GitHub App                          | use the Action instead                                                               |
| Cloudflare Pages    | the dashboard                           | use the Action, or run the dashboard locally                                         |

The deploy workflow is written so that a repository **without** these credentials still has a green
`Deploy` job: every credential-dependent step is skipped, while install, typecheck and the dashboard
build still run. That is what a clone of this repository sees.

## 1. Database (Supabase)

```bash
supabase link --project-ref <ref>
supabase db push            # applies supabase/migrations/*.sql
```

Two migrations:

| Migration               | Contents                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_init.sql`         | `repositories`, `reviews`, `ignores`; RLS on all three; `revoke all … from anon, authenticated`; indexes on `full_name`, `installation_id`, review recency |
| `0002_public_repos.sql` | the public-visibility flag the dashboard reads                                                                                                             |

The access model is deliberately paranoid: RLS is on, **no policy grants anything** to `anon` or
`authenticated`, and the grants are revoked as well. The worker uses the service key, which bypasses
RLS. A mistake in a future policy still cannot expose rows through the public anon key.

## 2. Worker (Cloudflare)

```bash
cd apps/worker
pnpm exec wrangler kv namespace create DEDUPE       # → wrangler.toml
pnpm exec wrangler queues create prdoctor-review
pnpm exec wrangler queues create prdoctor-review-dlq
```

Edit `apps/worker/wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "DEDUPE"
id = "<the id printed by the command>"

[[queues.producers]]
binding = "REVIEW_QUEUE"
queue = "prdoctor-review"

[[queues.consumers]]
queue = "prdoctor-review"
max_batch_size = 3
max_batch_timeout = 10
max_retries = 3
dead_letter_queue = "prdoctor-review-dlq"
```

Secrets:

```bash
pnpm exec wrangler secret put GITHUB_APP_ID
pnpm exec wrangler secret put GITHUB_PRIVATE_KEY     # paste the .pem; newlines are preserved
pnpm exec wrangler secret put GITHUB_WEBHOOK_SECRET
pnpm exec wrangler secret put LLM_API_KEY            # optional
pnpm exec wrangler secret put SUPABASE_URL           # optional
pnpm exec wrangler secret put SUPABASE_SERVICE_KEY   # optional
```

Deploy, then point the GitHub App's webhook at `https://<worker>/webhook` and press **Ping** — you
should get a green delivery and `{ "ok": true }`.

### Environment matrix

| Name                    | Kind   | Required | Effect when missing                        |
| ----------------------- | ------ | -------- | ------------------------------------------ |
| `GITHUB_APP_ID`         | secret | yes      | every webhook fails signature/installation |
| `GITHUB_PRIVATE_KEY`    | secret | yes      | cannot mint installation tokens            |
| `GITHUB_WEBHOOK_SECRET` | secret | yes      | every delivery is rejected with 401        |
| `LLM_API_KEY`           | secret | no       | AI analyzer is skipped, no note, no cost   |
| `LLM_MODEL`             | var    | no       | `gpt-4o-mini`                              |
| `LLM_BASE_URL`          | var    | no       | `https://api.openai.com/v1`                |
| `SUPABASE_URL`          | secret | no       | in-memory store; dashboard unavailable     |
| `SUPABASE_SERVICE_KEY`  | secret | no       | same                                       |
| `ENVIRONMENT`           | var    | no       | telemetry label only                       |
| `DASHBOARD_ORIGIN`      | var    | no       | CORS allows `http://localhost:3000`        |
| `OSV_ENDPOINT`          | var    | no       | `https://api.osv.dev/v1/query`             |
| `NPM_ENDPOINT`          | var    | no       | `https://registry.npmjs.org`               |

Rotating a secret takes effect on the next request; no redeploy is needed. Rotating the GitHub App
private key is `wrangler secret put GITHUB_PRIVATE_KEY` and nothing else.

## 3. Dashboard (Cloudflare Pages)

```bash
cd apps/dashboard
VITE_API_BASE=https://<worker-host> pnpm build
pnpm exec wrangler pages deploy dist --project-name prdoctor-dashboard
```

Then set `DASHBOARD_ORIGIN` on the worker to the Pages URL so CORS matches, and redeploy the worker.

Both variables are build-time and optional:

| Variable         | Default                                  | What it changes                                |
| ---------------- | ---------------------------------------- | ---------------------------------------------- |
| `VITE_API_BASE`  | empty (same origin, proxied in `vite dev`) | Where `/api/public/repos` is read from          |
| `VITE_DOCS_BASE` | this repository's `docs/Rules.md` on `main` | Where a rule id links for the long explanation |

With no reachable API the dashboard shows its sample estate, so a Pages deploy without a Worker is a
readable demo rather than a broken page. The sample data is compiled in, not fetched: nothing is
written and no request leaves the browser.

## The `Deploy` workflow

`.github/workflows/deploy.yml` runs on every push to `main` and on demand. Four jobs, each with a
`production` environment:

| Job                   | Steps                                    | Skips when                       |
| --------------------- | ---------------------------------------- | -------------------------------- |
| `database migrations` | `supabase/setup-cli`, `supabase db push` | `SUPABASE_ACCESS_TOKEN` is empty |
| `worker`              | install, typecheck, `wrangler deploy`    | `CLOUDFLARE_API_TOKEN` is empty  |
| `dashboard`           | install, build, `wrangler pages deploy`  | `CLOUDFLARE_API_TOKEN` is empty  |
| `smoke test`          | `pnpm smoke` against `vars.API_BASE_URL` | the variable is unset            |

Repository secrets it reads: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_ACCESS_TOKEN`,
`SUPABASE_DB_URL`. Repository variables: `API_BASE_URL` (used by the smoke job only).

This is why a fork — or this repository before you configure anything — has a passing `Deploy`:
nothing is skipped _silently_, each skipped step appears in the job log with its reason.

## Smoke test

```bash
SMOKE_URL=https://<worker-host> pnpm smoke
```

It checks `/healthz` for `{ ok: true }` and a version, and fails non-zero otherwise. Useful right after
a deploy, and as a canary in the deploy workflow.

## Rolling back

| Piece      | Rollback                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------- |
| Worker     | `wrangler deployments list` → `wrangler rollback <id>`                                   |
| Dashboard  | Cloudflare Pages → Deployments → _Rollback to this deployment_                           |
| Migrations | additive only, by design; write a new migration rather than dropping a column            |
| Action     | repoint consumers at the previous tag; the bundle is in git, so a tag is a full rollback |

## Checklist for a real installation

- [ ] GitHub App created with the four permissions and three events
- [ ] `.pem` stored as `GITHUB_PRIVATE_KEY`, App ID as `GITHUB_APP_ID`
- [ ] webhook secret stored, and identical to the one in the App settings
- [ ] KV namespace id in `wrangler.toml`, both queues created
- [ ] migrations applied, or Supabase deliberately omitted
- [ ] `DASHBOARD_ORIGIN` matches the deployed dashboard
- [ ] ping delivery green
- [ ] one real pull request reviewed, one inline comment applied
- [ ] `/repodoctor rerun` and `/repodoctor ignore <id>` tested by a maintainer
- [ ] a non-maintainer's `/repodoctor rerun` does nothing
