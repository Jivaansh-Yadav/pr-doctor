# How it differs

PR Doctor overlaps with tools you may already run, and the overlap is narrower than the names
suggest: Dependabot, code scanning and secret scanning answer questions about the **repository**,
while PR Doctor answers one about the **pull request** — should these lines be merged?

| Tool | What it does | Where PR Doctor differs |
| --- | --- | --- |
| **Dependabot** | Watches the dependency graph of the default branch, opens upgrade pull requests, raises security alerts | [`deps/osv`](Rules.md#depsosv--severity-of-the-advisory) checks only the versions this pull request adds or bumps — up to 50 packages — against OSV, and fails the check. It opens no fix pull request, keeps no graph, and remembers nothing between runs |
| **CodeQL / code scanning** | Semantic dataflow and taint tracking over a whole language, alerts collected in the Security tab | Seventeen line-level rules with no dataflow: much shallower, but it speaks at merge time, and where the fix is mechanical it offers a one-click suggestion (a secret moved into `process.env`, a dependency version bumped) instead of a paragraph |
| **Secret scanning and push protection** | Server-side matching over the full history, provider notification, can refuse a push before it lands | Reads the added lines of one diff, and catches shapes that format matching misses: a JWT whose claim is `service_role`, a Supabase secret key inside client code, a `postgres://` URL where only the password matters, a high-entropy string assigned to a variable named `secret` |
| **Snyk, Semgrep, SonarQube** | Platforms: rule packs, SBOM, licence policy, container and IaC scanning, IDE plugins, dashboards, seats | One workflow file or one webhook, no server, no account, no stored code. The rule set is small enough to read in one sitting |
| **AI review bots** | A model reads the diff and comments on style, bugs and risk | Rules run first and they alone can fail the check; the model is optional (one input turns it off), sees redacted text only, and every line it reports is verified against the diff before publication |

## The overlap is real

If you already run Dependabot, secret scanning and CodeQL, and your application has no Supabase in
it, PR Doctor adds little. Nothing here replaces those tools and nothing here argues for removing
them:

- **Upgrades stay Dependabot's job.** PR Doctor has no way to fix a dependency, only to say that the
  version being added is already known-vulnerable.
- **Push protection is earlier than any check run.** A secret is blocked before it reaches the
  server; PR Doctor reads it afterwards, in the diff.
- **CodeQL is deeper than seventeen patterns.** It follows data through functions and files, which
  this deliberately does not.

What PR Doctor adds is the verdict: a required check that is `failure` or `success` on the lines in
front of you, a review with inline comments, a score, and a working suggestion where the fix is
mechanical. It is a merge gate, not an audit trail.

## The stack it was built for

AI-generated full-stack applications: Next.js on Vercel or Cloudflare with Supabase behind it. The
recurring mistake there is boring and specific — a migration that creates `public.orders` with RLS
off, a service-role key pasted into a client component, a `NEXT_PUBLIC_` variable that should never
have been public, a policy that `using (true)` satisfies.

A general scanner does not model a Supabase migration as a thing. `create table public.orders` is
ordinary SQL, and under a `create table` rule it is fine; what makes it a critical finding is that
the same file never says `enable row level security`, which a taint engine has no reason to relate
to the table. PR Doctor has five rules for that one file type, described in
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
- **No upgrade automation, SBOM, licence policy, container scanning or IaC scanning.** On a large
  polyglot codebase, run it alongside the tools that have those, not instead of them.

## Running them together

A setup that uses each tool for the question it is good at:

| Layer | Tool | Why there |
| --- | --- | --- |
| Before the push | Secret scanning push protection, pre-commit hooks | Stop the secret from being created |
| The pull request | PR Doctor, `failOn: critical`, `ai-review: "true"` | Refuse the lines that are wrong on their own, and suggest the fix |
| The language | CodeQL or Semgrep | The patterns that need dataflow |
| The default branch | Dependabot, secret scanning alerts | The things that are wrong in the repository, continuously |

Only the second row is this project. The other three are worth keeping, and
[Limits and FAQ](Limits-and-FAQ.md) lists exactly what the second row cannot see.
