# Benchmark

Twenty-three pull request diffs with the findings they must produce. `pnpm bench` runs them all,
prints a table, rewrites `RESULTS.md`, and exits non-zero when recall drops below 85%, precision
below 90%, or any clean case produces a finding.

A case is a small JSON file:

```json
{
  "name": "aws-access-key",
  "suite": "secrets",
  "files": [{ "path": "src/config.ts", "status": "modified", "patch": "@@ -1 +1,2 @@\n …" }],
  "expect": [{ "rule": "secrets/aws-access-key", "path": "src/config.ts", "line": 2 }]
}
```

- `suite` is `secrets`, `supabase`, `deps`, `ai` or `clean`. A `clean` case must produce nothing.
- `expect[].line` is optional; omit it when only the rule and the file matter.
- `osv` maps `name@version` to the advisories the fake OSV client returns, so dependency cases work
  offline.
- `llm` holds the model response the fake LLM client returns for AI cases.

## Credentials in the fixtures

Some cases need a value that looks like a real credential. Those are written as `{{TOKEN}}`
placeholders and expanded by `run.ts`, which assembles them from adjacent literals. Nothing in the
repository therefore contains a credential-shaped string, which keeps GitHub's push protection (and
every other scanner) from blocking the repository or from filing alerts for fixtures.

Add a new placeholder to `FAKE_CREDENTIALS` in `run.ts` when a case needs one, and keep the value
obviously fake.
