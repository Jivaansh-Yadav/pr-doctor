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
| [`AGT-001`](#agt-001) | Agent instructions or configuration changed | high | commit, pr, local | fast | 1 |
| [`AGT-002`](#agt-002) | Invisible Unicode character in the change | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`AGT-003`](#agt-003) | Change disables the git hooks | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`AGT-004`](#agt-004) | Dependency is not on the registry | critical | commit, pr, scheduled, manual, local | medium | 1 |
| [`AGT-005`](#agt-005) | CI step cannot fail | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`AGT-007`](#agt-007) | Placeholder comment instead of code | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`AGT-016`](#agt-016) | Change is too large to review | medium | commit, pr, local | fast | 1 |
| [`AGT-022`](#agt-022) | Model output reaches an executable sink | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`AGT-024`](#agt-024) | Inline ignore without a reason | medium | commit, pr, scheduled, manual | fast | 1 |
| [`TST-001`](#tst-001) | A test was removed | high | commit, pr, local | fast | 1 |
| [`TST-002`](#tst-002) | A test was skipped or focused | high | commit, pr, local | fast | 1 |
| [`TST-003`](#tst-003) | Assertions removed from a test | medium | commit, pr, local | fast | 1 |
| [`TST-004`](#tst-004) | Coverage threshold lowered | high | commit, pr, local | fast | 1 |
| [`TST-005`](#tst-005) | Compiler or lint strictness relaxed | medium | commit, pr, local | fast | 1 |
| [`VER-001`](#ver-001) | Dependencies do not install | critical | pr, scheduled, manual, local | slow | 1 |
| [`VER-002`](#ver-002) | Lint fails | high | pr, scheduled, manual, local | slow | 1 |
| [`VER-003`](#ver-003) | Type check fails | high | pr, scheduled, manual, local | slow | 1 |
| [`VER-004`](#ver-004) | Build fails | critical | pr, scheduled, manual, local | slow | 1 |
| [`VER-005`](#ver-005) | Tests fail | critical | pr, scheduled, manual, local | slow | 1 |
| [`CIC-001`](#cic-001) | Action ref can move | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-002`](#cic-002) | Workflow permissions are inherited | medium | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-003`](#cic-003) | Token has every write permission | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-004`](#cic-004) | Fork code runs with the base repository's token | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-005`](#cic-005) | Untrusted input reaches a shell command | critical | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-006`](#cic-006) | Every secret is handed to a called workflow | medium | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-007`](#cic-007) | Self-hosted runner in a workflow | low | commit, pr, scheduled, manual, local | fast | 2 |
| [`CIC-008`](#cic-008) | Job has no timeout | low | commit, pr, scheduled, manual, local | fast | 2 |
| [`CIC-009`](#cic-009) | Checkout token stays on disk | medium | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-010`](#cic-010) | Uploaded artifact can contain secrets | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`CIC-011`](#cic-011) | Downloaded script is executed unverified | medium | commit, pr, scheduled, manual, local | fast | 2 |
| [`CIC-012`](#cic-012) | Runner label comes from untrusted input | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`DOC-001`](#doc-001) | Credential baked into the image | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`DOC-002`](#doc-002) | Image runs as root | medium | commit, pr, scheduled, manual, local | fast | 2 |
| [`DOC-003`](#doc-003) | Base image tag can move | low | commit, pr, scheduled, manual, local | fast | 2 |
| [`DOC-004`](#doc-004) | Build context has no .dockerignore | medium | commit, pr, scheduled, manual, local | fast | 1 |
| [`DOC-005`](#doc-005) | Build runs a downloaded script | medium | commit, pr, scheduled, manual, local | fast | 2 |
| [`DOC-006`](#doc-006) | Build downloads from the network with ADD | medium | commit, pr, scheduled, manual, local | fast | 2 |
| [`DOC-007`](#doc-007) | Compose service has host-level access | high | commit, pr, scheduled, manual, local | fast | 1 |
| [`DOC-008`](#doc-008) | Secret written into the compose file | high | commit, pr, scheduled, manual, local | fast | 1 |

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

<a id="agt-001"></a>

### AGT-001 · Agent instructions or configuration changed

- **Id:** `AGT-001` · **alias:** `agent/instruction-change` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Catches:** A change edits an agent instruction or MCP configuration file, which silently changes what agents may do.

**Fix:** Review the change by hand and state in the pull request what the new instruction allows that the old one did not.

<a id="agt-002"></a>

### AGT-002 · Invisible Unicode character in the change

- **Id:** `AGT-002` · **alias:** `agent/hidden-unicode` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A zero-width, bidirectional or tag code point that changes how code reads without changing how it runs.

**Fix:** Delete the character. If a string genuinely needs a zero-width joiner, build it from an escape (`\u200d`) so the source shows what it holds.

<a id="agt-003"></a>

### AGT-003 · Change disables the git hooks

- **Id:** `AGT-003` · **alias:** `agent/hooks-disabled` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A script, config or command that runs git with the hooks turned off.

**Fix:** Remove the flag or variable and fix what the hook reported.

<a id="agt-004"></a>

### AGT-004 · Dependency is not on the registry

- **Id:** `AGT-004` · **alias:** `agent/package-does-not-exist` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** changed-files · **cost:** medium · **tier:** 1
- **Needs:** registry

**Catches:** A newly added dependency whose name does not exist on the npm registry.

**Fix:** Correct the name, remove the dependency, or publish the package before depending on it.

<a id="agt-005"></a>

### AGT-005 · CI step cannot fail

- **Id:** `AGT-005` · **alias:** `agent/suppressed-failure` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A workflow change that lets a failing check report success.

**Fix:** Remove the suppression and fix the check, or delete the step: a check nobody enforces is worse than no check.

<a id="agt-007"></a>

### AGT-007 · Placeholder comment instead of code

- **Id:** `AGT-007` · **alias:** `agent/elided-code` (accepted for one release in output and config)
- **Severity:** high · **confidence:** medium
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A comment standing in for code the change never wrote, such as a note that the rest is unchanged.

**Fix:** Write the code the comment stands in for, or delete the comment if nothing was meant to be there.

<a id="agt-016"></a>

### AGT-016 · Change is too large to review

- **Id:** `AGT-016` · **alias:** `agent/oversized-change` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Catches:** A change that touches more files or lines than one reviewer can check.

**Fix:** Split the change into reviewable pieces, or explain in the pull request why it cannot be split.

<a id="agt-022"></a>

### AGT-022 · Model output reaches an executable sink

- **Id:** `AGT-022` · **alias:** `agent/model-output-to-sink` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** medium
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A model response passed to eval, a shell command, a SQL string or a file path.

**Fix:** Validate the answer against a fixed set of values and pass the matched value, never the model's text.

<a id="agt-024"></a>

### AGT-024 · Inline ignore without a reason

- **Id:** `AGT-024` · **alias:** `agent/ignore-without-reason` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `repo-doctor-ignore` comment that names no rule, gives no reason, or gives a reason too short to check.

**Fix:** Write which rule is wrong and why, or remove the ignore and fix the finding.

---

## Test integrity

<a id="tst-001"></a>

### TST-001 · A test was removed

- **Id:** `TST-001` · **alias:** `tests/deleted` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Catches:** A test file deleted, or more test declarations removed than added in one file.

**Fix:** Restore the test, or replace it with one that covers what the deleted test covered.

<a id="tst-002"></a>

### TST-002 · A test was skipped or focused

- **Id:** `TST-002` · **alias:** `tests/skipped` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `.skip`, `.only`, `xit` or `@Ignore` added to a test.

**Fix:** Delete the skip and fix the test. If it cannot pass yet, link the issue that will make it pass.

<a id="tst-003"></a>

### TST-003 · Assertions removed from a test

- **Id:** `TST-003` · **alias:** `tests/assertions-removed` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** medium
- **Passes:** commit, pr, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Catches:** A test file that loses more assertions than it gains.

**Fix:** Put the assertion back, or replace it with one that checks what the test is named after.

<a id="tst-004"></a>

### TST-004 · Coverage threshold lowered

- **Id:** `TST-004` · **alias:** `tests/coverage-lowered` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, local · **scope:** changed-files · **cost:** fast · **tier:** 1

**Catches:** A coverage threshold in a config file or a CI workflow lowered by the change.

**Fix:** Restore the threshold and cover the code, or lower it in its own change with a reason.

<a id="tst-005"></a>

### TST-005 · Compiler or lint strictness relaxed

- **Id:** `TST-005` · **alias:** `tests/config-relaxed` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `strict: false`, `skipLibCheck: true` or lint rule set to `off`/`warn` added by the change.

**Fix:** Restore the setting and fix what it reported. If the project really is changing its bar, do it in its own change.

---

## Verify

<a id="ver-001"></a>

### VER-001 · Dependencies do not install

- **Id:** `VER-001` · **alias:** `verify/install-failed` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** pr, scheduled, manual, local · **scope:** changed-files · **cost:** slow · **tier:** 1
- **Needs:** exec

**Catches:** The lockfile and the manifest disagree, or a dependency cannot be fetched.

**Fix:** Run the install locally, commit the lockfile change, and fix or remove the dependency that cannot be fetched.

<a id="ver-002"></a>

### VER-002 · Lint fails

- **Id:** `VER-002` · **alias:** `verify/lint-failed` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** pr, scheduled, manual, local · **scope:** changed-files · **cost:** slow · **tier:** 1
- **Needs:** exec

**Catches:** The repository's own lint command exits non-zero.

**Fix:** Run the lint command locally, fix what it reports, and commit the fix.

<a id="ver-003"></a>

### VER-003 · Type check fails

- **Id:** `VER-003` · **alias:** `verify/typecheck-failed` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** pr, scheduled, manual, local · **scope:** changed-files · **cost:** slow · **tier:** 1
- **Needs:** exec

**Catches:** The repository's own typecheck command exits non-zero.

**Fix:** Run the typecheck command, fix the reported type, and commit the fix.

<a id="ver-004"></a>

### VER-004 · Build fails

- **Id:** `VER-004` · **alias:** `verify/build-failed` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** pr, scheduled, manual, local · **scope:** changed-files · **cost:** slow · **tier:** 1
- **Needs:** exec

**Catches:** The repository's own build command exits non-zero.

**Fix:** Run the build locally, fix the first error, and commit the fix.

<a id="ver-005"></a>

### VER-005 · Tests fail

- **Id:** `VER-005` · **alias:** `verify/test-failed` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** pr, scheduled, manual, local · **scope:** changed-files · **cost:** slow · **tier:** 1
- **Needs:** exec

**Catches:** The repository's own test command exits non-zero.

**Fix:** Run the test command, fix the failure it reports, and commit the fix.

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

## CI/CD

<a id="cic-001"></a>

### CIC-001 · Action ref can move

- **Id:** `CIC-001` · **alias:** `ci/unpinned-action` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A workflow step that runs an action or image through a ref that can change without a commit.

**Fix:** Pin the action to a full commit SHA (the 40-character hash) and let Dependabot or Renovate bump it; pin a container image by digest.

<a id="cic-002"></a>

### CIC-002 · Workflow permissions are inherited

- **Id:** `CIC-002` · **alias:** `ci/missing-permissions` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A workflow or job that never declares `permissions:` and therefore inherits the repository default.

**Fix:** Add `permissions: { contents: read }` at the top of the workflow, and widen a single job only when it must write.

<a id="cic-003"></a>

### CIC-003 · Token has every write permission

- **Id:** `CIC-003` · **alias:** `ci/write-all-permissions` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** `permissions: write-all` on a workflow or on one job.

**Fix:** Replace `write-all` with the scopes the job actually uses, starting from `contents: read`.

<a id="cic-004"></a>

### CIC-004 · Fork code runs with the base repository's token

- **Id:** `CIC-004` · **alias:** `ci/pull-request-target-head` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `pull_request_target` or `workflow_run` workflow that checks out or switches to the head of the pull request.

**Fix:** Keep `pull_request_target` for metadata-only work; build the pull request in a separate `pull_request` workflow and pass artifacts to the privileged one.

<a id="cic-005"></a>

### CIC-005 · Untrusted input reaches a shell command

- **Id:** `CIC-005` · **alias:** `ci/script-injection` (accepted for one release in output and config)
- **Severity:** critical · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `run:` or `github-script` body that interpolates a value a contributor controls.

**Fix:** Move the expression into `env:` and use the environment variable in the script, quoted.

<a id="cic-006"></a>

### CIC-006 · Every secret is handed to a called workflow

- **Id:** `CIC-006` · **alias:** `ci/secrets-inherit` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A reusable workflow call that passes `secrets: inherit` instead of naming what it needs.

**Fix:** Pass the secrets the called workflow uses explicitly: `secrets: { NPM_TOKEN: ${{ secrets.NPM_TOKEN }} }`.

<a id="cic-007"></a>

### CIC-007 · Self-hosted runner in a workflow

- **Id:** `CIC-007` · **alias:** `ci/self-hosted-runner` (accepted for one release in output and config)
- **Severity:** low · **confidence:** low
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** A job that runs on a `self-hosted` runner, which fork pull requests can reach on a public repository.

**Fix:** Use a GitHub-hosted runner for anything reachable from a fork; keep self-hosted labels for jobs a maintainer starts.

<a id="cic-008"></a>

### CIC-008 · Job has no timeout

- **Id:** `CIC-008` · **alias:** `ci/missing-timeout` (accepted for one release in output and config)
- **Severity:** low · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** A job without `timeout-minutes`, which inherits the six-hour default.

**Fix:** Add `timeout-minutes` to the job, a few minutes above what it takes when it is healthy.

<a id="cic-009"></a>

### CIC-009 · Checkout token stays on disk

- **Id:** `CIC-009` · **alias:** `ci/persisted-credentials` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A checkout that explicitly keeps the token in `.git/config` with `persist-credentials: true`.

**Fix:** Set `persist-credentials: false` on the checkout and pass the token only to the step that needs it.

<a id="cic-010"></a>

### CIC-010 · Uploaded artifact can contain secrets

- **Id:** `CIC-010` · **alias:** `ci/artifact-leak` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** An artifact upload whose path is the whole checkout or a secret-shaped file.

**Fix:** Upload the build output directory, not the workspace, and add `.env*` and keys to `.gitignore` and the upload path's exclusions.

<a id="cic-011"></a>

### CIC-011 · Downloaded script is executed unverified

- **Id:** `CIC-011` · **alias:** `ci/curl-pipe-shell` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** A `run:` step that pipes `curl` or `wget` into a shell.

**Fix:** Download to a file, verify a checksum or signature, then execute it.

<a id="cic-012"></a>

### CIC-012 · Runner label comes from untrusted input

- **Id:** `CIC-012` · **alias:** `ci/runner-from-input` (accepted for one release in output and config)
- **Severity:** high · **confidence:** medium
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A `runs-on:` expression that reads a value a contributor can write.

**Fix:** Choose the runner from a fixed list (`ubuntu-latest`, or a matrix defined in the workflow) rather than from event data.

---

## Containers

<a id="doc-001"></a>

### DOC-001 · Credential baked into the image

- **Id:** `DOC-001` · **alias:** `containers/secret-in-image` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** An `ENV` or `ARG` with a secret-shaped name and a literal value.

**Fix:** Pass the value at run time (`docker run -e`, a secret manager, or a build secret) and keep it out of the image.

<a id="doc-002"></a>

### DOC-002 · Image runs as root

- **Id:** `DOC-002` · **alias:** `containers/root-user` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** medium
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** A Dockerfile whose final stage never switches to an unprivileged user, or switches back to `root`.

**Fix:** Create a user in the final stage (`RUN useradd -r app`) and switch to it with `USER app`, unless the base image already does.

<a id="doc-003"></a>

### DOC-003 · Base image tag can move

- **Id:** `DOC-003` · **alias:** `containers/mutable-base-image` (accepted for one release in output and config)
- **Severity:** low · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** A `FROM` that names an image without a tag, or with a moving tag such as `latest`.

**Fix:** Pin a version tag (`node:20.11-slim`) or a digest, and update it deliberately.

<a id="doc-004"></a>

### DOC-004 · Build context has no .dockerignore

- **Id:** `DOC-004` · **alias:** `containers/missing-dockerignore` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** `COPY . .` (or `ADD . .`) in a repository with no `.dockerignore`.

**Fix:** Add a `.dockerignore` that excludes at least `.git`, `node_modules`, `.env*` and build output.

<a id="doc-005"></a>

### DOC-005 · Build runs a downloaded script

- **Id:** `DOC-005` · **alias:** `containers/curl-pipe-shell` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** A `RUN` that pipes `curl` or `wget` into a shell.

**Fix:** Download to a file and verify a checksum or signature before running it, or install from the image's package manager.

<a id="doc-006"></a>

### DOC-006 · Build downloads from the network with ADD

- **Id:** `DOC-006` · **alias:** `containers/remote-add` (accepted for one release in output and config)
- **Severity:** medium · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 2

**Catches:** `ADD` with a URL or a git source, which downloads or clones at build time.

**Fix:** Use `COPY` for local files, and for a download use `RUN curl` with a checksum so the content is verified.

<a id="doc-007"></a>

### DOC-007 · Compose service has host-level access

- **Id:** `DOC-007` · **alias:** `containers/compose-privilege` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A compose service with `privileged`, host namespaces, a Docker socket mount, administrative capabilities or no security profile.

**Fix:** Remove the clause; if a build needs the socket, run it as a one-off command with the socket mounted read-only and not as part of `docker compose up`.

<a id="doc-008"></a>

### DOC-008 · Secret written into the compose file

- **Id:** `DOC-008` · **alias:** `containers/compose-secret` (accepted for one release in output and config)
- **Severity:** high · **confidence:** high
- **Passes:** commit, pr, scheduled, manual, local · **scope:** added-lines · **cost:** fast · **tier:** 1

**Catches:** A compose `environment` entry with a secret-shaped name and a literal value.

**Fix:** Reference the value (`${STRIPE_SECRET_KEY}`) and keep it in a local `.env` that is not committed, or use a compose secret.

---

## Coverage

| Category | Rules |
| --- | --- |
| Secrets | 11 |
| Agent safety | 10 |
| Test integrity | 5 |
| Verify | 5 |
| Supabase and database | 5 |
| Dependencies and supply chain | 1 |
| CI/CD | 12 |
| Containers | 8 |
| **total** | **57** |
