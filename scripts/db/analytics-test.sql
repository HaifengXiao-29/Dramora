-- Analytics schema tests: integrity checks, the anonymous daily counter, the
-- funnel view, server-only access (no privileges for anon/authenticated) and
-- deletion with the user's account. Runs in a rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

-- Trusted server code (lib/analytics) runs as service_role.
set local role service_role;

-- ------------------------------------------------------------ Valid events
insert into public.analytics_events (event, user_id, properties) values
  ('signup',             'a1a1a1a1-0000-4000-8000-000000000001', '{"method": "email"}'),
  ('project_created',    'a1a1a1a1-0000-4000-8000-000000000001', '{}'),
  ('analyzer_started',   'a1a1a1a1-0000-4000-8000-000000000001', '{"source_kind": "script", "with_project": true}'),
  ('analyzer_completed', 'a1a1a1a1-0000-4000-8000-000000000001', '{"source_kind": "script"}'),
  ('story_generated',    'a1a1a1a1-0000-4000-8000-000000000001', '{"operation": "story", "new_story": true}'),
  ('episode_generated',  'a1a1a1a1-0000-4000-8000-000000000001', '{"operation": "episode"}'),
  ('checkout_started',   'a1a1a1a1-0000-4000-8000-000000000001', '{"plan": "pro"}'),
  ('checkout_completed', 'a1a1a1a1-0000-4000-8000-000000000001', '{"plan": "pro", "status": "active"}'),
  ('signup',             'b2b2b2b2-0000-4000-8000-000000000002', '{"method": "email"}'),
  ('project_created',    'b2b2b2b2-0000-4000-8000-000000000002', '{}');

do $$
declare r record;
begin
  assert (select count(*) from public.analytics_events) = 10, 'server code records events';
  select * into r from public.analytics_events where event = 'checkout_started';
  assert r.id is not null and r.occurred_at is not null, 'id and occurred_at default';
  assert r.properties = '{"plan": "pro"}'::jsonb;
  raise notice 'PASS server code records analytics events';
end $$;

-- ---------------------------------------------------------- Integrity checks
do $$
begin
  begin
    insert into public.analytics_events (event, properties) values ('Bad Event!', '{}');
    raise exception 'FAIL: invalid event name accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.analytics_events (event, properties) values (repeat('a', 65), '{}');
    raise exception 'FAIL: overlong event name accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.analytics_events (event, properties) values ('signup', '["not", "an", "object"]');
    raise exception 'FAIL: non-object properties accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.analytics_events (event, properties) values ('signup', '"text"');
    raise exception 'FAIL: scalar properties accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.analytics_events (event, properties)
    values ('signup', jsonb_build_object('blob', repeat('x', 2100)));
    raise exception 'FAIL: properties over 2 KB accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.analytics_events (event, user_id, properties)
    values ('signup', 'c3c3c3c3-0000-4000-8000-000000000003', '{}');
    raise exception 'FAIL: event for a non-existent user accepted';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.analytics_events (event, properties) values ('signup', null);
    raise exception 'FAIL: null properties accepted';
  exception when not_null_violation then null;
  end;
  raise notice 'PASS event names, property shape/size and user references are enforced';
end $$;

-- ----------------------------------------------------- Anonymous daily counts
do $$
declare
  v_today date := (now() at time zone 'utc')::date;
begin
  assert public.increment_analytics_count('page_viewed', '/'), 'first visit counted';
  assert public.increment_analytics_count('page_viewed', '/'), 'second visit counted';
  assert public.increment_analytics_count('page_viewed', '/tools/drama-analyzer'), 'tool page counted';
  assert (select count from public.analytics_daily_counts
          where day = v_today and event = 'page_viewed' and path = '/') = 2, 'counts accumulate per path';
  assert (select count from public.analytics_daily_counts
          where day = v_today and event = 'page_viewed' and path = '/tools/drama-analyzer') = 1;
  assert (select count(*) from public.analytics_daily_counts) = 2, 'one row per day, event and path';

  begin
    perform public.increment_analytics_count('page_viewed', '/dashboard?email=a@b.c');
    raise exception 'FAIL: path with a query string accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.increment_analytics_count('page_viewed', 'https://evil.example/');
    raise exception 'FAIL: absolute URL accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.increment_analytics_count('page_viewed', '/' || repeat('a', 250));
    raise exception 'FAIL: overlong path accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.increment_analytics_count('Page Viewed', '/');
    raise exception 'FAIL: invalid event accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.increment_analytics_count(null, null);
    raise exception 'FAIL: null arguments accepted';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'PASS increment_analytics_count counts valid paths and rejects malformed input';
