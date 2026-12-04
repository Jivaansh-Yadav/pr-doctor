# Benchmark

`pnpm bench` runs forty-six hand-written pull request diffs, compares what the engine reports with
what each case declares, prints a table, rewrites `bench/RESULTS.md`, and exits non-zero if the result
is worse than the gate.

```
suite       cases  tp   fp   fn   clean
agent       9      8    0    0    0
ai          2      2    0    0    0
cicd        3      3    0    0    0
clean       9      0    0    0    0
containers  2      2    0    0    0
deps        3      3    0    0    0
secrets     6      6    0    0    0
supabase    6      6    0    0    0
tests       5      5    0    0    0
verify      1      1    0    0    0
all       46     36   0    0    0

precision 100.0%  recall 100.0%
```

| Gate        | Threshold  | Why                                                   |
| ----------- | ---------- | ----------------------------------------------------- |
| recall      | ≥ 85%      | a rule that stops firing must break CI, not slide     |
| precision   | ≥ 90%      | noise is how a review tool gets switched off          |
| clean cases | 0 findings | a false positive on a clean diff is the worst failure |

The recall gate is 85% rather than 100% so that a genuinely new rule with one known miss can land; the
precision gate is 90% because a tool that cries wolf twice in ten findings is already unusable.

## Anatomy of a case

`bench/cases/table-without-rls.json`:

```json
{
  "name": "table-without-rls",
  "suite": "supabase",
  "files": [
    {
      "path": "supabase/migrations/0003_orders.sql",
      "status": "added",
      "patch": "@@ -0,0 +1,4 @@\n+create table public.orders (\n+  id uuid primary key,\n+  total int\n+);"
    }
  ],
  "expect": [
    { "rule": "supabase/rls-missing", "path": "supabase/migrations/0003_orders.sql", "line": 1 }
  ]
}
```

| Field                     | Meaning                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `name`                    | shown in the table and in failures                                                               |
| `suite`                   | `agent`, `secrets`, `supabase`, `deps`, `ai`, `tests`, `verify`, `cicd`, `containers` or `clean` |
| `files[].path`            | the path the diff is attributed to                                                               |
| `files[].patch`           | a real unified patch, hunks and all                                                              |
| `files[].content`         | the file body, for a rule that reads one (`verify`)                                              |
| `expect[].rule`           | the rule id that must appear                                                                     |
| `expect[].path` / `.line` | where it must appear; `line` is optional                                                         |
| `osv`                     | `name@version` → advisories, so dependency cases run offline                                     |
| `llm`                     | the model response the fake LLM client returns                                                   |
| `registry`                | package name → `exists`; a name left out counts as published                                     |
| `exec`                    | command → `{ code, stdout, stderr }`; an unlisted command succeeds                               |

`clean` cases are the other half of the contract: seven ordinary pull requests — a docs change, an
`.env.example`, a lockfile update, a migration that _does_ enable RLS, a React component, a workflow
step, a new test — each of which must produce **nothing**. They are the reason the placeholder detection exists:
an `.env.example` full of `<your-key-here>` must not fire.

## Credentials in the fixtures

Cases need values that look like real credentials, and the repository must not contain any. Two
mechanisms:

```jsonc
// in a case
"patch": "@@ -1,2 +1,3 @@\n+const key = \"{{STRIPE_LIVE_KEY}}\";"
```

```ts
// bench/run.ts
const FAKE_CREDENTIALS = { STRIPE_LIVE_KEY: "sk_" + "live_" + "…" };
const expand = (text: string) =>
  text.replace(/\{\{([A-Z_]+)\}\}/g, (_, name) => FAKE_CREDENTIALS[name]);
```

`loadCases()` expands placeholders in every `patch` and in every `llm.response`. The value is
assembled from adjacent literals at runtime, so no file in the tree — not the case, not the runner,
not the test — contains a credential-shaped string. That is what keeps GitHub push protection (and
every other scanner) from blocking a commit or filing fixture alerts.

Add one to `FAKE_CREDENTIALS` when a case needs a new shape, and keep the fake obviously fake.

## Adding a case

1. Write the diff you would see in a real pull request — ideally one taken from an actual review.
2. Decide what the engine should say. If the honest answer is "nothing", make it a `clean` case.
3. Run `pnpm bench`. A failure prints the case, the expected findings and the actual ones.
4. Commit the case and the regenerated `RESULTS.md`.

A new rule is not done until it has a case. That is the whole point: the benchmark is the definition
of "works", and it is the only place where precision and recall are numbers rather than opinions.

## What the benchmark does not prove

- It is not adversarial: the cases are written by the same people who write the rules.
- Thirty-two diffs cannot represent a codebase. Recall on real repositories is lower.
- The AI cases use recorded model responses, so they test the **verification** of model output, not
  the model itself.
- No case covers a 300-file pull request, a truncated patch or a rate-limited API.

## Related

- [Rules](Rules.md) — what each rule is supposed to catch.
- [Development](Development.md) — the CI job that runs the benchmark on every push.
