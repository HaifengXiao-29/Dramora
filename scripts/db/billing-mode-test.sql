-- Billing mode tests (migrations 20261009130000_billing_mode and
-- 20261009131000_billing_mode_conflict): Stripe test/live mode recorded on
-- stripe_customers and subscriptions, customer replacement across modes (a
-- test key never replaces a live mapping; a live key replaces a test mapping
-- only when nothing is running), mode guard and privileges. Runs in a
-- rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('c3c3c3c3-0000-4000-8000-000000000001', 'carol@example.test'),
  ('d4d4d4d4-0000-4000-8000-000000000002', 'dave@example.test'),
  ('e5e5e5e5-0000-4000-8000-000000000003', 'erin@example.test'),
  ('f6f6f6f6-0000-4000-8000-000000000004', 'frank@example.test'),
  ('a7a7a7a7-0000-4000-8000-000000000005', 'gina@example.test');

set local role service_role;

-- ------------------------------------------------------------ Columns
do $$
begin
  assert (select is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'stripe_customers' and column_name = 'livemode') = 'YES';
  assert (select is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'subscriptions' and column_name = 'livemode') = 'YES';

  -- Rows written the pre-migration way (no mode) keep working: mode unknown.
  insert into public.stripe_customers (user_id, stripe_customer_id)
  values ('e5e5e5e5-0000-4000-8000-000000000003', 'cus_ErinLegacy');
  perform public.upsert_subscription(
    p_user_id => 'e5e5e5e5-0000-4000-8000-000000000003', p_stripe_customer_id => 'cus_ErinLegacy',
    p_stripe_subscription_id => 'sub_ErinLegacy', p_status => 'active', p_cancel_at_period_end => false,
    p_stripe_synced_at => now() - interval '1 hour', p_plan_key => 'pro');
  assert (select livemode from public.stripe_customers where stripe_customer_id = 'cus_ErinLegacy') is null;
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_ErinLegacy') is null;
  raise notice 'PASS livemode is nullable; rows without a mode are unchanged (unknown mode)';
end $$;

-- ------------------------------------------------- save_stripe_customer
do $$
declare
  r record;
begin
  select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolTest', false);
  assert r.outcome = 'inserted' and r.previous_customer_id is null, 'first mapping is inserted';
  assert (select livemode from public.stripe_customers where user_id = 'c3c3c3c3-0000-4000-8000-000000000001') = false;

  -- Same mode: first insert wins (a racing duplicate customer is discarded by the app).
  select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolTestDup', false);
  assert r.outcome = 'kept', 'same-mode duplicate is not mapped';
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'c3c3c3c3-0000-4000-8000-000000000001') = 'cus_CarolTest';

  -- Same customer id again (shared idempotency key): kept, no error.
  select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolTest', false);
  assert r.outcome = 'kept';

  -- Unknown mode (recorded before modes were tracked): kept, never replaced.
  select * into r from public.save_stripe_customer('e5e5e5e5-0000-4000-8000-000000000003', 'cus_ErinLive', true);
  assert r.outcome = 'kept', 'a mapping of unknown mode is kept';
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'e5e5e5e5-0000-4000-8000-000000000003') = 'cus_ErinLegacy';
  assert (select livemode from public.stripe_customers
          where user_id = 'e5e5e5e5-0000-4000-8000-000000000003') is null;

  -- A customer id mapped to another user is never mapped twice.
  select * into r from public.save_stripe_customer('d4d4d4d4-0000-4000-8000-000000000002', 'cus_CarolTest', false);
  assert r.outcome = 'kept';
  assert not exists (select 1 from public.stripe_customers where user_id = 'd4d4d4d4-0000-4000-8000-000000000002'),
    'no mapping for the other user';

  begin
    perform public.save_stripe_customer('d4d4d4d4-0000-4000-8000-000000000002', 'cus_DaveX', null);
    raise exception 'FAIL: saved a customer without a mode';
  exception when null_value_not_allowed then null;
  end;
  raise notice 'PASS save_stripe_customer: inserted / kept (same mode, same id, unknown mode, other user''s id)';
end $$;

do $$
declare
  r record;
  v_status text;
