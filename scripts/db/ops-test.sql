-- Ops schema tests: the service-only views ops_unsettled_runs,
-- ops_webhook_failures and ops_ai_failures_daily (which rows they show, ledger
-- state, problems — the visual-bible runs too), ops_unsettled_users() for the
-- maintenance sweep (stale cutoff, per-tool counts, oldest first, limit — and
-- the media jobs and visual-bible runs it can settle now), the media views
-- ops_media_stalled, ops_media_costs_daily and ops_media_job_costs (per-job
-- ledger credits, provider cost, reservation), and server-only access
-- (anon/authenticated can read none of it). Runs in a rolled-back
-- transaction.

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

-- ------------------------------------------------ media (20261010134800_media_ops)
-- Media jobs are added only now, so every assertion above ran on the text
-- tools alone. Fixtures: characters of Alice's, each on a story of its own
-- (several of their jobs are in progress at once, and a story may have at
-- most 2 — 20261011174719_media_story_in_flight.sql), and one on a story of
-- Carol's (who had nothing to settle so far), one character_reference job
-- per character.
reset role;
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('c0000000-0000-4000-8000-0000000005c1', 'c3c3c3c3-0000-4000-8000-000000000003', gen_random_uuid(),
   'Carol Story', repeat('c', 30), 5, 60);
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds)
select ('a0000000-0000-4000-8000-0000005a10' || lpad(g::text, 2, '0'))::uuid, 'a1a1a1a1-0000-4000-8000-000000000001',
       gen_random_uuid(), 'Media Story ' || g, repeat('m', 30), 5, 60
  from generate_series(1, 12) g;
set local role service_role;

insert into public.media_characters (id, user_id, story_id, display_name)
select ('a0000000-0000-4000-8000-0000000c00' || lpad(g::text, 2, '0'))::uuid,
       'a1a1a1a1-0000-4000-8000-000000000001', ('a0000000-0000-4000-8000-0000005a10' || lpad(g::text, 2, '0'))::uuid,
       'Character ' || g
  from generate_series(1, 12) g;
insert into public.media_characters (id, user_id, story_id, display_name) values
  ('c0000000-0000-4000-8000-0000000c0001', 'c3c3c3c3-0000-4000-8000-000000000003',
   'c0000000-0000-4000-8000-0000000005c1', 'Carol Character');

-- Jobs (character_reference, provider "fake", 10 credits, $0.05 estimated):
--   mj01 Alice  claimed 20 minutes ago                      → to settle
--   mj02 Alice  claimed 2 minutes ago                        → not yet (may still be charged)
--   mj03 Alice  failed 1 minute after a charge, refund due   → to settle (charge in the ledger)
--   mj04 Alice  failed 2 minutes ago, no charge in the ledger → not yet (refund deferred)
--   mj05 Carol  cancelled 30 minutes ago, flag still unset   → to settle (old enough)
--   mj06 Alice  failed, charged and refunded                 → settled
--   mj07 Alice  completed                                    → nothing to settle
--   mj08 Alice  queued, due 20 minutes ago                   → the worker's: stalled (overdue)
--   mj09 Alice  running, lease expired 10 minutes ago        → the worker's: stalled (lease_expired)
--   mj10 Alice  at the provider, next poll in a minute       → the worker's: fine
--   mj11 Alice  queued, lease expired 1 minute ago           → the worker's: fine
insert into public.media_jobs
  (id, user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version,
   input, created_at, updated_at)
select ('a0000000-0000-4000-8000-0000000b00' || lpad(g::text, 2, '0'))::uuid, 'a1a1a1a1-0000-4000-8000-000000000001',
       gen_random_uuid(), 'character_reference', ('a0000000-0000-4000-8000-0000000c00' || lpad(g::text, 2, '0'))::uuid,
       10, 50000, 'fake', 'fake-image', 'v1', '{}',
       now() - case g when 1 then interval '20 minutes' when 2 then interval '2 minutes' when 3 then interval '1 minute'
                      when 4 then interval '2 minutes' else interval '1 hour' end,
       now() - case g when 1 then interval '20 minutes' when 2 then interval '2 minutes' when 3 then interval '1 minute'
                      when 4 then interval '2 minutes' else interval '1 hour' end
  from generate_series(1, 11) g
 where g <> 5;
