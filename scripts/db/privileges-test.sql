-- Schema-wide privilege invariants. The feature suites test named tables and
-- columns one at a time; these checks cover EVERY object in the exposed
-- `public` schema (and `private`), so a future migration that forgets RLS, a
-- revoke or a grant fails here even if no suite touches its object.
--
--   * every table has RLS enabled; every view is security_invoker
--   * anon has no privilege on any relation, sequence or function
--   * authenticated can read exactly the intended tables and columns, never
--     the internal ones, and can write exactly the intended columns
--     (enumerated below)
--   * every table authenticated can access denies anonymous sessions
--     (restrictive is_anonymous guard)
--   * no API role has any privilege on a sequence, or USAGE on `private`
--   * no function is executable by an API role; every function pins its
--     search_path (SECURITY DEFINER ones to '')
--   * service_role holds, by explicit grant, the privileges the server needs
--     (scripts/db/auth-stub.sql gives it no default privileges)
--
-- First, a self-check of the harness: these invariants only catch a missing
-- revoke or grant because scripts/db/auth-stub.sql models Supabase's default
-- privileges, so the suite proves that it still does.
--
-- Read-only; runs in a rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- Runs `query` (one text column); fails listing every row it returns.
create function pg_temp.expect_none(label text, query text)
returns void
language plpgsql
as $$
declare
  violations text;
begin
  execute 'select string_agg(v, '', '' order by v) from (' || query || ') q (v)' into violations;
  if violations is not null then
    raise exception 'FAIL %: %', label, violations;
  end if;
  raise notice 'PASS %', label;
end;
$$;


-- ------------------------------------------------------- harness self-check --

-- On hosted Supabase, every table, sequence and function `postgres` creates in
-- public is granted to anon and authenticated by default; scripts/db/auth-stub.sql
-- reproduces that (and deliberately gives service_role nothing, as a project
-- with "Default privileges for new entities" off does). If the stub stopped
-- doing either, the checks below would pass vacuously: a migration that forgets
-- a revoke (or a service_role grant) would go unnoticed here and ship. Objects
-- created as postgres must therefore get exactly those defaults. Functions are
-- checked by explicit grantee, since PUBLIC holds EXECUTE on them anyway. On
-- PostgreSQL 17+ ALL on a table includes MAINTAIN (checked below too).
do $$
declare
  table_privs text[] := array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
    || case when current_setting('server_version_num')::int >= 170000 then array['MAINTAIN'] else array[]::text[] end;
  problems text;
begin
  if current_user <> 'postgres' then
    raise exception 'FAIL the suite must run as postgres (it runs as %)', current_user;
  end if;
  create table public.zz_harness_default_privileges (id int);
  create sequence public.zz_harness_default_privileges_seq;
  create function public.zz_harness_default_privileges_fn() returns int language sql as 'select 1';

  select string_agg(v, ', ' order by v) into problems from (
    select r.rol || ' lacks ' || p.priv || ' on a new table'
      from unnest(array['anon', 'authenticated']) r (rol), unnest(table_privs) p (priv)
     where not has_table_privilege(r.rol, 'public.zz_harness_default_privileges', p.priv)
    union all
    select r.rol || ' lacks ' || p.priv || ' on a new sequence'
      from unnest(array['anon', 'authenticated']) r (rol), unnest(array['USAGE', 'SELECT', 'UPDATE']) p (priv)
     where not has_sequence_privilege(r.rol, 'public.zz_harness_default_privileges_seq', p.priv)
    union all
    select r.rol || ' lacks EXECUTE on a new function'
      from unnest(array['anon', 'authenticated']) r (rol)
     where not exists (
       select 1 from pg_proc f, aclexplode(f.proacl) a
        where f.oid = 'public.zz_harness_default_privileges_fn()'::regprocedure
          and a.grantee = r.rol::regrole and a.privilege_type = 'EXECUTE'
     )
    union all
    select 'service_role gets ' || p.priv || ' on a new table by default'
      from unnest(table_privs) p (priv)
     where has_table_privilege('service_role', 'public.zz_harness_default_privileges', p.priv)
    union all
    select 'service_role gets ' || p.priv || ' on a new sequence by default'
      from unnest(array['USAGE', 'SELECT', 'UPDATE']) p (priv)
     where has_sequence_privilege('service_role', 'public.zz_harness_default_privileges_seq', p.priv)
    union all
    select 'service_role gets EXECUTE on a new function by default'
     where exists (
       select 1 from pg_proc f, aclexplode(f.proacl) a
        where f.oid = 'public.zz_harness_default_privileges_fn()'::regprocedure
          and a.grantee = 'service_role'::regrole
     )
  ) q (v);

  drop function public.zz_harness_default_privileges_fn();
  drop sequence public.zz_harness_default_privileges_seq;
  drop table public.zz_harness_default_privileges;

  if problems is not null then
    raise exception 'FAIL harness does not model Supabase default privileges (scripts/db/auth-stub.sql): %', problems;
  end if;
  raise notice 'PASS the harness models Supabase default privileges for new tables, sequences and functions';