begin
  -- Carol's test-mode subscriptions: one recorded with its mode, one older without.
  perform public.upsert_subscription(
    p_user_id => 'c3c3c3c3-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_CarolTest',
    p_stripe_subscription_id => 'sub_CarolTest', p_status => 'active', p_cancel_at_period_end => false,
    p_stripe_synced_at => now(), p_plan_key => 'creator');
  perform public.set_subscription_livemode('sub_CarolTest', false);
  insert into public.subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, stripe_synced_at)
  values ('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolTest', 'sub_CarolTestOld', 'canceled', now());

  -- The deployment now uses live keys. The test customer still has a running
  -- subscription: it is not replaced, nothing changes.
  select * into r from public.stripe_customer_mode_conflict('c3c3c3c3-0000-4000-8000-000000000001', true);
  assert r.reason = 'blocking_subscription' and r.mapped_customer_id = 'cus_CarolTest' and r.mapped_livemode = false,
    'a running test subscription is a conflict for a live key';
  select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolLive', true);
  assert r.outcome = 'conflict' and r.previous_customer_id = 'cus_CarolTest',
    'a test mapping with a running subscription is not replaced';
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'c3c3c3c3-0000-4000-8000-000000000001') = 'cus_CarolTest';
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_CarolTest') = false;
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_CarolTestOld') is null,
    'a refused replacement marks nothing';

  -- Every blocking status blocks; ended or never-started ones don't.
  for v_status in select unnest(array['trialing', 'past_due', 'unpaid', 'paused']) loop
    perform public.upsert_subscription(
      p_user_id => 'c3c3c3c3-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_CarolTest',
      p_stripe_subscription_id => 'sub_CarolTest', p_status => v_status, p_cancel_at_period_end => false,
      p_stripe_synced_at => clock_timestamp(), p_plan_key => 'creator');
    select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolLive', true);
    assert r.outcome = 'conflict', format('status %s blocks the replacement', v_status);
  end loop;
  for v_status in select unnest(array['incomplete', 'incomplete_expired']) loop
    perform public.upsert_subscription(
      p_user_id => 'c3c3c3c3-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_CarolTest',
      p_stripe_subscription_id => 'sub_CarolTest', p_status => v_status, p_cancel_at_period_end => false,
      p_stripe_synced_at => clock_timestamp(), p_plan_key => 'creator');
    assert not exists (select 1 from public.stripe_customer_mode_conflict('c3c3c3c3-0000-4000-8000-000000000001', true)),
      format('status %s does not block the replacement', v_status);
  end loop;

  -- Once the test subscription has ended, the live customer replaces the mapping.
  perform public.upsert_subscription(
    p_user_id => 'c3c3c3c3-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_CarolTest',
    p_stripe_subscription_id => 'sub_CarolTest', p_status => 'canceled', p_cancel_at_period_end => false,
    p_stripe_synced_at => clock_timestamp(), p_plan_key => 'creator');
  select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolLive', true);
  assert r.outcome = 'replaced', 'a test mapping with nothing running is replaced by a live customer';
  assert r.previous_customer_id = 'cus_CarolTest';
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'c3c3c3c3-0000-4000-8000-000000000001') = 'cus_CarolLive';
  assert (select livemode from public.stripe_customers
          where user_id = 'c3c3c3c3-0000-4000-8000-000000000001') = true;

  -- History stays, marked with the old mode (it no longer blocks or shows in live mode).
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_CarolTest') = false;
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_CarolTestOld') = false;
  assert (select status from public.subscriptions where stripe_subscription_id = 'sub_CarolTest') = 'canceled',
    'Stripe state is not rewritten';

  -- Then live is the current mode: a further live customer is surplus.
  select * into r from public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolLive2', true);
  assert r.outcome = 'kept';
  raise notice 'PASS a live key replaces a test mapping only when nothing runs on it, and marks its history';
end $$;

do $$
declare
  r record;