insert into public.media_jobs
  (id, user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version,
   input, created_at, updated_at)
values ('c0000000-0000-4000-8000-0000000b0005', 'c3c3c3c3-0000-4000-8000-000000000003', gen_random_uuid(),
        'character_reference', 'c0000000-0000-4000-8000-0000000c0001', 10, 50000, 'fake', 'fake-image', 'v1', '{}',
        now() - interval '30 minutes', now() - interval '30 minutes');

select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'media_job:a0000000-0000-4000-8000-0000000b0003') \g /dev/null
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'media_job:a0000000-0000-4000-8000-0000000b0006') \g /dev/null
select public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'media_job:a0000000-0000-4000-8000-0000000b0006') \g /dev/null
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'media_job:a0000000-0000-4000-8000-0000000b0007') \g /dev/null

update public.media_jobs set status = 'failed', error_code = 'CREDITS_FAILED'
 where id in ('a0000000-0000-4000-8000-0000000b0003', 'a0000000-0000-4000-8000-0000000b0004',
              'a0000000-0000-4000-8000-0000000b0006');
update public.media_jobs set credits_refunded = true where id = 'a0000000-0000-4000-8000-0000000b0006';
update public.media_jobs set status = 'queued'
 where id in ('c0000000-0000-4000-8000-0000000b0005', 'a0000000-0000-4000-8000-0000000b0007',
              'a0000000-0000-4000-8000-0000000b0008', 'a0000000-0000-4000-8000-0000000b0009',
              'a0000000-0000-4000-8000-0000000b0010', 'a0000000-0000-4000-8000-0000000b0011');
update public.media_jobs set status = 'cancelled' where id = 'c0000000-0000-4000-8000-0000000b0005';
update public.media_jobs set status = 'running'
 where id in ('a0000000-0000-4000-8000-0000000b0007', 'a0000000-0000-4000-8000-0000000b0009',
              'a0000000-0000-4000-8000-0000000b0010');
insert into public.media_assets
  (user_id, story_id, kind, character_id, job_id, bucket, path, mime, byte_size, width, height, sha256)
values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000005a1007', 'character_reference',
        'a0000000-0000-4000-8000-0000000c0007', 'a0000000-0000-4000-8000-0000000b0007', 'media', 'ops/mj07.png',
        'image/png', 100, 768, 1376, repeat('7', 64));
update public.media_jobs
   set status = 'completed', actual_usd_micros = 33600,
       output_asset_id = (select id from public.media_assets where job_id = 'a0000000-0000-4000-8000-0000000b0007')
 where id = 'a0000000-0000-4000-8000-0000000b0007';
update public.media_jobs set next_run_at = now() - interval '20 minutes' where id = 'a0000000-0000-4000-8000-0000000b0008';
update public.media_jobs set lease_owner = 'dead-worker', lease_expires_at = now() - interval '10 minutes'
 where id = 'a0000000-0000-4000-8000-0000000b0009';
update public.media_jobs
   set status = 'provider_processing', provider_task_id = 'task-mj10', submitted_at = now(),
       next_run_at = now() + interval '1 minute'
 where id = 'a0000000-0000-4000-8000-0000000b0010';
update public.media_jobs
   set next_run_at = now() + interval '1 minute', lease_owner = 'w', lease_expires_at = now() - interval '1 minute'
 where id = 'a0000000-0000-4000-8000-0000000b0011';

