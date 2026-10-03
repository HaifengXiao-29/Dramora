-- Billing schema tests: webhook claim protocol, subscription upsert guards,
-- constraints and RLS. Runs in a rolled-back transaction. Concurrent claims
-- are tested in scripts/db/billing-concurrency.sh.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

set local role service_role;

-- ------------------------------------------------------------ Customers
insert into public.stripe_customers (user_id, stripe_customer_id) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'cus_Alice1'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'cus_Bob1');

do $$
begin
  begin
    insert into public.stripe_customers (user_id, stripe_customer_id)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'cus_Alice2');
    raise exception 'FAIL: second customer for one user';
  exception when unique_violation then null;
  end;
  begin
    insert into public.stripe_customers (user_id, stripe_customer_id)
    values ('b2b2b2b2-0000-4000-8000-000000000002', 'cus_Alice1');
    raise exception 'FAIL: one customer mapped to two users';
  exception when unique_violation then null;
  end;
  -- First insert wins (the app uses ON CONFLICT DO NOTHING).
  insert into public.stripe_customers (user_id, stripe_customer_id)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'cus_AliceRace')
  on conflict (user_id) do nothing;
  assert (select stripe_customer_id from public.stripe_customers
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 'cus_Alice1',
    'existing mapping is kept';
  raise notice 'PASS one Stripe customer per user, one user per customer';
end $$;

-- -------------------------------------------------------- Webhook claims
do $$
begin
  assert public.claim_stripe_event('evt_1', 'invoice.paid') = 'claimed', 'first claim';
  assert public.claim_stripe_event('evt_1', 'invoice.paid') = 'in_progress', 'claim while processing';

  perform public.complete_stripe_event('evt_1', 'monthly credits granted');
  assert public.claim_stripe_event('evt_1', 'invoice.paid') = 'already_processed', 'claim after processed';
  assert (select status from public.stripe_webhook_events where stripe_event_id = 'evt_1') = 'processed';
  assert (select attempts from public.stripe_webhook_events where stripe_event_id = 'evt_1') = 1,
    'duplicates do not count as attempts';
  raise notice 'PASS claim → in progress → processed → duplicate';
end $$;

do $$
begin
  assert public.claim_stripe_event('evt_2', 'invoice.paid') = 'claimed';
  perform public.fail_stripe_event('evt_2', 'UnknownPriceError: price_x');
  assert (select status from public.stripe_webhook_events where stripe_event_id = 'evt_2') = 'failed';
  assert (select error_message from public.stripe_webhook_events where stripe_event_id = 'evt_2') like 'UnknownPriceError%';

  assert public.claim_stripe_event('evt_2', 'invoice.paid') = 'claimed', 'failed events can be retried';
  assert (select attempts from public.stripe_webhook_events where stripe_event_id = 'evt_2') = 2;
  assert (select error_message from public.stripe_webhook_events where stripe_event_id = 'evt_2') is null;

  perform public.complete_stripe_event('evt_2', null);
  perform public.fail_stripe_event('evt_2', 'late failure');
  assert (select status from public.stripe_webhook_events where stripe_event_id = 'evt_2') = 'processed',
    'a processed event can never be marked failed';
  raise notice 'PASS failed events are retryable; processed events are final';
end $$;

do $$
begin
  assert public.claim_stripe_event('evt_3', 'customer.subscription.updated') = 'claimed';
  -- Simulate a crashed worker: the lease expires.
  reset role;
  update public.stripe_webhook_events set locked_at = now() - interval '10 minutes'
  where stripe_event_id = 'evt_3';
  set local role service_role;
  assert public.claim_stripe_event('evt_3', 'customer.subscription.updated') = 'claimed',
    'an abandoned claim can be taken over after the lease';
  raise notice 'PASS abandoned claims are recovered after the lease expires';
end $$;

-- ------------------------------------------------- Subscription upserts
do $$
declare r record;
begin
  select * into r from public.upsert_subscription(
    p_user_id => 'a1a1a1a1-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_Alice1',
    p_stripe_subscription_id => 'sub_A1', p_status => 'active', p_cancel_at_period_end => false,
    p_stripe_synced_at => '2026-10-01T10:00:00Z', p_stripe_price_id => 'price_creator',
    p_plan_key => 'creator', p_current_period_start => '2026-10-01T00:00:00Z',
    p_current_period_end => '2026-11-01T00:00:00Z');
  assert r.written and r.status = 'active' and r.plan_key = 'creator', 'insert';

  -- A newer snapshot updates (and clears optional fields when omitted).
  select * into r from public.upsert_subscription(
    p_user_id => 'a1a1a1a1-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_Alice1',
    p_stripe_subscription_id => 'sub_A1', p_status => 'past_due', p_cancel_at_period_end => true,
    p_stripe_synced_at => '2026-10-01T11:00:00Z', p_stripe_price_id => 'price_creator',
    p_plan_key => 'creator');
  assert r.written and r.status = 'past_due', 'newer snapshot applied';
  assert (select current_period_end from public.subscriptions where stripe_subscription_id = 'sub_A1') is null;

  -- An older snapshot (fetched earlier, written later) is ignored.
  select * into r from public.upsert_subscription(
    p_user_id => 'a1a1a1a1-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_Alice1',
    p_stripe_subscription_id => 'sub_A1', p_status => 'active', p_cancel_at_period_end => false,
    p_stripe_synced_at => '2026-10-01T10:30:00Z', p_plan_key => 'creator');
  assert not r.written and r.status = 'past_due', 'stale snapshot must not overwrite newer state';

  -- A subscription can never move to another user.
  select * into r from public.upsert_subscription(
    p_user_id => 'b2b2b2b2-0000-4000-8000-000000000002', p_stripe_customer_id => 'cus_Bob1',
    p_stripe_subscription_id => 'sub_A1', p_status => 'active', p_cancel_at_period_end => false,
    p_stripe_synced_at => '2026-10-01T12:00:00Z', p_plan_key => 'studio');
  assert not r.written, 'subscription ownership is immutable';
  assert (select user_id from public.subscriptions where stripe_subscription_id = 'sub_A1')
         = 'a1a1a1a1-0000-4000-8000-000000000001';
  raise notice 'PASS upserts apply newer state only and never change ownership';
end $$;

do $$
begin
  begin
    perform public.upsert_subscription(
      p_user_id => 'a1a1a1a1-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_Alice1',
      p_stripe_subscription_id => 'sub_A2', p_status => 'super_active', p_cancel_at_period_end => false,
      p_stripe_synced_at => now());
    raise exception 'FAIL: invented status accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.upsert_subscription(
      p_user_id => 'a1a1a1a1-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_Alice1',
      p_stripe_subscription_id => 'sub_A3', p_status => 'active', p_cancel_at_period_end => false,
      p_stripe_synced_at => now(), p_plan_key => 'enterprise');
    raise exception 'FAIL: unknown plan accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.stripe_webhook_events (stripe_event_id, event_type) values ('not-an-event', 'x');
    raise exception 'FAIL: malformed event id accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS only Stripe statuses, known plans and valid ids are stored';