end $$;

-- The number of distinct paths per day and event is capped, so made-up paths
-- can't grow the table without bound; existing paths keep counting.
reset role;
insert into public.analytics_daily_counts (day, event, path, count)
select (now() at time zone 'utc')::date, 'page_viewed', '/tools/filler-' || i, 1
from generate_series(1, 498) as i;
set local role service_role;
do $$
declare
  v_today date := (now() at time zone 'utc')::date;
begin
  assert (select count(*) from public.analytics_daily_counts where day = v_today and event = 'page_viewed') = 500;
  assert not public.increment_analytics_count('page_viewed', '/tools/one-too-many'), 'new path over the cap is not counted';
  assert not exists (select 1 from public.analytics_daily_counts where path = '/tools/one-too-many');
  assert public.increment_analytics_count('page_viewed', '/'), 'existing path still counts at the cap';
  assert (select count from public.analytics_daily_counts where day = v_today and path = '/') = 3;
  raise notice 'PASS distinct paths per day are capped at 500';
end $$;

-- Restore a small, known set of counts for the funnel below.
reset role;
delete from public.analytics_daily_counts where path like '/tools/filler-%';
set local role service_role;

-- ------------------------------------------------------------------ Funnel
do $$
declare r record;
begin
  select * into r from public.analytics_funnel where day = (now() at time zone 'utc')::date;
  assert found, 'today has a funnel row';
  assert r.visits = 4, format('visits are today''s page views (got %s)', r.visits);
  assert r.signups = 2, 'two signups today';
  assert r.with_project = 2, 'both created a project';
  assert r.with_analysis = 1, 'one completed an analysis';
  assert r.with_story = 1 and r.with_episode = 1, 'one generated a story and an episode';
  assert r.with_checkout_started = 1 and r.with_checkout_completed = 1, 'one checked out';
  assert r.with_paid_subscription = 1, 'and paid (the completed checkout was active)';
  raise notice 'PASS analytics_funnel: visits -> signup -> project -> analysis -> story -> episode -> paid';
end $$;

-- A user's cohort is their first signup day; a day with only visits still has a row.
reset role;
insert into public.analytics_daily_counts (day, event, path, count) values (date '2026-01-01', 'page_viewed', '/', 7);
update public.analytics_events set occurred_at = timestamptz '2026-01-02 12:00:00+00'
where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
set local role service_role;
do $$
declare r record;
begin
  select * into r from public.analytics_funnel where day = date '2026-01-01';
  assert found and r.visits = 7 and r.signups = 0, 'visit-only day';
  select * into r from public.analytics_funnel where day = date '2026-01-02';
  assert found and r.visits = 0 and r.signups = 1 and r.with_project = 1, 'Bob is counted on his signup day';
  select * into r from public.analytics_funnel where day = (now() at time zone 'utc')::date;
  assert r.signups = 1, 'and no longer today';
  raise notice 'PASS funnel cohorts are by first signup day (UTC)';
end $$;

-- "Paid" = a subscription's first invoice was paid (subscription_paid, recorded
-- by the billing service when its credits are first granted), or the completed
-- checkout was already active/trialing. A checkout that completes before the
-- payment (delayed payment methods: status incomplete) counts once paid.
reset role;
insert into auth.users (id, email) values
  ('cccccccc-0000-4000-8000-00000000000c', 'carol@example.test'),
  ('dddddddd-0000-4000-8000-00000000000d', 'dave@example.test'),
  ('eeeeeeee-0000-4000-8000-00000000000e', 'erin@example.test');
set local role service_role;
insert into public.analytics_events (event, user_id, properties, occurred_at) values
  -- Carol: checkout completes before payment; the first invoice is paid two days later
  -- (and again when she resubscribes later — still one paying user).
  ('signup',             'cccccccc-0000-4000-8000-00000000000c', '{"method": "email"}', '2026-02-01 09:00:00+00'),
  ('checkout_completed', 'cccccccc-0000-4000-8000-00000000000c', '{"plan": "pro", "status": "incomplete"}', '2026-02-01 09:30:00+00'),
  ('subscription_paid',  'cccccccc-0000-4000-8000-00000000000c', '{"plan": "pro"}', '2026-02-03 08:00:00+00'),
  ('subscription_paid',  'cccccccc-0000-4000-8000-00000000000c', '{"plan": "pro"}', '2026-04-03 08:00:00+00'),
  -- Dave: checkout completed, payment never arrived.
  ('signup',             'dddddddd-0000-4000-8000-00000000000d', '{"method": "email"}', '2026-02-01 10:00:00+00'),
  ('checkout_completed', 'dddddddd-0000-4000-8000-00000000000d', '{"plan": "creator", "status": "incomplete"}', '2026-02-01 10:30:00+00'),
  -- Erin: the first invoice was paid; the checkout event itself wasn't recorded.
  ('signup',             'eeeeeeee-0000-4000-8000-00000000000e', '{"method": "email"}', '2026-02-01 11:00:00+00'),
  ('subscription_paid',  'eeeeeeee-0000-4000-8000-00000000000e', '{"plan": "studio"}', '2026-02-01 11:05:00+00');