do $$
declare r record;
begin
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.media = 2, format('Alice: the old claim and the charged failure (mj01, mj03), got %s', r.media);
  assert r.analyses = 2 and r.stories = 2 and r.episodes = 1, 'the text tools'' counts are unchanged';
  assert r.oldest_at <= now() - interval '29 minutes', 'still ordered by Alice''s oldest run (the 30-minute story)';

  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'c3c3c3c3-0000-4000-8000-000000000003';
  assert found and r.media = 1 and r.analyses = 0 and r.stories = 0 and r.episodes = 0,
    'Carol''s 30-minute-old cancelled job is to settle (no charge, but past the deferral)';
  assert r.oldest_at = (select updated_at from public.media_jobs where id = 'c0000000-0000-4000-8000-0000000b0005'),
    'oldest_at is the job''s updated_at';

  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
  assert r.media = 0, 'Bob has no media jobs';
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 50)) = 3,
    'Alice, Bob and Carol';
  -- The media criterion is the job's own (10 minutes), not the sweep's cutoff.
  select * into r from public.ops_unsettled_users(now() - interval '1 second', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.media = 2, 'a later cutoff doesn''t make a 2-minute-old claim or an uncharged 2-minute-old failure due';
  assert (select count(*) from public.ops_unsettled_users(null, 50)) = 0, 'still: no cutoff, no users';

  -- Settling them takes them off the list (the media service's settleUnfinished).
  update public.media_jobs set status = 'failed', error_code = 'INTERRUPTED'
   where id = 'a0000000-0000-4000-8000-0000000b0001';
  update public.media_jobs set credits_refunded = true
   where id in ('a0000000-0000-4000-8000-0000000b0001', 'a0000000-0000-4000-8000-0000000b0003');
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.media = 0, format('settled media jobs are no longer listed, got %s', r.media);
  raise notice 'PASS ops_unsettled_users counts the media jobs the sweep can settle now (old claims, due refunds)';
end $$;

do $$
declare r record;
begin
  assert (select count(*) from public.ops_media_stalled) = 2,
    format('the overdue queued job and the expired running lease, got %s', (select count(*) from public.ops_media_stalled));
  select * into r from public.ops_media_stalled where job_id = 'a0000000-0000-4000-8000-0000000b0008';
  assert r.problem = 'overdue' and r.status = 'queued' and r.kind = 'character_reference' and r.provider = 'fake';
  assert r.age >= interval '59 minutes';
  select * into r from public.ops_media_stalled where job_id = 'a0000000-0000-4000-8000-0000000b0009';
  assert r.problem = 'lease_expired' and r.status = 'running';
  raise notice 'PASS ops_media_stalled shows active media jobs with an expired lease or overdue';
end $$;

do $$
declare r record;
begin
  -- Summed over the days (the jobs were created up to an hour ago, which may be yesterday in UTC).
  select sum(c.jobs) as jobs, sum(c.completed) as completed, sum(c.failed) as failed, sum(c.cancelled) as cancelled,
         sum(c.credits_charged) as credits_charged, sum(c.credits_refunded) as credits_refunded,
         sum(c.estimate_usd_micros) as estimate_usd_micros, sum(c.actual_usd_micros) as actual_usd_micros
    into r
    from public.ops_media_costs_daily c
   where c.kind = 'character_reference' and c.provider = 'fake' and c.model = 'fake-image';
  assert r.jobs = 11, format('every media job, got %s', r.jobs);
  assert r.completed = 1 and r.failed = 4 and r.cancelled = 1, format('%s/%s/%s', r.completed, r.failed, r.cancelled);
  assert r.credits_charged = 30 and r.credits_refunded = 10,
    format('charged mj03, mj06, mj07; refunded mj06 (ledger, not the flag): %s/%s', r.credits_charged, r.credits_refunded);
  assert r.estimate_usd_micros = 550000 and r.actual_usd_micros = 33600,
    format('estimated %s, actual %s', r.estimate_usd_micros, r.actual_usd_micros);
  assert (select count(*) from public.ops_media_costs_daily)
         = (select count(distinct (j.created_at at time zone 'utc')::date) from public.media_jobs j),
    'one row per UTC day of creation (one kind, provider and model here)';
  assert (select day from public.ops_media_costs_daily
           where day = (select (created_at at time zone 'utc')::date from public.media_jobs
                         where id = 'a0000000-0000-4000-8000-0000000b0002')) is not null,
    'days are UTC dates of creation';
  raise notice 'PASS ops_media_costs_daily sums media jobs, ledger credits and provider cost per day, kind, provider and model';
end $$;

-- ops_media_job_costs (20261011152629_media_retention.sql): one row per job,
-- credits from the ledger (not the job's flag), provider cost, the spend
-- reservation, and the input's reference count. mj12 (Alice, claimed now)
-- reads two reference images; mj07 has a reservation with its actual cost.
insert into public.media_jobs
  (id, user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version,
   input)
values ('a0000000-0000-4000-8000-0000000b0012', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
        'character_reference', 'a0000000-0000-4000-8000-0000000c0012', 10, 69960, 'fake', 'fake-image', 'v1',
        '{"prompt": "p", "references": [{"assetId": "x"}, {"assetId": "y"}]}');
insert into public.media_spend_reservations (job_id, user_id, day, month, estimate_micros, actual_micros)
values ('a0000000-0000-4000-8000-0000000b0007', 'a1a1a1a1-0000-4000-8000-000000000001', current_date,
        date_trunc('month', current_date::timestamp)::date, 50000, 33600);

do $$
declare r record;
begin
  assert (select count(*) from public.ops_media_job_costs) = (select count(*) from public.media_jobs), 'one row per job';
  select * into r from public.ops_media_job_costs where job_id = 'a0000000-0000-4000-8000-0000000b0006';
  assert r.status = 'failed' and r.error_code = 'CREDITS_FAILED' and r.price_credits = 10 and r.credits_charged = 10
         and r.credits_refunded = 10 and r.refund_recorded, 'mj06: charged and refunded in the ledger';
  -- mj03's flag was set above without a refund in the ledger: the view shows the ledger.
  select * into r from public.ops_media_job_costs where job_id = 'a0000000-0000-4000-8000-0000000b0003';
  assert r.credits_charged = 10 and r.credits_refunded = 0 and r.refund_recorded,
    'mj03: the ledger''s charge and (missing) refund, whatever the flag says';
  select * into r from public.ops_media_job_costs where job_id = 'a0000000-0000-4000-8000-0000000b0007';
  assert r.status = 'completed' and r.credits_charged = 10 and r.credits_refunded = 0 and not r.refund_recorded
         and r.estimate_usd_micros = 50000 and r.actual_usd_micros = 33600
         and r.spend_reserved_micros = 50000 and r.spend_actual_micros = 33600 and not r.spend_released
         and r.completed_at is not null and r.provider = 'fake' and r.model = 'fake-image' and r.price_version = 'v1',
    'mj07: charged, its provider cost and its reservation';
  select * into r from public.ops_media_job_costs where job_id = 'a0000000-0000-4000-8000-0000000b0012';
  assert r.status = 'claimed' and r.price_credits = 10 and r.credits_charged = 0 and r.credits_refunded = 0
         and r.reference_images = 2 and r.clip_seconds is null and r.clip_audio is null
         and r.spend_reserved_micros is null and r.actual_usd_micros is null,
    'mj12: a claim, nothing charged or reserved yet, two reference images';
  select * into r from public.ops_media_job_costs where job_id = 'a0000000-0000-4000-8000-0000000b0010';
  assert r.provider_task_id = 'task-mj10' and r.submitted_at is not null, 'the provider task id, for the console';
  raise notice 'PASS ops_media_job_costs shows each job''s ledger credits, provider cost, reservation and input size';
end $$;

-- ------------------------------------- visual bible (20261013183208_visual_bible_runs)
-- Visual-bible runs are added only now too. Fixtures (as superuser): stories
-- with a completed version for the runs to pin — Alice's runs in progress
-- each on a story of their own (one run in progress per story) — and one of
-- Carol's.
--   vb01 Alice  processing for 10 minutes, charged  → interrupted
--   vb02 Alice  processing for 1 minute             → still running
--   vb03 Alice  failed, charged, refund pending     → refund_pending
--   vb04 Alice  failed, charged and refunded        → settled
--   vb05 Alice  completed, charged                  → nothing to settle
--   vb06 Carol  failed (REFUSED), nothing charged, flag still unset → refund_pending
reset role;
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds)
select ('a0000000-0000-4000-8000-0000000bb50' || g)::uuid, 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
       'Looks Story ' || g, repeat('l', 30), 5, 60
  from generate_series(1, 3) g;
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('c0000000-0000-4000-8000-0000000bb501', 'c3c3c3c3-0000-4000-8000-000000000003', gen_random_uuid(),
   'Carol Looks Story', repeat('c', 30), 5, 60);
insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
select ('a0000000-0000-4000-8000-0000000bb51' || g)::uuid, ('a0000000-0000-4000-8000-0000000bb50' || g)::uuid,
       'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'
  from generate_series(1, 3) g;
insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
values ('c0000000-0000-4000-8000-0000000bb511', 'c0000000-0000-4000-8000-0000000bb501',
        'c3c3c3c3-0000-4000-8000-000000000003', gen_random_uuid(), 'story', '{}', 'v1', 'v1');
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
 where id in ('a0000000-0000-4000-8000-0000000bb511', 'a0000000-0000-4000-8000-0000000bb512',
              'a0000000-0000-4000-8000-0000000bb513', 'c0000000-0000-4000-8000-0000000bb511');
set local role service_role;

insert into public.visual_bible_runs
  (id, user_id, story_id, request_id, kind, target_name_key, story_version_id, credits_charged, provider, model,
   prompt_version, schema_version, created_at, updated_at)
values
  ('a0000000-0000-4000-8000-0000000bb001', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000bb501',
   gen_random_uuid(), 'cast_looks', null, 'a0000000-0000-4000-8000-0000000bb511', 10, 'anthropic', 'm', 'v1', 'v1',
   now() - interval '10 minutes', now() - interval '10 minutes'),
  ('a0000000-0000-4000-8000-0000000bb002', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000bb502',
   gen_random_uuid(), 'character_look', 'mei', 'a0000000-0000-4000-8000-0000000bb512', 3, 'anthropic', 'm', 'v1', 'v1',
   now() - interval '1 minute', now() - interval '1 minute'),
  ('a0000000-0000-4000-8000-0000000bb003', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000bb503',
   gen_random_uuid(), 'cast_looks', null, 'a0000000-0000-4000-8000-0000000bb513', 10, 'anthropic', 'm', 'v1', 'v1',
   now() - interval '3 minutes', now() - interval '3 minutes'),
  ('c0000000-0000-4000-8000-0000000bb006', 'c3c3c3c3-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-0000000bb501',
   gen_random_uuid(), 'cast_looks', null, 'c0000000-0000-4000-8000-0000000bb511', 10, 'anthropic', 'm', 'v1', 'v1',
   now() - interval '2 minutes', now() - interval '2 minutes');
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'visual_bible:a0000000-0000-4000-8000-0000000bb001') \g /dev/null
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'visual_bible:a0000000-0000-4000-8000-0000000bb003') \g /dev/null
update public.visual_bible_runs set status = 'failed', error_code = 'GENERATION_FAILED'
 where id = 'a0000000-0000-4000-8000-0000000bb003';