begin
  -- Frank pays in live mode. A test-key deployment sharing this database
  -- (e.g. a Preview) must never take his customer over.
  select * into r from public.save_stripe_customer('f6f6f6f6-0000-4000-8000-000000000004', 'cus_FrankLive', true);
  assert r.outcome = 'inserted';
  perform public.upsert_subscription(
    p_user_id => 'f6f6f6f6-0000-4000-8000-000000000004', p_stripe_customer_id => 'cus_FrankLive',
    p_stripe_subscription_id => 'sub_FrankLive', p_status => 'active', p_cancel_at_period_end => false,
    p_stripe_synced_at => now(), p_plan_key => 'pro');
  perform public.set_subscription_livemode('sub_FrankLive', true);

  select * into r from public.stripe_customer_mode_conflict('f6f6f6f6-0000-4000-8000-000000000004', false);
  assert r.reason = 'live_customer' and r.mapped_customer_id = 'cus_FrankLive' and r.mapped_livemode = true;
  select * into r from public.save_stripe_customer('f6f6f6f6-0000-4000-8000-000000000004', 'cus_FrankTest', false);
  assert r.outcome = 'conflict' and r.previous_customer_id = 'cus_FrankLive', 'a test key never replaces a live mapping';
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'f6f6f6f6-0000-4000-8000-000000000004') = 'cus_FrankLive';
  assert (select livemode from public.stripe_customers
          where user_id = 'f6f6f6f6-0000-4000-8000-000000000004') = true;
  assert not exists (select 1 from public.stripe_customers where stripe_customer_id = 'cus_FrankTest');

  -- Not even once the live subscription has ended.
  perform public.upsert_subscription(
    p_user_id => 'f6f6f6f6-0000-4000-8000-000000000004', p_stripe_customer_id => 'cus_FrankLive',
    p_stripe_subscription_id => 'sub_FrankLive', p_status => 'canceled', p_cancel_at_period_end => false,
    p_stripe_synced_at => clock_timestamp(), p_plan_key => 'pro');
  select * into r from public.save_stripe_customer('f6f6f6f6-0000-4000-8000-000000000004', 'cus_FrankTest', false);
  assert r.outcome = 'conflict', 'a live mapping without a running subscription is not replaced either';
  -- The live key itself still finds nothing to refuse.
  assert not exists (select 1 from public.stripe_customer_mode_conflict('f6f6f6f6-0000-4000-8000-000000000004', true));

  -- A live mapping without any subscription is protected too.
  select * into r from public.save_stripe_customer('a7a7a7a7-0000-4000-8000-000000000005', 'cus_GinaLive', true);
  assert r.outcome = 'inserted';
  select * into r from public.save_stripe_customer('a7a7a7a7-0000-4000-8000-000000000005', 'cus_GinaTest', false);
  assert r.outcome = 'conflict';
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'a7a7a7a7-0000-4000-8000-000000000005') = 'cus_GinaLive';

  -- Nothing to refuse without a mapping, for the same mode or one of unknown mode.
  assert not exists (select 1 from public.stripe_customer_mode_conflict('d4d4d4d4-0000-4000-8000-000000000002', false));
  assert not exists (select 1 from public.stripe_customer_mode_conflict('a7a7a7a7-0000-4000-8000-000000000005', true));
  assert not exists (select 1 from public.stripe_customer_mode_conflict('e5e5e5e5-0000-4000-8000-000000000003', false));
  assert not exists (select 1 from public.stripe_customer_mode_conflict('e5e5e5e5-0000-4000-8000-000000000003', true));
  begin
    perform public.stripe_customer_mode_conflict('a7a7a7a7-0000-4000-8000-000000000005', null);
    raise exception 'FAIL: checked a conflict without a mode';
  exception when null_value_not_allowed then null;
  end;
  raise notice 'PASS a test key never replaces a live customer mapping (with or without subscriptions)';
end $$;

