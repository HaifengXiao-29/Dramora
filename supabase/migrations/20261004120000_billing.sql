-- =============================================================================
-- Milestone 4 — Stripe billing
--
-- Local, synchronized copy of Stripe state. Stripe is authoritative for
-- customers, subscriptions, prices, periods and payment state; these tables
-- let the app render billing without calling Stripe on every request.
--
--   stripe_customers       one Stripe customer per user (race-safe mapping)
--   subscriptions          synchronized subscription snapshots (history kept)
--   stripe_webhook_events  durable webhook log + processing claim/lease
--   billing_rate_limits    cooldowns + operation locks for user-triggered Stripe calls
--
-- Credits are NOT stored here: monthly grants go through the credit service
-- (lib/credits/service.ts → grant_credits) with deterministic references.
--
-- All writes are server-only (service_role through the functions below or
-- the billing service). Users can read only their own subscription rows.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- stripe_customers
-- -----------------------------------------------------------------------------

create table public.stripe_customers (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null unique references auth.users (id) on delete cascade,
  stripe_customer_id text not null unique check (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.stripe_customers is
  'Canonical Stripe customer per user. Unique on both sides; first insert wins.';

create trigger stripe_customers_set_updated_at
  before update on public.stripe_customers
  for each row execute function public.set_updated_at();

alter table public.stripe_customers enable row level security;
revoke all on table public.stripe_customers from anon, authenticated;
-- No policies and no grants: users never read or write customer mappings.


-- -----------------------------------------------------------------------------
-- subscriptions
-- -----------------------------------------------------------------------------

create table public.subscriptions (
  id                          uuid primary key default gen_random_uuid(),
  user_id                     uuid not null references auth.users (id) on delete cascade,
  stripe_customer_id          text not null,
  stripe_subscription_id      text not null unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  stripe_subscription_item_id text,
  stripe_price_id             text,
  -- Resolved server-side from the price; null when the price is unrecognized.
  plan_key                    text check (plan_key is null or plan_key in ('creator', 'pro', 'studio')),
  -- Exactly the statuses of Stripe API 2026-09-30 (Subscription.Status).
  status                      text not null check (status in (
                                'trialing', 'active', 'past_due', 'canceled', 'unpaid',
                                'incomplete', 'incomplete_expired', 'paused')),
  current_period_start        timestamptz,
  current_period_end          timestamptz,
  cancel_at_period_end        boolean not null default false,
  cancel_at                   timestamptz,
  canceled_at                 timestamptz,
  ended_at                    timestamptz,
  -- A scheduled plan change (e.g. a downgrade at period end), if any.
  scheduled_plan_key          text check (scheduled_plan_key is null or scheduled_plan_key in ('creator', 'pro', 'studio')),
  scheduled_change_at         timestamptz,
  -- When the snapshot was fetched from Stripe; older snapshots never overwrite newer ones.
  stripe_synced_at            timestamptz not null,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

comment on table public.subscriptions is
  'Synchronized Stripe subscription snapshots. Rows are kept after cancellation for history.';

create index subscriptions_user_id_idx on public.subscriptions (user_id, created_at desc);

create trigger subscriptions_set_updated_at
  before update on public.subscriptions
  for each row execute function public.set_updated_at();

alter table public.subscriptions enable row level security;
revoke all on table public.subscriptions from anon, authenticated;
-- Users see their plan/status, not internal Stripe identifiers.
grant select (id, user_id, plan_key, status, current_period_start, current_period_end,
              cancel_at_period_end, cancel_at, canceled_at, ended_at,
              scheduled_plan_key, scheduled_change_at, created_at, updated_at)
  on table public.subscriptions to authenticated;

create policy "Users can view their own subscriptions"
  on public.subscriptions for select
  to authenticated
  using ((select auth.uid()) = user_id);


-- -----------------------------------------------------------------------------
-- stripe_webhook_events
-- -----------------------------------------------------------------------------

create table public.stripe_webhook_events (
  id              uuid primary key default gen_random_uuid(),
  stripe_event_id text not null unique check (stripe_event_id ~ '^evt_[A-Za-z0-9]+$'),
  event_type      text not null check (char_length(event_type) between 1 and 100),
  status          text not null default 'processing'
                  check (status in ('processing', 'processed', 'failed')),
  attempts        integer not null default 1 check (attempts >= 1),
  -- Lease: a 'processing' claim older than the lease may be taken over.
  locked_at       timestamptz,
  processed_at    timestamptz,
  -- Safe diagnostic (never payloads or secrets); for processed events, a note
  -- such as why the event was ignored.
  error_message   text check (error_message is null or char_length(error_message) <= 1000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.stripe_webhook_events is
  'Durable Stripe webhook log. Unique event id + claim lease => business effects run once.';

create index stripe_webhook_events_status_idx
  on public.stripe_webhook_events (status, created_at)
  where status <> 'processed';

create trigger stripe_webhook_events_set_updated_at
  before update on public.stripe_webhook_events
  for each row execute function public.set_updated_at();

alter table public.stripe_webhook_events enable row level security;
revoke all on table public.stripe_webhook_events from anon, authenticated;
-- No policies and no grants: server-only.


-- -----------------------------------------------------------------------------
-- Webhook claim protocol (service_role only)
--
--   claim_stripe_event → 'claimed'           process it now
--                        'already_processed' acknowledge (200), do nothing
--                        'in_progress'       another delivery holds the lease;
--                                            ask Stripe to retry later (409)
--   complete_stripe_event / fail_stripe_event release the claim.
--
-- The unique stripe_event_id plus a row lock make the claim atomic, so two
-- simultaneous deliveries of the same event can never both process it. A
-- failed (or abandoned, lease-expired) event can be claimed again on retry;
-- every business effect is itself idempotent, so retries never double-apply.
-- -----------------------------------------------------------------------------

create or replace function public.claim_stripe_event(
  p_event_id      text,
  p_event_type    text,
  p_lease_seconds integer default 300
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.stripe_webhook_events%rowtype;
begin
  insert into public.stripe_webhook_events (stripe_event_id, event_type, status, attempts, locked_at)
  values (p_event_id, p_event_type, 'processing', 1, now())
  on conflict (stripe_event_id) do nothing;

  if found then
    return 'claimed';
  end if;

  select * into v_event
  from public.stripe_webhook_events
  where stripe_event_id = p_event_id
  for update;

  if v_event.status = 'processed' then
    return 'already_processed';
  end if;

  if v_event.status = 'processing'
     and v_event.locked_at > now() - make_interval(secs => greatest(p_lease_seconds, 1)) then
    return 'in_progress';
  end if;

  -- Failed, or a processing claim whose lease expired: take it over.
  update public.stripe_webhook_events
  set status = 'processing', attempts = attempts + 1, locked_at = now(), error_message = null
  where stripe_event_id = p_event_id;
  return 'claimed';
end;
$$;

create or replace function public.complete_stripe_event(p_event_id text, p_note text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.stripe_webhook_events
  set status = 'processed', processed_at = now(), locked_at = null,
      error_message = left(p_note, 1000)
  where stripe_event_id = p_event_id;
$$;

create or replace function public.fail_stripe_event(p_event_id text, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.stripe_webhook_events
  set status = 'failed', locked_at = null, error_message = left(p_error, 1000)
  where stripe_event_id = p_event_id and status <> 'processed';
$$;


-- -----------------------------------------------------------------------------
-- Subscription upsert (service_role only)
--
-- Inserts or updates by stripe_subscription_id, but only if the incoming
-- snapshot is at least as new as the stored one (stripe_synced_at), so an
-- older concurrent fetch can never overwrite newer state. Returns the row's
-- resulting state and whether this call wrote it.
-- -----------------------------------------------------------------------------

create or replace function public.upsert_subscription(
  p_user_id                     uuid,
  p_stripe_customer_id          text,
  p_stripe_subscription_id      text,
  p_status                      text,
  p_cancel_at_period_end        boolean,
  p_stripe_synced_at            timestamptz,
  p_stripe_subscription_item_id text default null,
  p_stripe_price_id             text default null,
  p_plan_key                    text default null,
  p_current_period_start        timestamptz default null,
  p_current_period_end          timestamptz default null,
  p_cancel_at                   timestamptz default null,
  p_canceled_at                 timestamptz default null,
  p_ended_at                    timestamptz default null,
  p_scheduled_plan_key          text default null,
  p_scheduled_change_at         timestamptz default null
)
returns table (written boolean, status text, plan_key text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_written boolean;
begin
  insert into public.subscriptions as s (
    user_id, stripe_customer_id, stripe_subscription_id, stripe_subscription_item_id,
    stripe_price_id, plan_key, status, current_period_start, current_period_end,
    cancel_at_period_end, cancel_at, canceled_at, ended_at,
    scheduled_plan_key, scheduled_change_at, stripe_synced_at
  ) values (
    p_user_id, p_stripe_customer_id, p_stripe_subscription_id, p_stripe_subscription_item_id,
    p_stripe_price_id, p_plan_key, p_status, p_current_period_start, p_current_period_end,
    coalesce(p_cancel_at_period_end, false), p_cancel_at, p_canceled_at, p_ended_at,
    p_scheduled_plan_key, p_scheduled_change_at, p_stripe_synced_at
  )
  on conflict (stripe_subscription_id) do update set
    stripe_customer_id          = excluded.stripe_customer_id,
    stripe_subscription_item_id = excluded.stripe_subscription_item_id,
    stripe_price_id             = excluded.stripe_price_id,
    plan_key                    = excluded.plan_key,
    status                      = excluded.status,
    current_period_start        = excluded.current_period_start,
    current_period_end          = excluded.current_period_end,
    cancel_at_period_end        = excluded.cancel_at_period_end,
    cancel_at                   = excluded.cancel_at,
    canceled_at                 = excluded.canceled_at,
    ended_at                    = excluded.ended_at,
    scheduled_plan_key          = excluded.scheduled_plan_key,
    scheduled_change_at         = excluded.scheduled_change_at,
    stripe_synced_at            = excluded.stripe_synced_at
  -- Never move a subscription to another user, and never apply stale data.
  where s.user_id = excluded.user_id
    and s.stripe_synced_at <= excluded.stripe_synced_at;

  v_written := found;

  return query
    select v_written, s.status, s.plan_key
    from public.subscriptions s
    where s.stripe_subscription_id = p_stripe_subscription_id;
end;
$$;


-- -----------------------------------------------------------------------------
-- Per-user limits for user-triggered Stripe operations (service_role only)
--
-- Two guarantees per (user, action), checked together in ONE statement:
--   cooldown  at most one operation per p_cooldown_seconds (Stripe's API rate
--             limit is shared by the whole account)
--   lock      operations that change Stripe state (checkout, subscription
--             changes) hold a lease until they finish, so two of them can never
--             overlap and act on stale state. end_billing_operation releases it;
--             the lease expires on its own if the server dies mid-operation.
-- Concurrent requests cannot all pass: the upsert's row lock serializes them.
-- -----------------------------------------------------------------------------

create table public.billing_rate_limits (
  user_id      uuid not null references auth.users (id) on delete cascade,
  action       text not null
               check (action in ('checkout', 'checkout_sync', 'portal', 'subscription', 'refresh')),
  last_at      timestamptz not null default now(),
  locked_until timestamptz,
  primary key (user_id, action)
);

comment on table public.billing_rate_limits is
  'Per user and action: last user-triggered Stripe operation (cooldown) and an optional operation lease.';

alter table public.billing_rate_limits enable row level security;
revoke all on table public.billing_rate_limits from anon, authenticated;
-- No policies and no grants: server-only.

create or replace function public.begin_billing_operation(
  p_user_id          uuid,
  p_action           text,
  p_cooldown_seconds integer,
  p_lease_seconds    integer default 0
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with started as (
    insert into public.billing_rate_limits as r (user_id, action, last_at, locked_until)
    values (
      p_user_id, p_action, now(),
      case when p_lease_seconds > 0 then now() + make_interval(secs => p_lease_seconds) end
    )
    on conflict (user_id, action) do update
      set last_at = now(),
          locked_until = case when p_lease_seconds > 0 then now() + make_interval(secs => p_lease_seconds) end
      where r.last_at <= now() - make_interval(secs => greatest(p_cooldown_seconds, 0))
        and (r.locked_until is null or r.locked_until <= now())
    returning 1
  )
  select exists (select 1 from started);
$$;

create or replace function public.end_billing_operation(p_user_id uuid, p_action text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.billing_rate_limits
  set locked_until = null
  where user_id = p_user_id and action = p_action;
$$;


-- -----------------------------------------------------------------------------
-- Privileges: functions are for trusted server code only.
-- -----------------------------------------------------------------------------

revoke all on function public.claim_stripe_event(text, text, integer) from public, anon, authenticated;
revoke all on function public.complete_stripe_event(text, text) from public, anon, authenticated;
revoke all on function public.fail_stripe_event(text, text) from public, anon, authenticated;
revoke all on function public.upsert_subscription(uuid, text, text, text, boolean, timestamptz,
  text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, timestamptz) from public, anon, authenticated;
revoke all on function public.begin_billing_operation(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.end_billing_operation(uuid, text) from public, anon, authenticated;

grant execute on function public.claim_stripe_event(text, text, integer) to service_role;
grant execute on function public.complete_stripe_event(text, text) to service_role;
grant execute on function public.fail_stripe_event(text, text) to service_role;
grant execute on function public.upsert_subscription(uuid, text, text, text, boolean, timestamptz,
  text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, timestamptz) to service_role;
grant execute on function public.begin_billing_operation(uuid, text, integer, integer) to service_role;
grant execute on function public.end_billing_operation(uuid, text) to service_role;
