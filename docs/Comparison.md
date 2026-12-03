# How it differs

Most pull requests on an AI-built project are written by an agent. Nobody is going to sit and read
the diff at 1 a.m., so the review has one useful shape: **an instruction the agent can execute** — a
file, a line, the rule that fired, and, where the fix is mechanical, the exact line to write instead.

That is the whole design. repo-doctor is not a report about the repository; it is a message back to
whoever wrote the pull request, and that is usually not a person.

## What an agent receives

Every finding lands as an inline comment anchored to the added line — up to 30 of them, highest
severity first, so a noisy pull request does not become fifty comments — and reads as an instruction:

````markdown
<!-- pr-doctor -->
**CRITICAL** · `supabase/rls-missing`

`public.orders` is created in this pull request without `alter table ... enable row level security`.
With Supabase's anon key, any client can read and write every row. A migration outside this PR might
already enable RLS for this table — if it does, ignore this finding. Otherwise add:

```sql
alter table public.orders enable row level security;
```

<sub>Finding `3730949a325cc6e2` · `/repodoctor ignore 3730949a325cc6e2` to suppress it</sub>
````

Four things are always present, and they are present in the same order every time:

| Part | Why an agent cares |
| --- | --- |
| `file:line` (the comment anchor) | The edit target. No searching, no guessing which `<form>` or which `create table` |
| `rule` | A fixed vocabulary of seventeen ids for the deterministic rules, plus `ai/<name>` for the model pass. `supabase/rls-missing` means one thing, in every repository |
| **severity** | Ordered `critical`, `high`, `medium`, `low`; comments are posted highest first, so an agent that fixes the first five fixes the five that matter |
| `id` | 16 hex characters, `sha256(rule \| file \| normalized line text)`. Stable across rebases and formatter passes, so triage survives a push |

And where the fix is a single line, a `suggestion` block, which GitHub renders with an **Apply
suggestion** button — and which an agent can copy verbatim into the edit:

| Finding | The replacement it carries |
| --- | --- |
| A key assigned to a constant | `const awsKey = process.env.AWS_KEY;` |
| A vulnerable dependency | The same line with the version bumped to the first fixed one |
| A model-reported issue | The model's line, published **only** after it is verified against the real diff |

The Supabase rules prefer a snippet over a suggestion, because the fix is a new statement rather than
a replacement — `alter table public.orders enable row level security;` is not a rewrite of the line
that created the table. Those are fenced `sql`, ready to paste.

## Reading it from a loop

An agent that wants to act on the result, rather than read it, has four stable surfaces:

| Surface | Shape | Use it for |
| --- | --- | --- |
| Check run conclusion | `failure` when a finding is at or above `failOn`, `neutral` below it, `success` when clean | The gate. One boolean for "may I merge" |
| Action outputs | `score` (0–100), `conclusion`, `findings` (count) | Branching inside the workflow: retry the agent only if `failures` is non-zero |
| Check run annotations | One per finding, `title` = `Severity: title`, `message` = explanation + `Rule: … · Finding: …` | Machine-readable enough to grep; no Markdown to strip |
| Review comments | Same finding, but with the code block and the suggestion | The edit itself |
| SARIF file | `repo-doctor.sarif` (Action input `sarif-file`), one document per run | The whole result set as JSON — for code scanning, or for anything that already parses SARIF |

Two commands are addressable by comment, so an agent with write access can call them without a
checkout: `/repodoctor explain <id>` re-derives the finding from the current head and answers with the
explanation and the replacement, and `/repodoctor ignore <id>` stops reporting it for this pull
request. Neither needs a rerun; the next review picks the change up.

The order of operations is worth knowing when several findings share a line: deterministic rules run
first and are the only thing that can fail the check. The model pass is optional, sees redacted text
only, and every line it reports is verified against the diff before publication — so an agent never
receives an invented line number or a fabricated code block to apply.

## How it differs from the tools already in that loop

The overlap is narrower than the names suggest: those tools answer questions about the
**repository**, this one answers a question about the **pull request** — should these lines merge?

