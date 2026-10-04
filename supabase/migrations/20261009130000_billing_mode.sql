-- =============================================================================
-- Milestone 9 — Stripe test/live mode on stored billing state
--
-- Every Stripe object lives in exactly one mode. A database that recorded
-- test-mode customers and subscriptions and is later used with live keys (or
-- the reverse) must not treat them as current: the stored customer id does not
-- exist for the other mode's key, and a test subscription that is still
-- "active" would never receive a live "deleted" webhook.
--
--   stripe_customers.livemode  mode of the mapped Stripe customer
--   subscriptions.livemode     mode of the synchronized subscription
--
-- null = recorded before this migration (mode unknown). Nothing is
-- backfilled; the app treats those rows as before (as current) and records
-- the mode the next time it syncs them. Adding a nullable column without a
-- default is a metadata-only change: safe on tables that already hold data.
--
-- The billing service (lib/billing/service.ts) ignores rows of the other mode,
-- replaces a customer mapping of the other mode at checkout, and webhook
-- events whose livemode differs from the configured key are acknowledged
-- without being processed (lib/billing/webhooks.ts).
--
-- Writes happen only through the service-role functions below.
-- =============================================================================

alter table public.stripe_customers add column if not exists livemode boolean;
alter table public.subscriptions add column if not exists livemode boolean;

comment on column public.stripe_customers.livemode is
  'Stripe mode of the mapped customer (true = live). Null: recorded before modes were tracked.';
comment on column public.subscriptions.livemode is
  'Stripe mode of the subscription (true = live). Null: recorded before modes were tracked.';

-- Not a Stripe identifier: lets the user's own RLS read (lib/db/billing.ts)
-- skip subscriptions of the other mode.
grant select (livemode) on table public.subscriptions to authenticated;


-- -----------------------------------------------------------------------------
-- A recorded mode never changes: Stripe objects can't move between modes.
-- The only exception is a customer mapping replaced by save_stripe_customer
-- (a new customer id, with that customer's mode).
-- -----------------------------------------------------------------------------

create or replace function public.billing_livemode_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.livemode is not null and new.livemode is distinct from old.livemode then
    if tg_table_name = 'stripe_customers' and new.stripe_customer_id is distinct from old.stripe_customer_id then
      return new;
    end if;
    raise exception 'The Stripe mode of % % cannot change', tg_table_name, old.id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists stripe_customers_livemode_guard on public.stripe_customers;
create trigger stripe_customers_livemode_guard
  before update on public.stripe_customers
  for each row execute function public.billing_livemode_guard();

drop trigger if exists subscriptions_livemode_guard on public.subscriptions;
create trigger subscriptions_livemode_guard
  before update on public.subscriptions
  for each row execute function public.billing_livemode_guard();


-- -----------------------------------------------------------------------------
-- save_stripe_customer (service_role only)
--
-- Records a newly created Stripe customer for a user:
--   'inserted'  the user had no mapping
--   'replaced'  the user's mapping belonged to the OTHER mode: it now points
--               at the new customer. The old customer's subscriptions stay as
--               history, marked with the old mode (they no longer block or
--               show in this mode).
--   'kept'      the user already has a mapping in this mode, or one of
--               unknown mode: first insert wins (the caller re-reads it and
--               discards its own customer).
-- Concurrent calls for one user are serialized by the row lock. A replaced
-- customer is never deleted in Stripe (it belongs to the other mode, which
-- this deployment's key cannot reach).
-- -----------------------------------------------------------------------------

create or replace function public.save_stripe_customer(
  p_user_id            uuid,
  p_stripe_customer_id text,
  p_livemode           boolean
)
returns table (outcome text, previous_customer_id text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous public.stripe_customers%rowtype;
begin
  if p_livemode is null then
    raise exception 'p_livemode is required' using errcode = 'null_value_not_allowed';
  end if;

  begin
    insert into public.stripe_customers (user_id, stripe_customer_id, livemode)
    values (p_user_id, p_stripe_customer_id, p_livemode)
    on conflict (user_id) do nothing;

    if found then
      return query select 'inserted'::text, null::text;
      return;
    end if;
  exception when unique_violation then
    -- ON CONFLICT (user_id) arbitrates only on user_id: a concurrent call that
    -- recorded the same customer id (shared idempotency key) raises on the
    -- stripe_customer_id index instead. A mapping exists either way.
    null;
  end;

  select * into v_previous
  from public.stripe_customers c
  where c.user_id = p_user_id
  for update;

  if not found or v_previous.livemode is distinct from (not p_livemode) then
    return query select 'kept'::text, null::text;
    return;
  end if;

  update public.stripe_customers
  set stripe_customer_id = p_stripe_customer_id, livemode = p_livemode
  where user_id = p_user_id;

  update public.subscriptions s
  set livemode = v_previous.livemode
  where s.user_id = p_user_id
    and s.stripe_customer_id = v_previous.stripe_customer_id
    and s.livemode is null;

  return query select 'replaced'::text, v_previous.stripe_customer_id;
end;
$$;


-- -----------------------------------------------------------------------------
-- set_subscription_livemode (service_role only)
--
-- Called after every upsert_subscription (whose signature stays unchanged)
-- with the mode Stripe reported for the subscription. A subscription and its
-- customer are always in the same mode, so this also records the mode of the
-- customer's mapping and of the customer's other subscriptions where it is
-- still unknown. A conflicting mode is a data error and raises (the webhook is
-- retried and investigated).
-- -----------------------------------------------------------------------------

create or replace function public.set_subscription_livemode(
  p_stripe_subscription_id text,
  p_livemode               boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_livemode is null then
    raise exception 'p_livemode is required' using errcode = 'null_value_not_allowed';
  end if;

  if exists (
    select 1 from public.subscriptions s
    where s.stripe_subscription_id = p_stripe_subscription_id and s.livemode = (not p_livemode)
  ) then
    raise exception 'Subscription % is recorded in the other Stripe mode', p_stripe_subscription_id
      using errcode = 'check_violation';
  end if;

  update public.subscriptions s
  set livemode = p_livemode
  where s.stripe_customer_id = (
          select x.stripe_customer_id from public.subscriptions x
          where x.stripe_subscription_id = p_stripe_subscription_id
        )
    and s.livemode is null;

  update public.stripe_customers c
  set livemode = p_livemode
  from public.subscriptions s
  where s.stripe_subscription_id = p_stripe_subscription_id
    and c.user_id = s.user_id
    and c.stripe_customer_id = s.stripe_customer_id
    and c.livemode is null;
end;
$$;


-- -----------------------------------------------------------------------------
-- Privileges: trusted server code only.
-- -----------------------------------------------------------------------------

revoke all on function public.billing_livemode_guard() from public, anon, authenticated;
revoke all on function public.save_stripe_customer(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.set_subscription_livemode(text, boolean) from public, anon, authenticated;

grant execute on function public.save_stripe_customer(uuid, text, boolean) to service_role;
grant execute on function public.set_subscription_livemode(text, boolean) to service_role;