end $$;


-- ------------------------------------------------------------ RLS and views --

select pg_temp.expect_none('every public table has row level security enabled', $q$
  select c.oid::regclass::text
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity
$q$) \g /dev/null

select pg_temp.expect_none('every public view runs with the caller''s privileges (security_invoker)', $q$
  select c.oid::regclass::text
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
     and not exists (
       select 1 from unnest(coalesce(c.reloptions, '{}')) o
        where lower(o) in ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
     )
$q$) \g /dev/null


-- --------------------------------------------------------------------- anon --

select pg_temp.expect_none('anon has no privilege on any public table, view or column', $q$
  select c.oid::regclass::text || ' ' || p.priv
    from pg_class c
   cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p (priv)
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and has_any_column_privilege('anon', c.oid, p.priv)
  union all
  select c.oid::regclass::text || ' ' || p.priv
    from pg_class c
   cross join unnest(
     case when current_setting('server_version_num')::int >= 170000
          then array['DELETE', 'TRUNCATE', 'TRIGGER', 'MAINTAIN']
          else array['DELETE', 'TRUNCATE', 'TRIGGER'] end
   ) p (priv)
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and has_table_privilege('anon', c.oid, p.priv)
$q$) \g /dev/null


-- ------------------------------------------------------------ authenticated --

-- Tables a signed-in user can read anything from (RLS then limits the rows).
select pg_temp.expect_none('authenticated can read exactly the intended tables', $q$
  with actual as (
    select c.relname::text as tbl
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and has_any_column_privilege('authenticated', c.oid, 'SELECT')
  ),
  intended (tbl) as (values
    ('profiles'), ('projects'), ('credit_balances'), ('credit_transactions'), ('subscriptions'),
    ('drama_analyses'), ('stories'), ('story_versions'), ('episodes'), ('episode_versions'),
    ('media_characters'), ('media_shots'), ('media_shot_characters'), ('media_jobs'), ('media_assets'),
    ('visual_bible_runs'), ('media_locations'), ('media_location_scenes')
  )
  (select 'unexpected ' || tbl from actual except select 'unexpected ' || tbl from intended)
  union all
  (select 'missing ' || tbl from intended except select 'missing ' || tbl from actual)
$q$) \g /dev/null

