-- 0003_review_passes.sql — one table, several passes.
--
-- A pull request pass and a commit pass produce the same kind of result: a score, a conclusion, and
-- metadata about findings. They differ in what identifies the run. A PR pass is identified by the
-- pull request; a commit pass by the ref and the commit it scored. Storing both in one table keeps
-- the dashboard a single query and makes "did the score improve?" comparable across passes.
--
-- `pull_number` becomes 0 for a pass that has no pull request, which keeps the column `not null` and
-- keeps the unique key a plain list of columns (`on_conflict` can only name columns, not an
-- expression). The key becomes (repository_id, pass, commit_sha, pull_number):
--
--   * a commit pass always writes pull_number = 0, so it is deduped on (repository, pass, sha) —
--     exactly the idempotency rule for push deliveries,
--   * two pull requests that happen to share a head sha stay two rows, because they are two reviews.

alter table reviews
  add column if not exists pass text not null default 'pr'
    check (pass in ('pr', 'commit', 'scheduled', 'manual', 'local')),
  add column if not exists ref text not null default '',
  add column if not exists commit_sha text not null default '',
  add column if not exists agent_authored boolean not null default false;

-- Backfill the rows written before this migration, so the new key has no empty shas in it.
update reviews set commit_sha = head_sha where commit_sha = '';
update reviews set ref = 'refs/pull/' || pull_number || '/head' where ref = '';

alter table reviews drop constraint if exists reviews_pull_number_check;
alter table reviews
  add constraint reviews_pull_number_non_negative check (pull_number >= 0);

alter table reviews drop constraint if exists reviews_commit_key;
create unique index if not exists reviews_pass_commit_key
  on reviews (repository_id, pass, commit_sha, pull_number);
create index if not exists reviews_pass_created_idx on reviews (repository_id, pass, created_at desc);

comment on column reviews.pass is
  'Which pass produced this row: pr, commit, scheduled, manual or local.';
comment on column reviews.pull_number is
  'The pull request, or 0 when the pass scored a commit (every commit pass).';
comment on column reviews.ref is
  'The ref the pass scored, e.g. refs/heads/main or refs/pull/12/head.';
comment on column reviews.agent_authored is
  'True when the change was detected as agent-authored (branch prefix, bot account, or trailer).';
