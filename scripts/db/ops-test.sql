-- Ops schema tests: the service-only views ops_unsettled_runs,
-- ops_webhook_failures and ops_ai_failures_daily (which rows they show, ledger
-- state, problems), ops_unsettled_users() for the maintenance sweep (stale
-- cutoff, per-tool counts, oldest first, limit), and server-only access
-- (anon/authenticated can read none of it). Runs in a rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test'),
  ('c3c3c3c3-0000-4000-8000-000000000003', 'carol@example.test');

-- Stories and episodes (as superuser), so versions can reference them.
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story', repeat('p', 30), 5, 60),
  ('a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story Two', repeat('p', 30), 5, 60),
  ('b0000000-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(),
   'Bob Story', repeat('b', 30), 5, 60);
insert into public.episodes (id, user_id, story_id, episode_number) values
  ('a0000000-0000-4000-8000-0000000e0a01', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 1),
  ('a0000000-0000-4000-8000-0000000e0a02', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 2),
  ('b0000000-0000-4000-8000-0000000e0b01', 'b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000005b1', 1);

-- Trusted server code runs as service_role.
set local role service_role;

-- Credits so runs can be charged through the credit functions.
select public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 100, 'admin_grant', 'ops-test:grant:alice') \g /dev/null
select public.grant_credits('b2b2b2b2-0000-4000-8000-000000000002', 100, 'admin_grant', 'ops-test:grant:bob') \g /dev/null

-- Analyses (Alice):
--   aa01 processing for 10 minutes  → interrupted
--   aa02 processing for 1 minute    → still running, not shown
--   aa03 failed, charged, not refunded → refund_pending
--   aa04 failed and refunded        → settled, not shown
--   aa05 completed                  → not shown
insert into public.drama_analyses
  (id, user_id, request_id, title, source_text, credits_charged, prompt_version, schema_version, created_at, updated_at)
values
  ('a0000000-0000-4000-8000-00000000aa01', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'T1', 'S', 5, 'v1', 'v1',
   now() - interval '10 minutes', now() - interval '10 minutes'),
  ('a0000000-0000-4000-8000-00000000aa02', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'T2', 'S', 5, 'v1', 'v1',
   now() - interval '1 minute', now() - interval '1 minute'),
  ('a0000000-0000-4000-8000-00000000aa03', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'T3', 'S', 5, 'v1', 'v1',
   now() - interval '2 minutes', now() - interval '2 minutes'),
  ('a0000000-0000-4000-8000-00000000aa04', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'T4', 'S', 5, 'v1', 'v1',
   now() - interval '3 minutes', now() - interval '3 minutes'),
  ('a0000000-0000-4000-8000-00000000aa05', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'T5', 'S', 5, 'v1', 'v1',
   now() - interval '1 hour', now() - interval '1 hour');
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5, 'analysis:a0000000-0000-4000-8000-00000000aa01') \g /dev/null
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5, 'analysis:a0000000-0000-4000-8000-00000000aa03') \g /dev/null
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5, 'analysis:a0000000-0000-4000-8000-00000000aa04') \g /dev/null
select public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'analysis:a0000000-0000-4000-8000-00000000aa04') \g /dev/null
update public.drama_analyses set status = 'failed', error_code = 'TIMEOUT', completed_at = now()
 where id in ('a0000000-0000-4000-8000-00000000aa03', 'a0000000-0000-4000-8000-00000000aa04');
update public.drama_analyses set credits_refunded = true where id = 'a0000000-0000-4000-8000-00000000aa04';
update public.drama_analyses set status = 'completed', analysis = '{}', completed_at = now()
 where id = 'a0000000-0000-4000-8000-00000000aa05';

-- Story versions: Alice's sv01 processing for 30 minutes (interrupted, the
-- oldest of all runs), sv02 failed with REFUSED and its refund pending; Bob's
-- sv03 processing for 2 minutes (still running).
insert into public.story_versions
  (id, story_id, user_id, request_id, kind, brief, credits_charged, prompt_version, schema_version, created_at, updated_at)