end $$;

select 1 from public.upsert_subscription(
  p_user_id => 'b2b2b2b2-0000-4000-8000-000000000002', p_stripe_customer_id => 'cus_Bob1',
  p_stripe_subscription_id => 'sub_B1', p_status => 'active', p_cancel_at_period_end => false,
  p_stripe_synced_at => now(), p_plan_key => 'studio') \g /dev/null


-- ---------------------------------------------------------- Rate limits
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
begin
  -- Cooldown
  assert public.begin_billing_operation(alice, 'refresh', 30), 'first operation starts';
  assert not public.begin_billing_operation(alice, 'refresh', 30), 'second within the cooldown is refused';
  assert public.begin_billing_operation(alice, 'portal', 30), 'operations have separate cooldowns';
  assert public.begin_billing_operation(alice, 'refresh', 0), 'an elapsed cooldown can start again';
  -- Lock: held until ended, regardless of cooldown
  assert public.begin_billing_operation(alice, 'subscription', 0, 180), 'locked operation starts';
  assert not public.begin_billing_operation(alice, 'subscription', 0, 180), 'refused while locked';
  perform public.end_billing_operation(alice, 'subscription');
  assert public.begin_billing_operation(alice, 'subscription', 0, 180), 'starts again once ended';
  update public.billing_rate_limits set locked_until = now() - interval '1 second'
  where user_id = alice and action = 'subscription';
  assert public.begin_billing_operation(alice, 'subscription', 0, 180), 'an expired lease can be taken over';
  begin
    perform public.begin_billing_operation(alice, 'not_an_action', 30);
    raise exception 'FAIL: unknown operation accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS operation limits: one per cooldown; locks exclude overlaps and expire';