update public.visual_bible_runs set status = 'failed', error_code = 'REFUSED'
 where id = 'c0000000-0000-4000-8000-0000000bb006';
-- vb04 and vb05 run on vb03's story once it has settled.
insert into public.visual_bible_runs
  (id, user_id, story_id, request_id, kind, story_version_id, credits_charged, provider, model, prompt_version,
   schema_version)
values ('a0000000-0000-4000-8000-0000000bb004', 'a1a1a1a1-0000-4000-8000-000000000001',
        'a0000000-0000-4000-8000-0000000bb503', gen_random_uuid(), 'cast_looks', 'a0000000-0000-4000-8000-0000000bb513',
        10, 'anthropic', 'm', 'v1', 'v1');
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'visual_bible:a0000000-0000-4000-8000-0000000bb004') \g /dev/null
select public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'visual_bible:a0000000-0000-4000-8000-0000000bb004') \g /dev/null
update public.visual_bible_runs set status = 'failed', error_code = 'GENERATION_FAILED'
 where id = 'a0000000-0000-4000-8000-0000000bb004';
update public.visual_bible_runs set credits_refunded = true where id = 'a0000000-0000-4000-8000-0000000bb004';
insert into public.visual_bible_runs
  (id, user_id, story_id, request_id, kind, story_version_id, credits_charged, provider, model, prompt_version,
   schema_version)