values
  ('a0000000-0000-4000-8000-0000000051a1', 'a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001',
   gen_random_uuid(), 'story', '{}', 8, 'v1', 'v1', now() - interval '30 minutes', now() - interval '30 minutes'),
  ('a0000000-0000-4000-8000-0000000051a2', 'a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001',
   gen_random_uuid(), 'outline', '{}', 4, 'v1', 'v1', now() - interval '4 minutes', now() - interval '4 minutes'),
  ('b0000000-0000-4000-8000-0000000051b1', 'b0000000-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-000000000002',
   gen_random_uuid(), 'story', '{}', 8, 'v1', 'v1', now() - interval '2 minutes', now() - interval '2 minutes');
update public.story_versions set status = 'failed', error_code = 'REFUSED'
 where id = 'a0000000-0000-4000-8000-0000000051a2';

-- Episode versions: Bob's ev01 failed (charged, refund pending); Alice's ev02
-- a failed free edit whose flag is still unset; Alice's ev03 failed with
-- INVALID_OUTPUT and refunded.
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version, created_at, updated_at)
values
  ('b0000000-0000-4000-8000-0000000e5b01', 'b0000000-0000-4000-8000-0000000e0b01', 'b2b2b2b2-0000-4000-8000-000000000002',
   gen_random_uuid(), 'episode', 6, 'anthropic', 'm', 'v1', 'v1', now() - interval '20 minutes', now() - interval '20 minutes'),
  ('a0000000-0000-4000-8000-0000000e5a02', 'a0000000-0000-4000-8000-0000000e0a01', 'a1a1a1a1-0000-4000-8000-000000000001',
   gen_random_uuid(), 'edit', 0, null, null, null, 'v1', now() - interval '3 minutes', now() - interval '3 minutes'),
  ('a0000000-0000-4000-8000-0000000e5a03', 'a0000000-0000-4000-8000-0000000e0a02', 'a1a1a1a1-0000-4000-8000-000000000001',
   gen_random_uuid(), 'episode', 6, 'anthropic', 'm', 'v1', 'v1', now() - interval '3 minutes', now() - interval '3 minutes');
select public.deduct_credits('b2b2b2b2-0000-4000-8000-000000000002', 6, 'episode:b0000000-0000-4000-8000-0000000e5b01') \g /dev/null
update public.episode_versions set status = 'failed', error_code = 'UNAVAILABLE'
 where id = 'b0000000-0000-4000-8000-0000000e5b01';
update public.episode_versions set status = 'failed', error_code = 'SAVE_FAILED'
 where id = 'a0000000-0000-4000-8000-0000000e5a02';
update public.episode_versions set status = 'failed', error_code = 'INVALID_OUTPUT'
 where id = 'a0000000-0000-4000-8000-0000000e5a03';
update public.episode_versions set credits_refunded = true
 where id = 'a0000000-0000-4000-8000-0000000e5a03';

-- Webhook events: failed, abandoned (lease expired), in flight, processed.
insert into public.stripe_webhook_events
  (stripe_event_id, event_type, status, attempts, locked_at, error_message, created_at)
values
  ('evt_failed1', 'invoice.paid', 'failed', 3, null, 'UnknownPriceError', now() - interval '2 hours'),
  ('evt_abandoned1', 'customer.subscription.updated', 'processing', 1, now() - interval '20 minutes', null,
   now() - interval '20 minutes'),
  ('evt_inflight1', 'checkout.session.completed', 'processing', 1, now() - interval '10 seconds', null, now()),
  ('evt_done1', 'invoice.paid', 'processed', 1, null, 'monthly credits granted: 100', now() - interval '1 hour');