end $$;

-- ------------------------------------------------------------ RLS: Alice
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  assert (select count(*) from public.subscriptions) = 1, 'Alice sees only her subscription';
  assert (select plan_key from public.subscriptions) = 'creator';
  assert not exists (select 1 from public.subscriptions where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'Alice cannot see Bob''s subscription';
  begin
    perform stripe_subscription_id from public.subscriptions;
    raise exception 'FAIL: user read Stripe subscription ids';
  exception when insufficient_privilege then null;
  end;
  begin
    perform stripe_customer_id from public.subscriptions;
    raise exception 'FAIL: user read Stripe customer ids';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users read only their own subscription, without Stripe ids';
end $$;

do $$
begin
  begin
    update public.subscriptions set plan_key = 'studio', status = 'active';
    raise exception 'FAIL: user changed their plan/status';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, stripe_synced_at)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'cus_Fake', 'sub_Fake', 'active', now());
    raise exception 'FAIL: user inserted a fake subscription';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.subscriptions;
    raise exception 'FAIL: user deleted subscriptions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.stripe_customers;
    raise exception 'FAIL: user read customer mappings';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.stripe_customers set stripe_customer_id = 'cus_Hijack';
    raise exception 'FAIL: user changed a customer mapping';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.stripe_webhook_events (stripe_event_id, event_type) values ('evt_Fake', 'invoice.paid');
    raise exception 'FAIL: user inserted a webhook event';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.stripe_webhook_events;
    raise exception 'FAIL: user read webhook events';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot write subscriptions, customers or webhook events';
end $$;

do $$
begin
  begin
    perform public.claim_stripe_event('evt_UserClaim', 'invoice.paid');
    raise exception 'FAIL: user claimed a webhook event';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.complete_stripe_event('evt_1', 'x');
    raise exception 'FAIL: user completed a webhook event';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.upsert_subscription(
      p_user_id => 'a1a1a1a1-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_Alice1',
      p_stripe_subscription_id => 'sub_Free', p_status => 'active', p_cancel_at_period_end => false,
      p_stripe_synced_at => now(), p_plan_key => 'studio');
    raise exception 'FAIL: user upserted a subscription';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.begin_billing_operation('a1a1a1a1-0000-4000-8000-000000000001', 'refresh', 0);
    raise exception 'FAIL: user reset their own rate limit';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.end_billing_operation('a1a1a1a1-0000-4000-8000-000000000001', 'subscription');
    raise exception 'FAIL: user released an operation lock';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.billing_rate_limits;
    raise exception 'FAIL: user read rate limits';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot call billing functions';
end $$;

-- -------------------------------------------------------------- RLS: anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform 1 from public.subscriptions;
    raise exception 'FAIL: anon read subscriptions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.claim_stripe_event('evt_Anon', 'invoice.paid');
    raise exception 'FAIL: anon claimed a webhook event';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to billing';
end $$;

-- ------------------------------------------------------ Account deletion
reset role;
delete from auth.users where id = 'b2b2b2b2-0000-4000-8000-000000000002';
do $$
begin
  assert not exists (select 1 from public.subscriptions where user_id = 'b2b2b2b2-0000-4000-8000-000000000002');
  assert not exists (select 1 from public.stripe_customers where user_id = 'b2b2b2b2-0000-4000-8000-000000000002');
  assert not exists (select 1 from public.billing_rate_limits where user_id = 'b2b2b2b2-0000-4000-8000-000000000002');
  raise notice 'PASS deleting a user removes their billing records';
end $$;

rollback;
