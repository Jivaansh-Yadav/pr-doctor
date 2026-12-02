-- 0002_public_repos.sql — opt-in public dashboards.
--
-- A repository is private by default. Flipping `is_public` lets the Worker serve its score history
-- on the public API; nothing else changes, and the flag is never set from user input.

alter table repositories add column if not exists is_public boolean not null default false;

comment on column repositories.is_public is
  'Opt-in flag: the Worker may serve this repository on the public dashboard.';

create index if not exists repositories_public_idx on repositories (full_name) where is_public;