values ('a0000000-0000-4000-8000-0000000bb005', 'a1a1a1a1-0000-4000-8000-000000000001',
        'a0000000-0000-4000-8000-0000000bb503', gen_random_uuid(), 'cast_looks', 'a0000000-0000-4000-8000-0000000bb513',
        10, 'anthropic', 'm', 'v1', 'v1');
select public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'visual_bible:a0000000-0000-4000-8000-0000000bb005') \g /dev/null
update public.visual_bible_runs set status = 'completed', result = '{"characters": [], "skipped": []}'
 where id = 'a0000000-0000-4000-8000-0000000bb005';

do $$
declare
  r record;
  today date := (now() at time zone 'utc')::date;
begin
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.visual_bible = 2, format('Alice: the interrupted run and the pending refund (vb01, vb03), got %s', r.visual_bible);
  assert r.analyses = 2 and r.stories = 2 and r.episodes = 1 and r.media = 0, 'the other tools'' counts are unchanged';
  assert r.oldest_at <= now() - interval '29 minutes', 'still ordered by Alice''s oldest run (the 30-minute story)';
  -- A later cutoff makes the 1-minute-old run stale too (the text tools' rule).
  select * into r from public.ops_unsettled_users(now() - interval '30 seconds', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.visual_bible = 3, format('with a later cutoff, got %s', r.visual_bible);

  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'c3c3c3c3-0000-4000-8000-000000000003';
  assert r.visual_bible = 1 and r.media = 1 and r.analyses = 0 and r.stories = 0 and r.episodes = 0,
    'Carol''s failed run still needs its flag settled (nothing was charged)';
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
  assert r.visual_bible = 0, 'Bob has no visual-bible runs';
  assert (select count(*) from public.ops_unsettled_users(now() - interval '6 minutes', 50)) = 3, 'Alice, Bob and Carol';
  assert (select count(*) from public.ops_unsettled_users(null, 50)) = 0, 'still: no cutoff, no users';

  -- ops_unsettled_runs: the interrupted run and both pending refunds, with ledger state.
  assert (select count(*) from public.ops_unsettled_runs where tool = 'visual_bible') = 3,
    format('3 visual-bible runs to settle, got %s', (select count(*) from public.ops_unsettled_runs where tool = 'visual_bible'));
  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-0000000bb001';
  assert r.tool = 'visual_bible' and r.kind = 'cast_looks' and r.problem = 'interrupted' and r.status = 'processing'
         and r.credits_charged = 10 and r.credit_reference = 'visual_bible:a0000000-0000-4000-8000-0000000bb001'
         and r.charged_in_ledger and not r.refunded_in_ledger, 'an interrupted, charged cast draft';
  select * into r from public.ops_unsettled_runs where run_id = 'a0000000-0000-4000-8000-0000000bb003';
  assert r.problem = 'refund_pending' and r.error_code = 'GENERATION_FAILED' and r.charged_in_ledger
         and not r.refunded_in_ledger;
  select * into r from public.ops_unsettled_runs where run_id = 'c0000000-0000-4000-8000-0000000bb006';
  assert r.problem = 'refund_pending' and r.error_code = 'REFUSED' and not r.charged_in_ledger
         and r.user_id = 'c3c3c3c3-0000-4000-8000-000000000003';
  assert not exists (select 1 from public.ops_unsettled_runs where run_id in (
    'a0000000-0000-4000-8000-0000000bb002', 'a0000000-0000-4000-8000-0000000bb004',
    'a0000000-0000-4000-8000-0000000bb005')), 'running, refunded and completed runs are not shown';
  assert (select count(*) from public.ops_unsettled_runs where tool <> 'visual_bible') = 6,
    'the other tools'' rows are unchanged';

  -- ops_ai_failures_daily: per day, tool and error code.
  select * into r from public.ops_ai_failures_daily
   where day = today and tool = 'visual_bible' and error_code = 'GENERATION_FAILED';
  assert r.failures = 2 and r.refunded = 1 and r.credits_charged = 20, 'two failed drafts today, one refunded';
  select * into r from public.ops_ai_failures_daily where day = today and tool = 'visual_bible' and error_code = 'REFUSED';
  assert r.failures = 1 and r.refunded = 0 and r.credits_charged = 10;
  select * into r from public.ops_ai_failures_daily where day = today and tool = 'analyzer' and error_code = 'TIMEOUT';
  assert r.failures = 2 and r.refunded = 1 and r.credits_charged = 10, 'the other tools'' rows are unchanged';

  -- Settling them takes them off the list (the visual-bible service's settleUnfinished).
  update public.visual_bible_runs set status = 'failed', error_code = 'INTERRUPTED'
   where id = 'a0000000-0000-4000-8000-0000000bb001';
  update public.visual_bible_runs set credits_refunded = true
   where id in ('a0000000-0000-4000-8000-0000000bb001', 'a0000000-0000-4000-8000-0000000bb003');
  select * into r from public.ops_unsettled_users(now() - interval '6 minutes', 50)
   where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert r.visual_bible = 0, format('settled runs are no longer listed, got %s', r.visual_bible);
  raise notice 'PASS ops_unsettled_users, ops_unsettled_runs and ops_ai_failures_daily cover visual-bible runs';
end $$;

-- ------------------------------------------------------------ Server-only access
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
declare v text;
begin
  foreach v in array array['ops_unsettled_runs', 'ops_webhook_failures', 'ops_ai_failures_daily',
                          'ops_media_stalled', 'ops_media_costs_daily', 'ops_media_job_costs'] loop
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
  foreach v in array array['ops_unsettled_runs', 'ops_webhook_failures', 'ops_ai_failures_daily',
                          'ops_media_stalled', 'ops_media_costs_daily', 'ops_media_job_costs'] loop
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
  foreach v in array array['ops_unsettled_runs', 'ops_webhook_failures', 'ops_ai_failures_daily',
                          'ops_media_stalled', 'ops_media_costs_daily', 'ops_media_job_costs'] loop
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
  -- Re-created with the media column, then the visual_bible column: same
  -- arguments and defaults, same output otherwise.
  assert pg_get_function_arguments('public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid)'::regprocedure)
         = 'p_stale_before timestamp with time zone, p_limit integer DEFAULT 50, p_after_oldest timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_user uuid DEFAULT NULL::uuid',
    'same arguments and defaults';
  assert pg_get_function_result('public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid)'::regprocedure)
         = 'TABLE(user_id uuid, analyses integer, stories integer, episodes integer, visual_bible integer, media integer, oldest_at timestamp with time zone)',
    'returns the per-tool counts with visual_bible and media';
  assert obj_description('public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid)'::regprocedure, 'pg_proc')
         like 'Service-only:%', 'keeps its comment';
  raise notice 'PASS ops objects are service-only';
end $$;

rollback;