-- -------------------------------------------- set_subscription_livemode
do $$
begin
  -- Erin's legacy rows learn their mode from a sync: the subscription, its
  -- customer mapping and the customer's other subscriptions of unknown mode.
  insert into public.subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, stripe_synced_at)
  values ('e5e5e5e5-0000-4000-8000-000000000003', 'cus_ErinLegacy', 'sub_ErinLegacyOld', 'canceled', now()),
         ('e5e5e5e5-0000-4000-8000-000000000003', 'cus_ErinOther', 'sub_ErinOtherCustomer', 'canceled', now());
  perform public.set_subscription_livemode('sub_ErinLegacy', true);
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_ErinLegacy') = true;
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_ErinLegacyOld') = true,
    'same customer => same mode';
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_ErinOtherCustomer') is null,
    'another customer''s subscription is not touched';
  assert (select livemode from public.stripe_customers where stripe_customer_id = 'cus_ErinLegacy') = true;

  -- Idempotent; a recorded mode is never overwritten.
  perform public.set_subscription_livemode('sub_ErinLegacy', true);
  begin
    perform public.set_subscription_livemode('sub_ErinLegacy', false);
    raise exception 'FAIL: changed a recorded subscription mode';
  exception when check_violation then null;
  end;
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_ErinLegacy') = true;

  -- The customer's mode is set only when its mapping matches the subscription's customer.
  assert (select livemode from public.stripe_customers where stripe_customer_id = 'cus_CarolLive') = true;
  perform public.set_subscription_livemode('sub_DoesNotExist', true);

  begin
    perform public.set_subscription_livemode('sub_ErinLegacy', null);
    raise exception 'FAIL: recorded a null mode';
  exception when null_value_not_allowed then null;
  end;

  -- upsert_subscription (signature unchanged) keeps the recorded mode.
  perform public.upsert_subscription(
    p_user_id => 'e5e5e5e5-0000-4000-8000-000000000003', p_stripe_customer_id => 'cus_ErinLegacy',
    p_stripe_subscription_id => 'sub_ErinLegacy', p_status => 'past_due', p_cancel_at_period_end => false,
    p_stripe_synced_at => now(), p_plan_key => 'pro');
  assert (select status from public.subscriptions where stripe_subscription_id = 'sub_ErinLegacy') = 'past_due';
  assert (select livemode from public.subscriptions where stripe_subscription_id = 'sub_ErinLegacy') = true;
  raise notice 'PASS set_subscription_livemode records unknown modes only and rejects conflicts';
end $$;

-- ------------------------------------------------------------ Mode guard
do $$
begin
  begin
    update public.subscriptions set livemode = false where stripe_subscription_id = 'sub_ErinLegacy';
    raise exception 'FAIL: flipped a subscription''s mode';
  exception when check_violation then null;
  end;
  begin
    update public.subscriptions set livemode = null where stripe_subscription_id = 'sub_ErinLegacy';
    raise exception 'FAIL: erased a subscription''s mode';
  exception when check_violation then null;
  end;
  begin
    update public.stripe_customers set livemode = false where stripe_customer_id = 'cus_CarolLive';
    raise exception 'FAIL: flipped a customer mapping''s mode without replacing the customer';
  exception when check_violation then null;
  end;
  -- Unknown → known is allowed, and other columns still update.
  update public.subscriptions set livemode = false where stripe_subscription_id = 'sub_ErinOtherCustomer';
  update public.subscriptions set cancel_at_period_end = true where stripe_subscription_id = 'sub_ErinLegacy';
  raise notice 'PASS a recorded Stripe mode never changes';
end $$;

-- ------------------------------------------------------------ Privileges
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-000000000001","role":"authenticated"}', true) \g /dev/null
do $$
begin
  -- The user's RLS read can skip subscriptions of the other mode...
  assert (select count(*) from public.subscriptions where livemode = false) = 2, 'own rows only, mode readable';
  assert not exists (select 1 from public.subscriptions where user_id <> 'c3c3c3c3-0000-4000-8000-000000000001');
  -- ...but never change it, see customer mappings or call the functions.
  begin
    update public.subscriptions set livemode = true;
    raise exception 'FAIL: user changed a subscription mode';
  exception when insufficient_privilege then null;
  end;
  begin
    perform livemode from public.stripe_customers;
    raise exception 'FAIL: user read customer mappings';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_CarolHijack', false);
    raise exception 'FAIL: user replaced their customer mapping';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.set_subscription_livemode('sub_CarolTest', true);
    raise exception 'FAIL: user set a subscription mode';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.stripe_customer_mode_conflict('c3c3c3c3-0000-4000-8000-000000000001', true);
    raise exception 'FAIL: user read a customer mapping through the conflict check';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users can read their subscriptions'' mode but not change billing modes';
end $$;

reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform public.save_stripe_customer('c3c3c3c3-0000-4000-8000-000000000001', 'cus_AnonHijack', true);
    raise exception 'FAIL: anon saved a customer';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.set_subscription_livemode('sub_CarolTest', true);
    raise exception 'FAIL: anon set a subscription mode';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.stripe_customer_mode_conflict('c3c3c3c3-0000-4000-8000-000000000001', true);
    raise exception 'FAIL: anon called the conflict check';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role cannot call billing mode functions';
end $$;

rollback;