| Tool | What it does | Where repo-doctor differs |
| --- | --- | --- |
| **Agent reviewers** (CodeRabbit, Greptile, Copilot code review) | A model reads the whole diff and writes prose review comments | Rules decide first and alone can fail the check; the model is optional, sees redacted text only, and its lines are verified against the diff. Where the fix is mechanical the comment carries a `suggestion` block, not a paragraph asking for one |
| **Lint, typecheck, tests** (what the agent runs before pushing) | Style, types, unused variables — the build catches them | Runs after the build is green, and asks the question the build cannot: is this line safe to merge. It can block the pull request, and it can say why in one sentence |
| **Dependabot** | Watches the dependency graph of the default branch, opens upgrade pull requests, raises alerts | [`deps/osv`](Rules.md#depsosv--severity-of-the-advisory) checks only the versions this pull request adds or bumps — up to 50 packages — against OSV, and fails the check. It opens no fix pull request, keeps no graph, and remembers nothing between runs |
| **CodeQL / code scanning** | Semantic dataflow and taint tracking over a whole language, alerts collected in the Security tab | Seventeen line-level rules and no dataflow: much shallower, but it speaks at merge time, in the diff, where the edit happens — and its findings can go to the same Security tab as SARIF |
| **Secret scanning and push protection** | Server-side matching over the full history, provider notification, can refuse a push before it lands | Reads the added lines of one diff, and catches shapes that format matching misses: a JWT whose claim is `service_role`, a Supabase secret key inside client code, a `postgres://` URL where only the password matters, a high-entropy string assigned to a variable named `secret` |
| **Snyk, Semgrep, SonarQube** | Platforms: rule packs, SBOM, licence policy, container and IaC scanning, IDE plugins, dashboards, seats | One workflow file or one webhook, no server, no account, no stored code. The rule set is small enough to read in one sitting |

## The overlap is real

If you already run Dependabot, secret scanning and CodeQL, and your application has no Supabase in
it, repo-doctor adds little. Nothing here replaces those tools and nothing here argues for removing
them:

- **Upgrades stay Dependabot's job.** repo-doctor has no way to fix a dependency, only to say that the
  version being added is already known-vulnerable.
- **Push protection is earlier than any check run.** A secret is blocked before it reaches the
  server; repo-doctor reads it afterwards, in the diff.
- **CodeQL is deeper than seventeen patterns.** It follows data through functions and files, which
  this deliberately does not.
- **A lint rule is cheaper than a check run** for anything the compiler already knows.

What repo-doctor adds is the verdict: a required check that is `failure` or `success` on the lines in
front of you, a comment on the line that has to change, a fix where the fix is mechanical, and a
score. It is a merge gate, not an audit trail.

## The stack it was built for

AI-generated full-stack applications: Next.js on Vercel or Cloudflare with Supabase behind it. The
recurring mistake there is boring and specific — a migration that creates `public.orders` with RLS
off, a service-role key pasted into a client component, a `NEXT_PUBLIC_` variable that should never
have been public, a policy that `using (true)` satisfies.

A general scanner does not model a Supabase migration as a thing. `create table public.orders` is
ordinary SQL, and under a `create table` rule it is fine; what makes it a critical finding is that
the same file never says `enable row level security`, which a taint engine has no reason to relate
to the table. repo-doctor has five rules for that one file type, described in
[Rules](Rules.md#supabase-and-sql).

## Where it is honestly weaker

- **No dataflow.** A table created in one file and granted `to anon` in another is invisible. So is a
  tainted value that crosses three functions before it reaches a query.
- **Seventeen rules.** A rounding error next to a Semgrep or CodeQL rule pack. Anything outside the
  list is missed unless the optional model pass happens to catch it, and the model is not a scanner
  either.
- **Diff-scoped by design.** A secret that is already in the repository is never reported again, and
  a pull request that touches no lines cannot be the moment a problem surfaces. There is no scan of
  the default branch, no nightly run, no history rewrite.
- **After the push, not before it.** The check runs on the pull request, so a committed secret has
  already left the developer's machine. Rotate first; the review is the second line.
- **A suggestion replaces one line.** A fix that needs a new import, a new file or three coordinated
  edits arrives as a snippet and a sentence, not as a patch.
- **No upgrade automation, SBOM, licence policy, container scanning or IaC scanning.** On a large
  polyglot codebase, run it alongside the tools that have those, not instead of them.

## Running them together

A setup that uses each tool for the question it is good at:

| Layer | Tool | Why there |
| --- | --- | --- |
| Before the push | Secret scanning push protection, pre-commit hooks | Stop the secret from being created |
| The build | Lint, typecheck, tests | Everything a compiler can decide |
| The pull request | repo-doctor, `failOn: critical`, `ai-review: "true"` | Refuse the lines that are wrong on their own, and hand back the fix |
| The language | CodeQL or Semgrep | The patterns that need dataflow |
| The default branch | Dependabot, secret scanning alerts | The things that are wrong in the repository, continuously |

Only the third row is this project. The others are worth keeping, and
[Limits and FAQ](Limits-and-FAQ.md) lists exactly what that row cannot see.
