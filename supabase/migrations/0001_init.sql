-- 0001_init.sql — repo-doctor metadata store.
--
-- Only finding metadata lives here: rule id, severity, path, line number and title. Line text, diffs
-- and file contents are never written to this database.
--
-- Access model: RLS is enabled on every table and no policy grants access to `anon` or
-- `authenticated`. Only the Worker's service role key can read or write, and the dashboard talks to
-- the Worker — never to Postgres directly.

create extension if not exists pgcrypto;

create table if not exists repositories (
  id bigint primary key,
  owner text not null,
  name text not null,
  full_name text not null,
  installation_id bigint not null,
  is_private boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists repositories_full_name_key on repositories (lower(full_name));
create index if not exists repositories_installation_idx on repositories (installation_id);

create table if not exists reviews (
  id uuid primary key default gen_random_uuid(),
  repository_id bigint not null references repositories (id) on delete cascade,
  installation_id bigint not null,
  owner text not null,
  repo text not null,
  pull_number integer not null check (pull_number > 0),
  head_sha text not null check (length(head_sha) between 7 and 64),
  score integer not null check (score between 0 and 100),
  conclusion text not null check (conclusion in ('success', 'failure', 'neutral')),
  counts jsonb not null default '{}'::jsonb,
  findings jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  -- One review per commit: a redelivered webhook or a rerun updates the same row.
  constraint reviews_commit_key unique (repository_id, pull_number, head_sha)
);

create index if not exists reviews_repository_created_idx on reviews (repository_id, created_at desc);
create index if not exists reviews_pull_idx on reviews (repository_id, pull_number, created_at desc);

comment on column reviews.findings is
  'Metadata only: [{id, rule, severity, path, line, title}]. Never line text, never a diff.';

create table if not exists ignores (
  repository_id bigint not null references repositories (id) on delete cascade,
  finding_id text not null,
  actor text not null,
  created_at timestamptz not null default now(),
  primary key (repository_id, finding_id)
);

alter table repositories enable row level security;
alter table reviews enable row level security;
alter table ignores enable row level security;

-- Defense in depth: even if a policy were added by mistake, the public API roles have no grants.
revoke all on repositories, reviews, ignores from anon, authenticated;
grant all on repositories, reviews, ignores to service_role;