-- --------------------------------------------------------- ops_unsettled_runs
do $$
declare r record;
begin
  -- aa01, aa03 (analyses); sv01, sv02 (stories); ev01 (Bob's episode), ev02 (Alice's free edit).
  assert (select count(*) from public.ops_unsettled_runs) = 6,
    format('6 unsettled runs expected, got %s', (select count(*) from public.ops_unsettled_runs));

  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-00000000aa01';
  assert found, 'a long-processing analysis is shown';
  assert r.tool = 'analyzer' and r.kind = 'analysis' and r.problem = 'interrupted' and r.status = 'processing';
  assert r.credits_charged = 5 and r.credit_reference = 'analysis:a0000000-0000-4000-8000-00000000aa01';
  assert r.charged_in_ledger and not r.refunded_in_ledger, 'charged, not yet refunded';
  assert r.age >= interval '9 minutes', 'age is shown';

  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-00000000aa03';
  assert r.problem = 'refund_pending' and r.error_code = 'TIMEOUT' and r.charged_in_ledger and not r.refunded_in_ledger;

  assert not exists (select 1 from public.ops_unsettled_runs where run_id in (
    'a0000000-0000-4000-8000-00000000aa02', 'a0000000-0000-4000-8000-00000000aa04',
    'a0000000-0000-4000-8000-00000000aa05', 'b0000000-0000-4000-8000-0000000051b1',
    'a0000000-0000-4000-8000-0000000e5a03')),
    'running, refunded and completed runs are not shown';

  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-0000000051a1';
  assert r.tool = 'stories' and r.kind = 'story' and r.problem = 'interrupted' and not r.charged_in_ledger,
    'an interrupted story generation (no charge in the ledger)';
  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-0000000051a2';
  assert r.tool = 'stories' and r.kind = 'outline' and r.problem = 'refund_pending' and r.error_code = 'REFUSED';

  select * into r from public.ops_unsettled_runs where run_id = 'b0000000-0000-4000-8000-0000000e5b01';
  assert r.tool = 'episodes' and r.user_id = 'b2b2b2b2-0000-4000-8000-000000000002' and r.charged_in_ledger
    and r.credit_reference = 'episode:b0000000-0000-4000-8000-0000000e5b01';

  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-0000000e5a02';
  assert r.kind = 'edit' and r.credits_charged = 0 and r.problem = 'refund_pending', 'free edits still need their flag settled';
  raise notice 'PASS ops_unsettled_runs shows interrupted and refund-pending runs of all tools with ledger state';
end $$;

-- ------------------------------------------------------- ops_webhook_failures
do $$
declare r record;
begin
  assert (select count(*) from public.ops_webhook_failures) = 2, 'failed and abandoned events only';
  select * into r from public.ops_webhook_failures where stripe_event_id = 'evt_failed1';
  assert r.problem = 'failed' and r.event_type = 'invoice.paid' and r.attempts = 3 and r.error_message = 'UnknownPriceError';
  assert r.age >= interval '1 hour';
  select * into r from public.ops_webhook_failures where stripe_event_id = 'evt_abandoned1';
  assert r.problem = 'abandoned' and r.status = 'processing';
  assert not exists (select 1 from public.ops_webhook_failures where stripe_event_id in ('evt_inflight1', 'evt_done1')),
    'in-flight and processed events are not failures';
  raise notice 'PASS ops_webhook_failures shows failed and abandoned webhook events';
end $$;

-- ------------------------------------------------------ ops_ai_failures_daily
do $$
declare
  today date := (now() at time zone 'utc')::date;
  r record;
begin
  select * into r from public.ops_ai_failures_daily where day = today and tool = 'analyzer' and error_code = 'TIMEOUT';
  assert r.failures = 2 and r.refunded = 1 and r.credits_charged = 10, 'two analyzer timeouts today, one refunded';
  select * into r from public.ops_ai_failures_daily where day = today and tool = 'stories' and error_code = 'REFUSED';
  assert r.failures = 1 and r.refunded = 0;
  select * into r from public.ops_ai_failures_daily where day = today and tool = 'episodes' and error_code = 'INVALID_OUTPUT';
  assert r.failures = 1 and r.refunded = 1;
  assert exists (select 1 from public.ops_ai_failures_daily where tool = 'episodes' and error_code = 'UNAVAILABLE');
  assert not exists (select 1 from public.ops_ai_failures_daily where error_code = 'SAVE_FAILED'),
    'free episode edits are not AI failures';
  raise notice 'PASS ops_ai_failures_daily counts failures per day, tool and error code';
end $$;

