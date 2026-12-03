# Rules

Every rule has a permanent id (`SEC-001`, `AGT-007`) that never changes meaning. The old slug
(`secrets/aws-access-key`) is printed next to it for one release so existing configs and saved
links keep working; both spellings are accepted in `.repo-doctor.yml`.

A finding carries the rule id, its severity and confidence, the file and line, one sentence of
`why`, one concrete `fixHint`, and often a suggested replacement. Its `id` is a fingerprint of
the rule, the path and the line text — never the line number — so a finding keeps its id when
the code moves, and `/repodoctor ignore <id>` keeps suppressing the right thing.

| Severity   | Score penalty | Annotation level |
| ---------- | ------------- | ---------------- |
| `critical` | 25            | `failure`        |
| `high`     | 10            | `failure`        |
| `medium`   | 3             | `warning`        |
| `low`      | 1             | `notice`         |
| `info`     | 0             | `notice`         |

A rule can be switched off by id, by family (`SEC-*`) or by its old slug, and a pass keeps its
own confidence floor; [Configuration](Configuration.md) lists every field.

---

## Rules

| Rule | What it catches | Severity | Passes | Cost | Tier |
| --- | --- | --- | --- | --- | --- |
| [`SEC-001`](#sec-001) | AWS access key id committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-002`](#sec-002) | GitHub token committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-003`](#sec-003) | Private key committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-004`](#sec-004) | Slack token committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-005`](#sec-005) | Stripe live secret key committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-006`](#sec-006) | Google API key committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-007`](#sec-007) | Supabase secret key committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-008`](#sec-008) | Supabase service-role JWT committed | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-009`](#sec-009) | Database URL with an inline password | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-010`](#sec-010) | JWT assigned to a secret-named variable | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`SEC-011`](#sec-011) | High-entropy string assigned to a sensitive name | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`SBA-001`](#sba-001) | Row Level Security is not enabled for a new table | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`SBA-002`](#sba-002) | Permissive RLS policy allows every row | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`SBA-003`](#sba-003) | Anonymous role can write to a table | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`SBA-004`](#sba-004) | Storage bucket created as public | medium | commit, pr, scheduled, manual, local | fast | 1 |
| [`SBA-005`](#sba-005) | Service-role key referenced in client code | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`DEP-001`](#dep-001) | Known advisory on an added or changed dependency | high | commit, pr, scheduled, manual, local | medium | 1 |
| [`AIR-001`](#air-001) | AI review of the change | medium | pr, scheduled, manual | slow | 1 |
| [`AGT-024`](#agt-024) | Inline ignore without a reason | medium | commit, pr, scheduled, manual | fast | 1 |

---

## Secrets

<a id="sec-001"></a>

### SEC-001 · AWS access key id committed

- **Id:** `SEC-001` · **alias:** `secrets/aws-access-key` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Deactivate the key in IAM, issue a replacement, and load it from a secret manager or CI secret.

<a id="sec-002"></a>

### SEC-002 · GitHub token committed

- **Id:** `SEC-002` · **alias:** `secrets/github-token` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Revoke the token in GitHub settings and read the next one from a secret.

<a id="sec-003"></a>

### SEC-003 · Private key committed

- **Id:** `SEC-003` · **alias:** `secrets/private-key` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Rotate the key pair and keep the private half outside the repository.

<a id="sec-004"></a>

### SEC-004 · Slack token committed

- **Id:** `SEC-004` · **alias:** `secrets/slack-token` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Revoke the token in the Slack app configuration and store the new one as a secret.

<a id="sec-005"></a>

### SEC-005 · Stripe live secret key committed

- **Id:** `SEC-005` · **alias:** `secrets/stripe-live-key` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Roll the key in the Stripe dashboard immediately, then load it from the environment.

<a id="sec-006"></a>

### SEC-006 · Google API key committed

- **Id:** `SEC-006` · **alias:** `secrets/google-api-key` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Rotate the key in the Google Cloud console and restrict the replacement to the APIs and origins you use.

<a id="sec-007"></a>

### SEC-007 · Supabase secret key committed

- **Id:** `SEC-007` · **alias:** `secrets/supabase-secret-key` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Rotate the key in Supabase and use the replacement only in server code.

<a id="sec-008"></a>

### SEC-008 · Supabase service-role JWT committed

- **Id:** `SEC-008` · **alias:** `secrets/supabase-service-role` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Rotate the JWT secret in Supabase and keep the service-role key server-side, read from the environment.

<a id="sec-009"></a>

### SEC-009 · Database URL with an inline password

- **Id:** `SEC-009` · **alias:** `secrets/db-url-with-password` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Move the password into a secret and assemble the connection string at runtime.

<a id="sec-010"></a>

### SEC-010 · JWT assigned to a secret-named variable

- **Id:** `SEC-010` · **alias:** `secrets/jwt-in-secret-variable` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Read the token from the environment instead of committing it.

<a id="sec-011"></a>

### SEC-011 · High-entropy string assigned to a sensitive name

- **Id:** `SEC-011` · **alias:** `secrets/high-entropy` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Fix:** Load the value from the environment; if it is not a credential, rename the variable so the intent is obvious.

---

## Agent safety

<a id="air-001"></a>

### AIR-001 · AI review of the change

- **Id:** `AIR-001` · **alias:** `ai/review` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** medium
- **Passes:** pr, scheduled, manual · **scope:** changed-files · **cost:** slow · **tier:** 1
- **Needs:** llm

**Catches:** Risky logic a regex cannot see: missing authorization, unsanitised input, a swallowed error.

**Fix:** Read the finding, then apply or reject the suggestion on the added line.

<a id="agt-024"></a>

### AGT-024 · Inline ignore without a reason

- **Id:** `AGT-024` · **alias:** `agent/ignore-without-reason` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `repo-doctor-ignore` comment that names no rule, gives no reason, or gives a reason too short to check.

**Fix:** Write which rule is wrong and why, or remove the ignore and fix the finding.

---

## Supabase and database

<a id="sba-001"></a>

### SBA-001 · Row Level Security is not enabled for a new table

- **Id:** `SBA-001` · **alias:** `supabase/rls-missing` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Fix:** Add `alter table … enable row level security;` to the same migration.

<a id="sba-002"></a>

### SBA-002 · Permissive RLS policy allows every row

- **Id:** `SBA-002` · **alias:** `supabase/policy-open` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Fix:** Scope the policy to the owner instead, for example `using (auth.uid() = user_id)`.

<a id="sba-003"></a>

### SBA-003 · Anonymous role can write to a table

- **Id:** `SBA-003` · **alias:** `supabase/anon-grant` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Fix:** Grant only SELECT to anon and send writes through an authenticated role.

<a id="sba-004"></a>

### SBA-004 · Storage bucket created as public

- **Id:** `SBA-004` · **alias:** `supabase/public-bucket` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Fix:** If that is not intended, create the bucket as private and hand out signed URLs.

<a id="sba-005"></a>

### SBA-005 · Service-role key referenced in client code

- **Id:** `SBA-005` · **alias:** `supabase/service-key-client` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Fix:** Move the query into a server route or a server action and read the key from the server environment.

---

## Dependencies and supply chain

<a id="dep-001"></a>

### DEP-001 · Known advisory on an added or changed dependency

- **Id:** `DEP-001` · **alias:** `deps/osv` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** medium · **tier:** 1
- **Needs:** osv

**Catches:** A dependency added or bumped in this change has a known advisory in OSV.

**Fix:** Upgrade to the fixed version shown in the finding, or drop the dependency.

---

## Coverage

| Category | Rules |
| --- | --- |
| Secrets | 11 |
| Agent safety | 2 |
| Supabase and database | 5 |
| Dependencies and supply chain | 1 |
| **total** | **19** |
