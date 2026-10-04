-- =============================================================================
-- Milestone 9 — Operations visibility and the maintenance sweep
--
--   ops_unsettled_runs      view: paid AI runs that still need settling —
--                           interrupted (processing past the stale threshold)
--                           or failed with the refund still pending — with
--                           tool, error code, credits, ledger state and age.
--   ops_webhook_failures    view: Stripe webhook events that failed, or whose
--                           processing claim was abandoned (lease expired).
--   ops_ai_failures_daily   view: failed AI runs per UTC day, tool and error code.
--   ops_unsettled_users()   users with runs to settle, oldest first, for the
--                           maintenance cron (app/api/cron/maintenance →
--                           lib/ops/maintenance.ts → each service's
--                           settleUnfinished(userId)).
--
-- Read-only and additive: no table changes, nothing settles or refunds here —
-- refunds only ever go through the credit service. Everything is server-only
-- (service_role; the Supabase SQL editor runs as postgres): users can't read
-- any of it.
--
-- The 6-minute stale threshold mirrors ANALYSIS_STALE_AFTER_MS,
-- STORY_GENERATION_STALE_AFTER_MS and EPISODE_GENERATION_STALE_AFTER_MS
-- (lib/config/*.ts); the sweep passes its own cutoff to ops_unsettled_users().
-- The 5-minute webhook lease mirrors claim_stripe_event's default lease.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- ops_unsettled_runs
--
--   tool                analyzer | stories | episodes
--   kind                analysis, or the story/episode version kind
--                       (episode 'edit' rows are free user edits)
--   problem             interrupted     still processing past the threshold
--                       refund_pending  failed, refund not recorded yet
--   charged_in_ledger   a 'generation' ledger row exists for the run
--   refunded_in_ledger  a 'refund' ledger row exists for the run
-- -----------------------------------------------------------------------------

create view public.ops_unsettled_runs
with (security_invoker = true)
as
with runs as (
  select 'analyzer'::text as tool, 'analysis'::text as kind, a.id, a.user_id, a.status, a.error_code,
         a.credits_charged, a.created_at, a.updated_at, 'analysis:' || a.id::text as credit_reference
    from public.drama_analyses a
   where a.status = 'processing' or (a.status = 'failed' and not a.credits_refunded)
  union all
  select 'stories', v.kind, v.id, v.user_id, v.status, v.error_code,
         v.credits_charged, v.created_at, v.updated_at, 'story:' || v.id::text
    from public.story_versions v
   where v.status = 'processing' or (v.status = 'failed' and not v.credits_refunded)
  union all
  select 'episodes', v.kind, v.id, v.user_id, v.status, v.error_code,
         v.credits_charged, v.created_at, v.updated_at, 'episode:' || v.id::text
    from public.episode_versions v
   where v.status = 'processing' or (v.status = 'failed' and not v.credits_refunded)
)
select
  r.tool,
  r.kind,
  r.id as run_id,
  r.user_id,
  r.status,
  case when r.status = 'processing' then 'interrupted' else 'refund_pending' end as problem,
  r.error_code,
  r.credits_charged,
  r.credit_reference,
  exists (
    select 1 from public.credit_transactions t
     where t.type = 'generation' and t.reference_id = r.credit_reference
  ) as charged_in_ledger,
  exists (
    select 1 from public.credit_transactions t
     where t.type = 'refund' and t.reference_id = r.credit_reference
  ) as refunded_in_ledger,
  r.created_at,
  r.updated_at,
  now() - r.updated_at as age
from runs r
where r.status = 'failed'
   or r.updated_at < now() - interval '6 minutes';

comment on view public.ops_unsettled_runs is
  'Service-only: AI runs still to settle (interrupted past 6 min, or failed with refund pending), with ledger state. Settled by the maintenance cron or the user''s next visit; never refund by hand.';


-- -----------------------------------------------------------------------------
-- ops_webhook_failures
--
--   problem   failed     processing raised; Stripe retries (up to ~3 days in
--                        live mode), or resend it from the Dashboard
--             abandoned  a claim whose 5-minute lease expired (crash or
--                        timeout mid-processing); the next delivery takes over
-- -----------------------------------------------------------------------------

create view public.ops_webhook_failures
with (security_invoker = true)
as
select
  e.stripe_event_id,
  e.event_type,
  e.status,
  case when e.status = 'failed' then 'failed' else 'abandoned' end as problem,
  e.attempts,
  e.error_message,
  e.locked_at,
  e.created_at,
  e.updated_at,
  now() - e.created_at as age,
  now() - e.updated_at as since_last_attempt
from public.stripe_webhook_events e
where e.status = 'failed'
   or (e.status = 'processing' and (e.locked_at is null or e.locked_at < now() - interval '5 minutes'));

comment on view public.ops_webhook_failures is
  'Service-only: Stripe webhook events that failed or were abandoned mid-processing (lease expired).';


-- -----------------------------------------------------------------------------
-- ops_ai_failures_daily — failed AI runs per UTC day (of the failure), tool
-- and error code. Free episode edits are not AI runs and are left out.
--
--   refunded          failures whose refund is recorded (or had no charge)
--   credits_charged   credits those runs had been charged
-- -----------------------------------------------------------------------------

create view public.ops_ai_failures_daily
with (security_invoker = true)
as
with failures as (
  select 'analyzer'::text as tool, a.error_code, a.credits_charged, a.credits_refunded,
         coalesce(a.completed_at, a.updated_at) as failed_at
    from public.drama_analyses a
   where a.status = 'failed'
  union all
  select 'stories', v.error_code, v.credits_charged, v.credits_refunded, coalesce(v.completed_at, v.updated_at)
    from public.story_versions v
   where v.status = 'failed'
  union all
  select 'episodes', v.error_code, v.credits_charged, v.credits_refunded, coalesce(v.completed_at, v.updated_at)
    from public.episode_versions v
   where v.status = 'failed' and v.kind <> 'edit'
)
select
  (f.failed_at at time zone 'utc')::date              as day,
  f.tool,
  coalesce(f.error_code, 'unknown')                    as error_code,
  count(*)::bigint                                     as failures,
  count(*) filter (where f.credits_refunded)::bigint   as refunded,
  coalesce(sum(f.credits_charged), 0)::bigint          as credits_charged
from failures f
group by 1, 2, 3;

comment on view public.ops_ai_failures_daily is
  'Service-only: failed AI runs per UTC day, tool and error code (free episode edits excluded).';


-- -----------------------------------------------------------------------------
-- ops_unsettled_users(stale_before, limit, after_oldest, after_user) — for the
-- maintenance sweep.
--
-- Users with at least one run to settle: processing since before
-- `p_stale_before`, or failed with the refund pending. Ordered by each user's
-- oldest such run (then user id), at most `p_limit` (1–500) users, with
-- per-tool run counts. Pass the last row's (oldest_at, user_id) as
-- (`p_after_oldest`, `p_after_user`) to get the next page (keyset paging), so
-- users whose runs can't be settled yet never hide the users behind them.
-- Uses the *_unsettled_idx partial indexes.
-- -----------------------------------------------------------------------------

create or replace function public.ops_unsettled_users(
  p_stale_before timestamptz,
  p_limit        integer     default 50,
  p_after_oldest timestamptz default null,
  p_after_user   uuid        default null
)
returns table (
  user_id    uuid,
  analyses   integer,
  stories    integer,
  episodes   integer,
  oldest_at  timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with runs as (
    select 'analyzer'::text as tool, a.user_id, a.updated_at
      from public.drama_analyses a
     where (a.status = 'processing' and a.updated_at < p_stale_before)
        or (a.status = 'failed' and not a.credits_refunded)
    union all
    select 'stories', v.user_id, v.updated_at
      from public.story_versions v
     where (v.status = 'processing' and v.updated_at < p_stale_before)
        or (v.status = 'failed' and not v.credits_refunded)
    union all
    select 'episodes', v.user_id, v.updated_at
      from public.episode_versions v
     where (v.status = 'processing' and v.updated_at < p_stale_before)
        or (v.status = 'failed' and not v.credits_refunded)
  ),
  users as (
    select
      r.user_id,
      (count(*) filter (where r.tool = 'analyzer'))::integer as analyses,
      (count(*) filter (where r.tool = 'stories'))::integer  as stories,
      (count(*) filter (where r.tool = 'episodes'))::integer as episodes,
      min(r.updated_at)                                      as oldest_at
    from runs r
    where p_stale_before is not null
    group by r.user_id
  )
  select u.user_id, u.analyses, u.stories, u.episodes, u.oldest_at
  from users u
  where p_after_oldest is null
     or (u.oldest_at, u.user_id)
        > (p_after_oldest, coalesce(p_after_user, '00000000-0000-0000-0000-000000000000'::uuid))
  order by u.oldest_at, u.user_id
  limit least(greatest(coalesce(p_limit, 50), 1), 500);
$$;

comment on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) is
  'Service-only: users with interrupted or refund-pending AI runs, oldest first (keyset paging), for the maintenance sweep.';


-- -----------------------------------------------------------------------------
-- Access: server-only (no privileges for anon/authenticated), and read-only
-- for service_role too (ops_webhook_failures is a simple, hence
-- auto-updatable, view: it must never become a write path).
-- -----------------------------------------------------------------------------

revoke all on table public.ops_unsettled_runs from public, anon, authenticated, service_role;
revoke all on table public.ops_webhook_failures from public, anon, authenticated, service_role;
revoke all on table public.ops_ai_failures_daily from public, anon, authenticated, service_role;

grant select on table public.ops_unsettled_runs to service_role;
grant select on table public.ops_webhook_failures to service_role;
grant select on table public.ops_ai_failures_daily to service_role;

revoke all on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) to service_role;