-- Every column a signed-in user may read (RLS then limits the rows). Compared
-- in both directions, like the writes below: a column a migration adds to a
-- table with table-level SELECT (profiles, projects, credit_balances) is
-- readable by its owner at once, so it fails here until it's listed — or
-- revoked, when it's server-side data.
select pg_temp.expect_none('authenticated can read exactly the intended columns', $q$
  with actual as (
    select c.relname::text as tbl, a.attname::text as col
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT')
  ),
  intended (tbl, col) as (
    select t.tbl, unnest(t.cols)
      from (values
        ('profiles', array['id', 'email', 'display_name', 'avatar_url', 'locale', 'created_at', 'updated_at']),
        ('projects', array['id', 'user_id', 'name', 'description', 'genre', 'status', 'created_at', 'updated_at']),
        ('credit_balances', array['id', 'user_id', 'balance', 'lifetime_credits', 'created_at', 'updated_at']),
        ('credit_transactions', array['id', 'seq', 'user_id', 'amount', 'balance_after', 'type', 'description',
                                      'created_at']),
        ('subscriptions', array['id', 'user_id', 'plan_key', 'status', 'current_period_start', 'current_period_end',
                                'cancel_at_period_end', 'cancel_at', 'canceled_at', 'ended_at', 'scheduled_plan_key',
                                'scheduled_change_at', 'created_at', 'updated_at', 'livemode']),
        ('drama_analyses', array['id', 'user_id', 'project_id', 'title', 'source_kind', 'genre', 'source_text',
                                 'source_preview', 'source_chars', 'status', 'analysis', 'error_code', 'credits_charged',
                                 'credits_refunded', 'created_at', 'updated_at', 'completed_at']),
        ('stories', array['id', 'user_id', 'project_id', 'source_analysis_id', 'request_id', 'title', 'premise', 'genre',
                          'tone', 'target_audience', 'platform', 'episode_count', 'episode_length_seconds',
                          'premise_preview', 'current_version_id', 'created_at', 'updated_at']),
        ('story_versions', array['id', 'story_id', 'user_id', 'kind', 'target', 'base_version_id', 'version_number',
                                 'status', 'brief', 'direction', 'content', 'error_code', 'credits_charged',
                                 'credits_refunded', 'created_at', 'updated_at', 'completed_at']),
        ('episodes', array['id', 'user_id', 'story_id', 'episode_number', 'current_version_id', 'created_at',
                           'updated_at']),
        ('episode_versions', array['id', 'episode_id', 'user_id', 'kind', 'target', 'base_version_id', 'story_version_id',
                                   'version_number', 'status', 'direction', 'content', 'script_text', 'error_code',
                                   'credits_charged', 'credits_refunded', 'created_at', 'updated_at', 'completed_at']),
        ('media_characters', array['id', 'user_id', 'story_id', 'name_key', 'display_name', 'linked_story_version_id',
                                   'appearance', 'wardrobe', 'consistent_traits', 'approved_asset_id', 'profile_revision',
                                   'created_at', 'updated_at']),
        ('media_shots', array['id', 'user_id', 'story_id', 'episode_id', 'episode_version_id', 'scene_number', 'position',
                              'prompt', 'duration_seconds', 'audio_mode', 'aspect', 'resolution', 'keyframe_asset_id',
                              'selected_take_asset_id', 'location_id', 'revision', 'created_at', 'updated_at']),
        ('media_shot_characters', array['shot_id', 'character_id', 'user_id']),
        ('media_jobs', array['id', 'user_id', 'kind', 'character_id', 'shot_id', 'location_id', 'status', 'credits_refunded',
                             'credits_charged', 'submitted_at', 'completed_at', 'error_code', 'error_retryable',
                             'output_asset_id', 'created_at', 'updated_at']),
        ('media_assets', array['id', 'user_id', 'story_id', 'kind', 'character_id', 'shot_id', 'location_id', 'job_id', 'mime',
                               'byte_size', 'width', 'height', 'duration_ms', 'video_codec', 'has_audio', 'status',
                               'created_at']),
        ('visual_bible_runs', array['id', 'user_id', 'story_id', 'kind', 'target_name_key', 'story_version_id',
                                    'status', 'result', 'error_code', 'credits_charged', 'credits_refunded',
                                    'created_at', 'updated_at', 'completed_at']),
        ('media_locations', array['id', 'user_id', 'story_id', 'name', 'name_key', 'description', 'day_notes',
                                  'night_notes', 'origin', 'extracted_by_run_id', 'approved_asset_id', 'revision',
                                  'created_at', 'updated_at']),
        ('media_location_scenes', array['user_id', 'story_id', 'episode_id', 'episode_version_id', 'scene_number',
                                        'source_location', 'source_time_of_day', 'location_id', 'assigned_by',
                                        'run_id', 'created_at', 'updated_at'])
      ) t (tbl, cols)
  )
  (select 'unexpected ' || tbl || '.' || col from actual
   except
   select 'unexpected ' || tbl || '.' || col from intended)
  union all
  (select 'missing ' || tbl || '.' || col from intended
   except
   select 'missing ' || tbl || '.' || col from actual)
$q$) \g /dev/null

