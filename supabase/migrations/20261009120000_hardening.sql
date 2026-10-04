-- =============================================================================
-- Milestone 9 — Database hardening
--
--   1. service_role privileges are granted explicitly, so the server keeps
--      working on a project whose "Default privileges for new entities"
--      toggle is off (until now they came only from Supabase's defaults).
--   2. API roles lose what they never needed: the credit ledger's identity
--      sequence (setval could exhaust it and stop every credit operation)
--      and EXECUTE on the set_updated_at() trigger function.
--   3. User-writable text has a raw length bound (the btrim()-based checks
--      accepted unlimited trailing whitespace), and each user can keep at
--      most 500 projects and 1,000 stories.
--   4. Indexes for the self/cross-referencing ON DELETE SET NULL foreign keys
--      and for the stories list's (created_at, id) cursor.
--   5. stories.episode_length_seconds only accepts the offered lengths.
--   6. A settled drama analysis can't change (like story/episode versions).
--   7. Failed attempts no longer count toward an episode's 100-version cap.
--
-- Additive and safe on a database that already holds data: nothing is
-- dropped, renamed or rewritten. New CHECK constraints are added NOT VALID
-- (enforced for every new or changed row at once) and then validated; a
-- constraint that existing rows violate is left NOT VALID with a warning
-- instead of failing the migration (see scripts/db/hardening-test.sql).
-- Re-running this file is harmless.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. service_role: explicit privileges
--
-- The server (lib/{credits,billing,analyzer,stories,episodes,analytics,ops}/*,
-- through lib/supabase/admin.ts) and its tooling (integration-test fixtures,
-- ops cleanups) read and write these tables with the service role; the
-- version triggers it fires run with its privileges (they lock and update
-- stories/episodes), and the security_invoker ops views need SELECT on the
-- tables below them. No integrity rule depends on withholding DML from it:
-- the credit tables reject direct writes from every role and settled
-- versions/analyses can't change (triggers).
--
-- Deliberately not granted: TRUNCATE, REFERENCES and TRIGGER on tables, and
-- anything on sequences (identity values are assigned without a sequence
-- privilege, and the only identity column is written inside SECURITY
-- DEFINER credit functions). Functions, and rate_limit_counters
-- (20261009110000), are granted by the migration that creates them; later
-- migrations must grant their own objects too. scripts/db/privileges-test.sql
-- enforces this, and scripts/db/auth-stub.sql gives service_role no default
-- privileges so the suites fail on a missing grant.
-- -----------------------------------------------------------------------------

grant usage on schema public to service_role;

grant select, insert, update, delete on table
  public.profiles,
  public.projects,
  public.credit_balances,
  public.credit_transactions,
  public.stripe_customers,
  public.subscriptions,
  public.stripe_webhook_events,
  public.billing_rate_limits,
  public.drama_analyses,
  public.stories,
  public.story_versions,
  public.episodes,
  public.episode_versions,
  public.analytics_events,
  public.analytics_daily_counts
to service_role;

grant select on table public.analytics_funnel to service_role;


-- -----------------------------------------------------------------------------
-- 2. API roles: no sequence privileges, no trigger-function EXECUTE
--
-- Supabase's default privileges give anon and authenticated USAGE, SELECT and
-- UPDATE on every new sequence; with them, `setval()` on the ledger's
-- identity sequence would make every later credit insert fail. Inserts don't
-- need them.
-- -----------------------------------------------------------------------------

revoke all on sequence public.credit_transactions_seq_seq from public, anon, authenticated;

revoke all on function public.set_updated_at() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- 3a. Raw length bounds for user-writable text
--
-- The original checks measure btrim(value), but the whole value is stored.
-- These bound the stored value itself at the same limits; the app trims
-- before validating, so its writes are unaffected. (profiles.display_name and
-- avatar_url, projects.description and genre, and stories.genre, tone,
-- target_audience and platform were already bounded on the raw value.)
-- -----------------------------------------------------------------------------

do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('public.projects'::regclass,       'projects_name_raw_length',       'char_length(name) <= 100'),
      ('public.stories'::regclass,        'stories_title_raw_length',       'char_length(title) <= 120'),
      ('public.stories'::regclass,        'stories_premise_raw_length',     'char_length(premise) <= 4000'),
      ('public.drama_analyses'::regclass, 'drama_analyses_title_raw_length', 'char_length(title) <= 120'),
      -- 5. Only the lengths the app offers (EPISODE_LENGTHS in
      -- lib/config/stories.ts). The original 30-600 range check stays.
      ('public.stories'::regclass,        'stories_episode_length_offered',
       'episode_length_seconds in (60, 90, 120, 180)')
    ) as t (tbl, name, expr)
  loop
    if not exists (select 1 from pg_constraint where conrelid = c.tbl and conname = c.name) then
      execute format('alter table %s add constraint %I check (%s) not valid', c.tbl, c.name, c.expr);
    end if;
  end loop;
end $$;

-- Validate each new constraint against existing rows. One that existing rows
-- violate (only possible through direct Data API writes) stays NOT VALID:
-- still enforced for every new or changed row, and reported here.
do $$
declare
  c record;
begin
  for c in
    select conrelid::regclass as tbl, conname
      from pg_constraint
     where conname in ('projects_name_raw_length', 'stories_title_raw_length', 'stories_premise_raw_length',
                       'drama_analyses_title_raw_length', 'stories_episode_length_offered')
       and connamespace = 'public'::regnamespace
       and not convalidated
  loop
    begin
      execute format('alter table %s validate constraint %I', c.tbl, c.conname);
    exception when check_violation then
      raise warning 'constraint % on % left NOT VALID: existing rows violate it', c.conname, c.tbl;
    end;
  end loop;
end $$;


-- -----------------------------------------------------------------------------
-- 3b. Per-user row caps: 500 projects, 1,000 stories
--
-- Users insert these rows directly (RLS), so the cap lives in the database.
-- Inserts for one user serialize on a transaction-level advisory lock, so
-- concurrent inserts can't both pass the count. Rows the user already has
-- are never affected. The hint ('project_limit' / 'story_limit') lets
-- lib/db map the error to a message; mirror the values in the app config.
-- -----------------------------------------------------------------------------

create or replace function public.projects_enforce_user_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('public.projects:' || new.user_id::text, 0));
  if (select count(*) from (select 1 from public.projects p where p.user_id = new.user_id limit 500) s) >= 500 then
    raise exception 'project limit reached (500 per user)'
      using errcode = 'P0001', hint = 'project_limit';
  end if;
  return new;
end;
$$;

create or replace trigger projects_enforce_user_limit
  before insert on public.projects
  for each row execute function public.projects_enforce_user_limit();

create or replace function public.stories_enforce_user_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('public.stories:' || new.user_id::text, 0));
  -- A retried "create" (same request id) must still reach the unique key, so
  -- the app can return the story that request already created.
  if exists (
    select 1 from public.stories s where s.user_id = new.user_id and s.request_id = new.request_id
  ) then
    return new;
  end if;
  if (select count(*) from (select 1 from public.stories s where s.user_id = new.user_id limit 1000) x) >= 1000 then
    raise exception 'story limit reached (1000 per user)'
      using errcode = 'P0001', hint = 'story_limit';
  end if;
  return new;
end;
$$;

create or replace trigger stories_enforce_user_limit
  before insert on public.stories
  for each row execute function public.stories_enforce_user_limit();

revoke all on function public.projects_enforce_user_limit() from public, anon, authenticated;
revoke all on function public.stories_enforce_user_limit() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- 4. Indexes
-- -----------------------------------------------------------------------------

-- Deleting a version (an unstarted claim, or every version on account
-- deletion) looks up the rows that reference it through these ON DELETE SET
-- NULL keys; without an index each lookup scans the whole table.
create index if not exists story_versions_base_version_idx
  on public.story_versions (base_version_id)
  where base_version_id is not null;

create index if not exists episode_versions_base_version_idx
  on public.episode_versions (base_version_id)
  where base_version_id is not null;

create index if not exists episode_versions_story_version_idx
  on public.episode_versions (story_version_id)
  where story_version_id is not null;

-- The stories list pages by (created_at desc, id desc) per user (lib/db/stories.ts).
create index if not exists stories_user_created_idx
  on public.stories (user_id, created_at desc, id desc);


-- -----------------------------------------------------------------------------
-- 6. A settled analysis never changes (enforced for every writer)
--
-- processing → completed | failed is the only status change. Afterwards the
-- result, error, charge and identity stay as they are; the only later update
-- is refund bookkeeping on a failed analysis (credits_refunded false → true).
-- project_id may still change: deleting the project sets it to null.
-- -----------------------------------------------------------------------------

create or replace function public.drama_analyses_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'processing' then
    return new;
  end if;
  if new.status is distinct from old.status
     or new.analysis is distinct from old.analysis
     or new.error_code is distinct from old.error_code
     or new.credits_charged is distinct from old.credits_charged
     or new.user_id is distinct from old.user_id
     or new.request_id is distinct from old.request_id
     or (old.credits_refunded and not new.credits_refunded)
     or (old.status = 'completed' and new.credits_refunded is distinct from old.credits_refunded) then
    raise exception 'analysis % is settled and cannot change', old.id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create or replace trigger drama_analyses_guard
  before update on public.drama_analyses
  for each row execute function public.drama_analyses_guard();

revoke all on function public.drama_analyses_guard() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- 7. Episode version cap: failed attempts don't count
--
-- Up to 100 processing or completed versions per episode (generations and
-- edits). Failed attempts keep no content and used to count too, so repeated
-- failures could lock an episode for good; they now have their own, higher
-- bound so the table still can't grow without limit. Same hint either way.
-- -----------------------------------------------------------------------------

create or replace function public.episode_versions_start_processing()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.episodes where id = new.episode_id for update;
  if (select count(*) from public.episode_versions v
       where v.episode_id = new.episode_id and v.status <> 'failed') >= 100
     or (select count(*) from public.episode_versions v
          where v.episode_id = new.episode_id and v.status = 'failed') >= 1000 then
    raise exception 'episode % has reached its version limit', new.episode_id
      using errcode = 'P0001', hint = 'episode_version_limit';
  end if;
  new.status := 'processing';
  new.version_number := null;
  new.content := null;
  new.script_text := null;
  new.completed_at := null;
  return new;
end;
$$;

revoke all on function public.episode_versions_start_processing() from public, anon, authenticated;
