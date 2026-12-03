# Demo

Five pull requests that show what repo-doctor reports — and one that shows it staying quiet.

| Pull request | Expected |
|---|---|
| `demo/leaked-aws-key` | critical `secrets/aws-access-key` |
| `demo/supabase-table-without-rls` | critical `supabase/rls-missing` |
| `demo/vulnerable-dependency` | high `deps/osv` (axios 1.6.0) |
| `demo/risky-delete-route` | AI finding: unauthenticated delete |
| `demo/clean-component` | no findings, score 100, success |

## Run it

Against a scratch repository with repo-doctor installed (App or Action):

```bash
gh auth login
node demo/create-prs.mjs --dry-run   # see what will happen
node demo/create-prs.mjs
```

The script branches from the default branch, writes one small change per branch, pushes, and opens
the pull request. It refuses to run on a dirty working tree and leaves you back on the base branch
when it finishes.

Everything it writes is fake: the AWS key is the canonical AWS example value, the database has no
password, and the endpoint deletes a user that never existed. Run it against a repository you own
anyway — a real webhook will really comment on it.

## Without GitHub

The same five changes exist as benchmark cases, so the engine can be exercised offline:

```bash
pnpm bench
```

Each file in `bench/cases/` is a diff plus the findings it must produce.