-- Internal identifiers, idempotency keys, Stripe ids and model telemetry stay
-- server-side even on the user's own rows (named here so they can't simply be
-- added to the list above) — and so do media jobs' provider details, inputs,
-- scheduling, leases and USD cost, media assets' storage location, checksum
-- and provider, everything in the server-only media tables, and a visual
-- bible run's request id, inputs (script versions, direction) and telemetry.
select pg_temp.expect_none('authenticated cannot read internal columns', $q$
  with hidden (tbl, col) as (values
    ('credit_transactions', 'reference_id'), ('credit_transactions', 'metadata'),
    ('subscriptions', 'stripe_customer_id'), ('subscriptions', 'stripe_subscription_id'),
    ('subscriptions', 'stripe_subscription_item_id'), ('subscriptions', 'stripe_price_id'),
    ('subscriptions', 'stripe_synced_at'),
    ('drama_analyses', 'request_id'), ('drama_analyses', 'provider'), ('drama_analyses', 'model'),
    ('drama_analyses', 'prompt_version'), ('drama_analyses', 'schema_version'),
    ('drama_analyses', 'input_tokens'), ('drama_analyses', 'output_tokens'), ('drama_analyses', 'latency_ms'),
    ('story_versions', 'request_id'), ('story_versions', 'provider'), ('story_versions', 'model'),
    ('story_versions', 'prompt_version'), ('story_versions', 'schema_version'),
    ('story_versions', 'input_tokens'), ('story_versions', 'output_tokens'), ('story_versions', 'latency_ms'),
    ('episode_versions', 'request_id'), ('episode_versions', 'provider'), ('episode_versions', 'model'),
    ('episode_versions', 'prompt_version'), ('episode_versions', 'schema_version'),
    ('episode_versions', 'input_tokens'), ('episode_versions', 'output_tokens'), ('episode_versions', 'latency_ms'),
    ('media_jobs', 'request_id'), ('media_jobs', 'provider'), ('media_jobs', 'model'), ('media_jobs', 'price_version'),
    ('media_jobs', 'input'), ('media_jobs', 'provider_task_id'), ('media_jobs', 'attempts'),
    ('media_jobs', 'next_run_at'), ('media_jobs', 'lease_owner'), ('media_jobs', 'lease_expires_at'),
    ('media_jobs', 'deadline_at'), ('media_jobs', 'reconcile_until'), ('media_jobs', 'estimate_usd_micros'),
    ('media_jobs', 'actual_usd_micros'),
    ('media_assets', 'bucket'), ('media_assets', 'path'), ('media_assets', 'sha256'), ('media_assets', 'provider'),
    ('media_assets', 'model'),
    ('media_storage_tombstones', 'bucket'), ('media_storage_tombstones', 'path'),
    ('media_spend_reservations', 'user_id'), ('media_spend_reservations', 'estimate_micros'),
    ('media_spend_reservations', 'actual_micros'),
    ('visual_bible_runs', 'request_id'), ('visual_bible_runs', 'episode_versions'),
    ('visual_bible_runs', 'direction'), ('visual_bible_runs', 'provider'), ('visual_bible_runs', 'model'),
    ('visual_bible_runs', 'prompt_version'), ('visual_bible_runs', 'schema_version'),
    ('visual_bible_runs', 'input_tokens'), ('visual_bible_runs', 'output_tokens'), ('visual_bible_runs', 'latency_ms')
  )
  select h.tbl || '.' || h.col || case when a.attnum is null then ' (no such column)' else '' end
    from hidden h
    left join pg_attribute a
      on a.attrelid = to_regclass('public.' || h.tbl) and a.attname = h.col and not a.attisdropped
   where a.attnum is null
      or has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
$q$) \g /dev/null