do $$
declare r record;
begin
  select * into r from public.analytics_funnel where day = date '2026-02-01';
  assert found and r.signups = 3, 'three signups on 2026-02-01';
  assert r.with_checkout_completed = 2, 'two completed a checkout';
  assert r.with_paid_subscription = 2,
    format('paid = first invoice paid or checkout active/trialing (got %s)', r.with_paid_subscription);
  select * into r from public.analytics_funnel where day = (now() at time zone 'utc')::date;
  assert r.with_paid_subscription = 1, 'Alice (active checkout) is still paid';
  raise notice 'PASS funnel paid step counts subscription_paid or an active/trialing checkout, once per user';
end $$;

-- ------------------------------------------------- Access: authenticated user
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null
do $$
begin
  begin
    perform 1 from public.analytics_events;
    raise exception 'FAIL: a user read analytics events';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.analytics_events (event, user_id, properties)
    values ('checkout_completed', 'a1a1a1a1-0000-4000-8000-000000000001', '{}');
    raise exception 'FAIL: a user wrote an analytics event';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.analytics_events set properties = '{}';
    raise exception 'FAIL: a user updated analytics events';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.analytics_events;
    raise exception 'FAIL: a user deleted analytics events';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.analytics_daily_counts;
    raise exception 'FAIL: a user read daily counts';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.analytics_daily_counts (day, event, path, count) values (current_date, 'page_viewed', '/', 1000);
    raise exception 'FAIL: a user wrote daily counts';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.analytics_funnel;
    raise exception 'FAIL: a user read the funnel';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.increment_analytics_count('page_viewed', '/');
    raise exception 'FAIL: a user called increment_analytics_count';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS signed-in users have no access to analytics tables, view or function';
end $$;

-- ------------------------------------------------------------- Access: anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform 1 from public.analytics_events;
    raise exception 'FAIL: anon read analytics events';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.analytics_events (event, properties) values ('signup', '{}');
    raise exception 'FAIL: anon wrote an analytics event';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.analytics_daily_counts;
    raise exception 'FAIL: anon read daily counts';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.analytics_funnel;
    raise exception 'FAIL: anon read the funnel';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.increment_analytics_count('page_viewed', '/');
    raise exception 'FAIL: anon called increment_analytics_count';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to analytics tables, view or function';
end $$;

-- --------------------------------------------------------- Function security
reset role;
do $$
declare r record;
begin
  select prosecdef, proconfig into r from pg_proc where oid = 'public.increment_analytics_count(text, text)'::regprocedure;
  assert r.prosecdef, 'increment_analytics_count is security definer';
  assert r.proconfig @> array['search_path=""'], 'with an empty search_path';
  assert has_function_privilege('service_role', 'public.increment_analytics_count(text, text)', 'execute');
  assert not has_function_privilege('public', 'public.increment_analytics_count(text, text)', 'execute'),
    'PUBLIC cannot execute it';
  assert (select relrowsecurity from pg_class where oid = 'public.analytics_events'::regclass), 'RLS on events';
  assert (select relrowsecurity from pg_class where oid = 'public.analytics_daily_counts'::regclass), 'RLS on counts';
  raise notice 'PASS function and table security settings';
end $$;

-- ------------------------------------------------------- Account deletion
delete from auth.users where id = 'a1a1a1a1-0000-4000-8000-000000000001';
do $$
begin
  assert not exists (select 1 from public.analytics_events where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
    'Alice''s events are deleted with her account';
  assert (select count(*) from public.analytics_events where user_id = 'b2b2b2b2-0000-4000-8000-000000000002') = 2,
    'other users'' events are untouched';
  assert (select sum(count) from public.analytics_daily_counts) = 11, 'anonymous counts are not tied to users';
  raise notice 'PASS deleting a user removes their analytics events';
end $$;

rollback;
