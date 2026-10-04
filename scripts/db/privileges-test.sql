-- Schema-wide privilege invariants. The feature suites test named tables and
-- columns one at a time; these checks cover EVERY object in the exposed
-- `public` schema (and `private`), so a future migration that forgets RLS, a
-- revoke or a grant fails here even if no suite touches its object.
--
--   * every table has RLS enabled; every view is security_invoker
--   * anon has no privilege on any relation, sequence or function
--   * authenticated can read exactly the intended tables, never the internal
--     columns, and can write exactly the intended columns (enumerated below)
--   * every table authenticated can access denies anonymous sessions
--     (restrictive is_anonymous guard)
--   * no API role has any privilege on a sequence, or USAGE on `private`
--   * no function is executable by an API role; every function pins its
--     search_path (SECURITY DEFINER ones to '')
--   * service_role holds, by explicit grant, the privileges the server needs
--     (scripts/db/auth-stub.sql gives it no default privileges)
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
    ('drama_analyses'), ('stories'), ('story_versions'), ('episodes'), ('episode_versions')
  )
  (select 'unexpected ' || tbl from actual except select 'unexpected ' || tbl from intended)
  union all
  (select 'missing ' || tbl from intended except select 'missing ' || tbl from actual)
$q$) \g /dev/null

-- Internal identifiers, idempotency keys, Stripe ids and model telemetry stay
-- server-side even on the user's own rows.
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
    ('episode_versions', 'input_tokens'), ('episode_versions', 'output_tokens'), ('episode_versions', 'latency_ms')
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
    ('profiles', 'display_name', 'UPDATE'), ('profiles', 'avatar_url', 'UPDATE'),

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