-- Everything a signed-in user may write directly through the Data API. All
-- other writes go through the server (service_role). Column-level for
-- INSERT/UPDATE/REFERENCES; table-level ('*') for the rest.
select pg_temp.expect_none('authenticated can write exactly the intended columns', $q$
  with actual as (
    select c.relname::text as tbl, a.attname::text as col, p.priv
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     cross join unnest(array['INSERT', 'UPDATE', 'REFERENCES']) p (priv)
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and has_column_privilege('authenticated', c.oid, a.attnum, p.priv)
    union all
    select c.relname::text, '*', p.priv
      from pg_class c
     cross join unnest(
       case when current_setting('server_version_num')::int >= 170000
            then array['DELETE', 'TRUNCATE', 'TRIGGER', 'MAINTAIN']
            else array['DELETE', 'TRUNCATE', 'TRIGGER'] end
     ) p (priv)
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and has_table_privilege('authenticated', c.oid, p.priv)
  ),
  intended (tbl, col, priv) as (values
    ('profiles', 'display_name', 'UPDATE'), ('profiles', 'avatar_url', 'UPDATE'), ('profiles', 'locale', 'UPDATE'),

    ('projects', 'user_id', 'INSERT'), ('projects', 'name', 'INSERT'), ('projects', 'description', 'INSERT'),
    ('projects', 'genre', 'INSERT'), ('projects', 'status', 'INSERT'),
    ('projects', 'name', 'UPDATE'), ('projects', 'description', 'UPDATE'), ('projects', 'genre', 'UPDATE'),
    ('projects', 'status', 'UPDATE'),
    ('projects', '*', 'DELETE'),

    ('stories', 'user_id', 'INSERT'), ('stories', 'project_id', 'INSERT'), ('stories', 'source_analysis_id', 'INSERT'),
    ('stories', 'request_id', 'INSERT'), ('stories', 'title', 'INSERT'), ('stories', 'premise', 'INSERT'),
    ('stories', 'genre', 'INSERT'), ('stories', 'tone', 'INSERT'), ('stories', 'target_audience', 'INSERT'),
    ('stories', 'platform', 'INSERT'), ('stories', 'episode_count', 'INSERT'),
    ('stories', 'episode_length_seconds', 'INSERT'),
    ('stories', 'project_id', 'UPDATE'), ('stories', 'source_analysis_id', 'UPDATE'), ('stories', 'title', 'UPDATE'),
    ('stories', 'premise', 'UPDATE'), ('stories', 'genre', 'UPDATE'), ('stories', 'tone', 'UPDATE'),
    ('stories', 'target_audience', 'UPDATE'), ('stories', 'platform', 'UPDATE'), ('stories', 'episode_count', 'UPDATE'),
    ('stories', 'episode_length_seconds', 'UPDATE'), ('stories', 'current_version_id', 'UPDATE'),

    ('episodes', 'current_version_id', 'UPDATE')
  )
  (select 'unexpected ' || tbl || '.' || col || ' ' || priv from actual
   except
   select 'unexpected ' || tbl || '.' || col || ' ' || priv from intended)
  union all
  (select 'missing ' || tbl || '.' || col || ' ' || priv from intended
   except
   select 'missing ' || tbl || '.' || col || ' ' || priv from actual)
$q$) \g /dev/null


