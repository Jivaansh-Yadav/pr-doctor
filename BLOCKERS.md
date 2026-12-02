# Blockers

Anything outside our control that prevents a milestone from being finished as specified. Each entry
names the stub/fake that keeps the rest of the system moving.

Nothing is currently blocked: every milestone was built and verified with the real tooling.

Places where an external dependency is replaced so the rest of the system can run offline:

| Area | Stand-in | What replaces it |
|---|---|---|
| Dependency advisories | `bench/` builds a fake OSV client from the case JSON | `createOsvClient` against `api.osv.dev`, used by the worker and the action |
| AI review | A canned model response in the AI benchmark cases | `createLlmClient` with `LLM_API_KEY` set |
| GitHub API | `fakeGh` from `packages/github/test/fake.ts` | Octokit with a GitHub App installation token |
| Dashboard data | `apps/dashboard/src/mock.ts` when no `SUPABASE_URL` is configured | The worker's `/api/public/*` endpoints |
