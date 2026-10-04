-- =============================================================================
-- Milestone 9 — Stripe customer mappings across modes fail closed
--
-- 20261009130000_billing_mode let save_stripe_customer replace a customer
-- mapping of the other Stripe mode in BOTH directions. A deployment with test
-- keys that shares the production database (e.g. a misconfigured Preview)
-- could therefore replace a paying user's LIVE mapping: every later live
-- webhook for their subscription became "unmapped customer" (renewals
-- charged, never credited) and portal, cancel and refresh stopped working.
--
-- Replacing a mapping is now asymmetric and refused when unsafe:
--
--   stored mapping   key    result
--   live             test   never replaced                     'conflict'
--   test             live   replaced only if that customer has  'replaced'
--                           no subscription in a blocking status
--                           (trialing, active, past_due, unpaid,
--                           paused = BLOCKING_STATUSES in
--                           lib/billing/types.ts), else         'conflict'
--   unknown (null)   any    kept, as before (counts as current) 'kept'
--   same mode        -      kept (first insert wins)            'kept'
--
-- stripe_customer_mode_conflict() states the rule once. The billing service
-- (lib/billing/service.ts) asks it BEFORE creating a Stripe customer, so a
-- refused checkout creates nothing in Stripe, and save_stripe_customer
-- re-checks it under the mapping's row lock. The service also keeps syncing a
-- known subscription for its stored owner when its customer is not mapped, so
-- a paying subscriber's webhooks are never dropped as "unmapped".
--
-- Function bodies only: no table, column or data changes. Re-runnable.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- stripe_customer_mode_conflict (service_role only)
--
-- Why a customer just created with a key of mode p_livemode must NOT replace
-- the user's mapping; no row when there is nothing to refuse (no mapping, a
-- mapping of the same or unknown mode, or a replaceable test mapping).
--   live_customer          the mapping is live and the key is test
--   blocking_subscription  the mapping is test-mode and its customer still
--                          has a running subscription
-- -----------------------------------------------------------------------------

create or replace function public.stripe_customer_mode_conflict(
  p_user_id  uuid,
  p_livemode boolean
)
returns table (mapped_customer_id text, mapped_livemode boolean, reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_mapping public.stripe_customers%rowtype;
begin
  if p_livemode is null then
    raise exception 'p_livemode is required' using errcode = 'null_value_not_allowed';
  end if;

  select * into v_mapping
  from public.stripe_customers c
  where c.user_id = p_user_id;

  if not found or v_mapping.livemode is null or v_mapping.livemode = p_livemode then
    return;
  end if;

  -- A test key never takes over a live customer, whatever its subscriptions.
  if v_mapping.livemode then
    return query select v_mapping.stripe_customer_id, v_mapping.livemode, 'live_customer'::text;
    return;
  end if;

  if exists (
    select 1
    from public.subscriptions s
    where s.stripe_customer_id = v_mapping.stripe_customer_id
      and s.status in ('trialing', 'active', 'past_due', 'unpaid', 'paused')
  ) then
    return query select v_mapping.stripe_customer_id, v_mapping.livemode, 'blocking_subscription'::text;
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- save_stripe_customer (service_role only) — same signature, new rule
--
-- Records a customer just created with a key of mode p_livemode:
--   'inserted'  the user had no mapping
--   'kept'      a mapping of this mode or of unknown mode exists (or it is
--               this very customer): first insert wins, the caller re-reads it
--   'conflict'  the mapping is of the other mode and must not be replaced
--               (stripe_customer_mode_conflict): nothing changes;
--               previous_customer_id is the mapped customer
--   'replaced'  a test-mode mapping without running subscriptions now points
--               at this live customer; its subscriptions stay as history,
--               marked test-mode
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
  v_conflict text;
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

  -- Serializes concurrent saves for this user; the rule below sees this row.
  select * into v_previous
  from public.stripe_customers c
  where c.user_id = p_user_id
  for update;

  if not found
     or v_previous.stripe_customer_id = p_stripe_customer_id
     or v_previous.livemode is null
     or v_previous.livemode = p_livemode then
    return query select 'kept'::text, null::text;
    return;
  end if;

  select x.reason into v_conflict
  from public.stripe_customer_mode_conflict(p_user_id, p_livemode) x;

  if v_conflict is not null then
    return query select 'conflict'::text, v_previous.stripe_customer_id;
    return;
  end if;

  -- Only a live key gets here: a test-mode mapping with nothing running.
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
-- Privileges: trusted server code only.
-- -----------------------------------------------------------------------------

revoke all on function public.stripe_customer_mode_conflict(uuid, boolean) from public, anon, authenticated;
revoke all on function public.save_stripe_customer(uuid, text, boolean) from public, anon, authenticated;

grant execute on function public.stripe_customer_mode_conflict(uuid, boolean) to service_role;
grant execute on function public.save_stripe_customer(uuid, text, boolean) to service_role;