-- Anonymous sign-ins (role authenticated, is_anonymous true) get nothing:
-- every table authenticated can touch carries the restrictive FOR ALL guard
-- from 20261009150000_anonymous_guard.sql (scripts/db/anonymous-test.sql
-- tests its behaviour), and every copy of it has the same condition.
select pg_temp.expect_none('every table authenticated can access denies anonymous sessions', $q$
  with guarded as (
    select c.oid, c.oid::regclass::text as tbl, c.relkind,
           exists (
             select 1 from pg_policy p
              where p.polrelid = c.oid and not p.polpermissive and p.polcmd = '*'
                and p.polroles = array['authenticated'::regrole::oid]
                and pg_get_expr(p.polqual, p.polrelid) ~ 'is_anonymous'
                and pg_get_expr(p.polwithcheck, p.polrelid) = pg_get_expr(p.polqual, p.polrelid)
           ) as has_guard
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and (has_any_column_privilege('authenticated', c.oid, 'SELECT')
            or has_any_column_privilege('authenticated', c.oid, 'INSERT')
            or has_any_column_privilege('authenticated', c.oid, 'UPDATE')
            or has_table_privilege('authenticated', c.oid, 'DELETE'))
  )
  select tbl || case when relkind in ('r', 'p') then ' (no guard)' else ' (not a table)' end
    from guarded
   where not has_guard
  union all
  select 'guards differ: ' || string_agg(distinct pg_get_expr(p.polqual, p.polrelid), ' | ')
    from pg_policy p
   where p.polname = 'Anonymous sessions have no access'
  having count(distinct pg_get_expr(p.polqual, p.polrelid)) > 1
$q$) \g /dev/null


-- ------------------------------------------------------- sequences, schemas --

select pg_temp.expect_none('API roles have no privilege on any sequence', $q$
  select c.oid::regclass::text || ' ' || r.rol || ' ' || p.priv
    from pg_class c
   cross join (values ('anon'), ('authenticated')) r (rol)
   cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) p (priv)
   where c.relkind = 'S'
     and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
     and has_sequence_privilege(r.rol, c.oid, p.priv)
$q$) \g /dev/null

select pg_temp.expect_none('API roles cannot use the private schema', $q$
  select r.rol || ' ' || p.priv
    from (values ('anon'), ('authenticated')) r (rol)
   cross join unnest(array['USAGE', 'CREATE']) p (priv)
   where has_schema_privilege(r.rol, 'private', p.priv)
  union all
  select r.rol || ' CREATE on public'
    from (values ('anon'), ('authenticated')) r (rol)
   where has_schema_privilege(r.rol, 'public', 'CREATE')
$q$) \g /dev/null


-- ---------------------------------------------------------------- functions --

-- Every RPC is server-only and trigger functions need no EXECUTE to fire.
select pg_temp.expect_none('no public or private function is executable by an API role', $q$
  select p.oid::regprocedure::text || ' ' || r.rol
    from pg_proc p
   cross join (values ('anon'), ('authenticated')) r (rol)
   where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
     and has_function_privilege(r.rol, p.oid, 'EXECUTE')
$q$) \g /dev/null

select pg_temp.expect_none('every SECURITY DEFINER function sets search_path to empty', $q$
  select p.oid::regprocedure::text
    from pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
     and p.prosecdef
     and not ('search_path=""' = any (coalesce(p.proconfig, '{}')))
$q$) \g /dev/null

select pg_temp.expect_none('every function pins its search_path', $q$
  select p.oid::regprocedure::text
    from pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) s where s like 'search_path=%')
$q$) \g /dev/null


-- ------------------------------------------------------------- service_role --

select pg_temp.expect_none('service_role has explicit access to every table, view and RPC', $q$
  select 'schema public USAGE' where not has_schema_privilege('service_role', 'public', 'USAGE')
  union all
  select c.oid::regclass::text || ' ' || p.priv
    from pg_class c
   cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p (priv)
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
     and not has_table_privilege('service_role', c.oid, p.priv)
  union all
  select c.oid::regclass::text || ' SELECT'
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
     and not has_table_privilege('service_role', c.oid, 'SELECT')
  union all
  select p.oid::regprocedure::text || ' EXECUTE'
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.prorettype <> 'trigger'::regtype
     and not has_function_privilege('service_role', p.oid, 'EXECUTE')
$q$) \g /dev/null


-- ------------------------------------------------------- behaviour checks --