-- ------------------------------------------------------- ops_unsettled_users
do $$
declare r record;
begin
  -- Same 6-minute cutoff as the services' stale threshold.
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 50)) = 2,
    'Alice and Bob have runs to settle; Carol has none';

  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50) limit 1;
  assert r.user_id = 'a1a1a1a1-0000-4000-8000-000000000001', 'oldest unsettled run first (Alice''s 30-minute story)';
  -- aa01 (stale) + aa03 (refund pending); sv01 + sv02; ev02 (edit flag).
  assert r.analyses = 2 and r.stories = 2 and r.episodes = 1,
    format('per-tool counts, got %s/%s/%s', r.analyses, r.stories, r.episodes);
  assert r.oldest_at <= now() - interval '29 minutes';

  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
  assert r.analyses = 0 and r.stories = 0 and r.episodes = 1, 'Bob''s running story is not stale yet';

  -- A later cutoff makes Bob's 2-minute-old story stale too.
  select * into r from public.ops_unsettled_users(now() - interval '30 seconds', 50)
   where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
  assert r.stories = 1;
  select * into r from public.ops_unsettled_users(now() - interval '30 seconds', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.analyses = 3, 'the 1-minute-old analysis counts with a later cutoff';

  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 1)) = 1, 'limit is applied';
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 0)) = 1, 'limit is at least 1';
  assert (select count(*) from public.ops_unsettled_users(null, 50)) = 0, 'no cutoff, no users';

  -- Keyset paging: the page after Alice's row starts with Bob, and nothing follows Bob.
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 1);
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 1, r.oldest_at, r.user_id);
  assert r.user_id = 'b2b2b2b2-0000-4000-8000-000000000002', 'the next page starts after the cursor';
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 50, r.oldest_at, r.user_id)) = 0,
    'nothing after the last user';
  -- A cursor without a user id includes every user at that timestamp.
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 50, r.oldest_at, null)) = 1;
  -- Users who can't be settled don't hide the users behind them.
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 50,
          now() - interval '1 day', null)) = 2, 'an old cursor returns everyone';
  raise notice 'PASS ops_unsettled_users lists users to settle, oldest first, with per-tool counts';
end $$;

-- ------------------------------------------------------------ Server-only access
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
declare v text;
begin
  foreach v in array array['ops_unsettled_runs', 'ops_webhook_failures', 'ops_ai_failures_daily'] loop
    begin
      execute format('select count(*) from public.%I', v);
      raise exception 'FAIL: authenticated read %', v;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform * from public.ops_unsettled_users(now(), 50, null, null);
    raise exception 'FAIL: authenticated ran ops_unsettled_users';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS authenticated users cannot read the ops views or run ops_unsettled_users';
end $$;

reset role;
set local role anon;
do $$
declare v text;
begin
  foreach v in array array['ops_unsettled_runs', 'ops_webhook_failures', 'ops_ai_failures_daily'] loop
    begin
      execute format('select count(*) from public.%I', v);
      raise exception 'FAIL: anon read %', v;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform * from public.ops_unsettled_users(now(), 50, null, null);
    raise exception 'FAIL: anon ran ops_unsettled_users';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anon cannot read the ops views or run ops_unsettled_users';
end $$;

reset role;
do $$
declare
  v text;
  r record;
begin
  foreach v in array array['ops_unsettled_runs', 'ops_webhook_failures', 'ops_ai_failures_daily'] loop
    assert has_table_privilege('service_role', format('public.%I', v), 'select'), format('service_role reads %s', v);
    assert not has_table_privilege('anon', format('public.%I', v), 'select'), format('anon has no select on %s', v);
    assert not has_table_privilege('authenticated', format('public.%I', v), 'select'),
      format('authenticated has no select on %s', v);
    assert not has_table_privilege('authenticated', format('public.%I', v), 'insert,update,delete'),
      format('authenticated has no write on %s', v);
    assert not has_table_privilege('service_role', format('public.%I', v), 'insert,update,delete,truncate'),
      format('the server reads %s but never writes through it', v);
    assert (select reloptions @> array['security_invoker=true'] from pg_class where oid = format('public.%I', v)::regclass),
      format('%s runs with the caller''s privileges', v);
  end loop;

  select prosecdef, proconfig into r from pg_proc
   where oid = 'public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid)'::regprocedure;
  assert r.prosecdef and r.proconfig @> array['search_path=""'], 'security definer with an empty search_path';
  assert has_function_privilege('service_role', 'public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid)', 'execute');
  foreach v in array array['public', 'anon', 'authenticated'] loop
    assert not has_function_privilege(v, 'public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid)', 'execute'),
      format('%s cannot execute ops_unsettled_users', v);
  end loop;
  assert (select count(*) from pg_proc where proname = 'ops_unsettled_users') = 1, 'exactly one overload';
  raise notice 'PASS ops objects are service-only';
end $$;

rollback;