-- The ledger's identity sequence can't be read, advanced or reset by users
-- (setval to its maximum would make every later credit operation fail), and
-- trigger functions can't be called through the API.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    execute format('set local role %I', r);
    begin
      perform setval('public.credit_transactions_seq_seq', 9223372036854775807);
      raise exception 'FAIL: % reset the ledger sequence', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform nextval('public.credit_transactions_seq_seq');
      raise exception 'FAIL: % advanced the ledger sequence', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.set_updated_at();
      raise exception 'FAIL: % called a trigger function', r;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise notice 'PASS API roles cannot touch the ledger sequence or call trigger functions';
end $$;

-- The media RPCs (job leases, spending caps) are server-only: API roles can't
-- call them, and they run as their owner with an empty search_path.
do $$
declare
  r text;
  f text;
begin
  foreach f in array array[
    'public.media_claim_jobs(text, integer, integer, jsonb)',
    'public.media_reserve_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint)',
    'public.media_extend_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint)',
    'public.media_finalize_spend(uuid, bigint, boolean)'
  ] loop
    assert (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = f::regprocedure),
      format('%s is SECURITY DEFINER with an empty search_path', f);
    assert has_function_privilege('service_role', f, 'EXECUTE'), format('service_role can execute %s', f);
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    execute format('set local role %I', r);
    begin
      perform * from public.media_claim_jobs('w', 1, 60, '{}');
      raise exception 'FAIL: % leased media jobs', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.media_reserve_spend(gen_random_uuid(), gen_random_uuid(), 1, 1, 1, 1, 1);
      raise exception 'FAIL: % reserved media spend', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.media_finalize_spend(gen_random_uuid(), 1, false);
      raise exception 'FAIL: % finalized media spend', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.media_extend_spend(gen_random_uuid(), gen_random_uuid(), 1, 1, 1, 1, 1);
      raise exception 'FAIL: % extended media spend', r;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise notice 'PASS API roles cannot call the media RPCs (lease, reserve, extend, finalize)';
end $$;

-- The location RPCs (20261018220708_media_locations.sql: an extraction's
-- apply, a merge) are server-only too: API roles can't call them, and they
-- run as their owner with an empty search_path.
do $$
declare
  r text;
  f text;
begin
  foreach f in array array[
    'public.media_apply_location_extraction(uuid, uuid, jsonb, jsonb, integer, text, integer, integer, integer)',
    'public.media_merge_locations(uuid, uuid, uuid, integer)'
  ] loop
    assert (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = f::regprocedure),
      format('%s is SECURITY DEFINER with an empty search_path', f);
    assert has_function_privilege('service_role', f, 'EXECUTE'), format('service_role can execute %s', f);
    assert not has_function_privilege('anon', f, 'EXECUTE') and not has_function_privilege('authenticated', f, 'EXECUTE')
       and not exists (
         select 1 from pg_proc p, aclexplode(p.proacl) a
          where p.oid = f::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ),
      format('%s is not executable by PUBLIC, anon or authenticated', f);
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    execute format('set local role %I', r);
    begin
      perform public.media_apply_location_extraction(gen_random_uuid(), gen_random_uuid(), '[]', '[]', 0, 'm', 0, 0, 0);
      raise exception 'FAIL: % applied a location extraction', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.media_merge_locations(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1);
      raise exception 'FAIL: % merged locations', r;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise notice 'PASS API roles cannot call the location RPCs (apply an extraction, merge)';
end $$;

-- Credit writes still work for the server after the revoke (under
-- scripts/db/auth-stub.sql service_role has no sequence privilege at all).
insert into auth.users (id, email) values ('51515151-0000-4000-8000-000000000001', 'seq@example.test');
set local role service_role;
do $$
begin
  perform public.initialize_user_credits('51515151-0000-4000-8000-000000000001', 100);
  perform public.deduct_credits('51515151-0000-4000-8000-000000000001', 10, 'privileges-test:seq');
  assert (select balance from public.credit_balances
           where user_id = '51515151-0000-4000-8000-000000000001') = 90,
    'the server can still grant and deduct credits';
  raise notice 'PASS credit functions work for service_role after the sequence revoke';
end $$;
reset role;

rollback;
