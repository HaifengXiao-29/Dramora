-- =============================================================================
-- Milestone 11, Phase 1 — Media in the operations views and the sweep (D-10)
--
--   ops_unsettled_users()   gains a `media` count: media jobs the maintenance
--                           sweep can settle now (lib/ops/maintenance.ts →
--                           the media service's settleUnfinished(userId)).
--   ops_media_stalled       view: active media jobs whose lease expired more
--                           than 5 minutes ago, or that are overdue by more
--                           than 15 minutes (alerting).
--   ops_media_costs_daily   view: media jobs per UTC day, kind, provider and
--                           model, with credits charged/refunded (ledger) and
--                           estimated/actual provider cost (micro-USD).
--
-- ops_unsettled_users is dropped and created again: adding an output column
-- changes its return type, which CREATE OR REPLACE can't do. Its arguments,
-- defaults, SECURITY DEFINER, empty search_path, null guard, comment and
-- grants stay the same, and the text tools' rows are counted exactly as
-- before (20261009140000_ops.sql). No table or row changes. While this file
-- runs (one transaction) a sweep would wait or fail its lookup once.
--
-- The media branch lists only jobs the sweep can settle now:
--   * a claim (never charged, never runnable) older than 10 minutes, and
--   * a failed or cancelled job with its refund pending — once a charge is
--     in the ledger, or once it is 10 minutes old (a charge whose answer was
--     lost may still be landing until then, so the refund is deferred and
--     the sweep would make no progress; listing it would read as a stall).
-- 10 minutes mirrors MEDIA_TIMINGS.claimedStaleMs / chargeSettledAfterMs
-- (lib/media/config.ts). Jobs at a provider are the worker's (never the
-- sweep's): they are not listed.
-- =============================================================================

drop function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid);

create function public.ops_unsettled_users(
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
  media      integer,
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
    union all
    select 'media', j.user_id, j.updated_at
      from public.media_jobs j
     where (j.status = 'claimed' and j.created_at < now() - interval '10 minutes')
        or (j.status in ('failed', 'cancelled') and not j.credits_refunded
            and (j.created_at < now() - interval '10 minutes'
                 or exists (
                   select 1 from public.credit_transactions t
                    where t.type = 'generation' and t.reference_id = 'media_job:' || j.id::text
                 )))
  ),
  users as (
    select
      r.user_id,
      (count(*) filter (where r.tool = 'analyzer'))::integer as analyses,
      (count(*) filter (where r.tool = 'stories'))::integer  as stories,
      (count(*) filter (where r.tool = 'episodes'))::integer as episodes,
      (count(*) filter (where r.tool = 'media'))::integer    as media,
      min(r.updated_at)                                      as oldest_at
    from runs r
    where p_stale_before is not null
    group by r.user_id
  )
  select u.user_id, u.analyses, u.stories, u.episodes, u.media, u.oldest_at
  from users u
  where p_after_oldest is null
     or (u.oldest_at, u.user_id)
        > (p_after_oldest, coalesce(p_after_user, '00000000-0000-0000-0000-000000000000'::uuid))
  order by u.oldest_at, u.user_id
  limit least(greatest(coalesce(p_limit, 50), 1), 500);
$$;

comment on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) is
  'Service-only: users with interrupted or refund-pending AI runs (and media jobs to settle), oldest first (keyset paging), for the maintenance sweep.';


-- -----------------------------------------------------------------------------
-- ops_media_stalled
--
--   problem   lease_expired  a worker took the job and its lease ran out more
--                            than 5 minutes ago (worker crash, or no worker
--                            runs: check the media cron)
--             overdue        due for more than 15 minutes without a worker
--                            picking it up (cron not running, provider slots
--                            exhausted, or the provider isn't configured)
-- -----------------------------------------------------------------------------

create view public.ops_media_stalled
with (security_invoker = true)
as
select
  j.id as job_id,
  j.user_id,
  j.kind,
  j.status,
  case when j.lease_expires_at < now() - interval '5 minutes' then 'lease_expired' else 'overdue' end as problem,
  j.provider,
  j.model,
  j.provider_task_id,
  j.attempts,
  j.error_code,
  j.next_run_at,
  j.lease_expires_at,
  j.submitted_at,
  j.deadline_at,
  j.reconcile_until,
  j.created_at,
  j.updated_at,
  now() - j.created_at as age
from public.media_jobs j
where j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')
  and (j.lease_expires_at < now() - interval '5 minutes'
       or j.next_run_at < now() - interval '15 minutes');

comment on view public.ops_media_stalled is
  'Service-only: active media jobs whose lease expired over 5 min ago or that are overdue by over 15 min (worker or provider stalled).';


-- -----------------------------------------------------------------------------
-- ops_media_costs_daily — media jobs per UTC day (of creation), kind,
-- provider and model.
--
--   credits_charged    credits of the jobs with a charge in the ledger
--   credits_refunded   credits of the jobs with a refund in the ledger
--   estimate/actual    provider cost in micro-USD (actual: where recorded)
-- -----------------------------------------------------------------------------

create view public.ops_media_costs_daily
with (security_invoker = true)
as
with jobs as (
  select
    (j.created_at at time zone 'utc')::date as day,
    j.kind,
    j.provider,
    j.model,
    j.status,
    j.credits_charged,
    j.estimate_usd_micros,
    j.actual_usd_micros,
    exists (
      select 1 from public.credit_transactions t
       where t.type = 'generation' and t.reference_id = 'media_job:' || j.id::text
    ) as charged,
    exists (
      select 1 from public.credit_transactions t
       where t.type = 'refund' and t.reference_id = 'media_job:' || j.id::text
    ) as refunded
  from public.media_jobs j
)
select
  j.day,
  j.kind,
  j.provider,
  j.model,
  count(*)::bigint                                               as jobs,
  count(*) filter (where j.status = 'succeeded')::bigint         as succeeded,
  count(*) filter (where j.status = 'failed')::bigint            as failed,
  count(*) filter (where j.status = 'cancelled')::bigint         as cancelled,
  coalesce(sum(j.credits_charged) filter (where j.charged), 0)::bigint  as credits_charged,
  coalesce(sum(j.credits_charged) filter (where j.refunded), 0)::bigint as credits_refunded,
  coalesce(sum(j.estimate_usd_micros), 0)::bigint                as estimate_usd_micros,
  coalesce(sum(j.actual_usd_micros), 0)::bigint                  as actual_usd_micros
from jobs j
group by 1, 2, 3, 4;

comment on view public.ops_media_costs_daily is
  'Service-only: media jobs per UTC day, kind, provider and model, with ledger credits and estimated/actual provider cost (micro-USD).';


-- -----------------------------------------------------------------------------
-- Access: server-only, read-only for service_role (ops_media_stalled is a
-- simple, hence auto-updatable, view: it must never become a write path).
-- -----------------------------------------------------------------------------

revoke all on table public.ops_media_stalled from public, anon, authenticated, service_role;
revoke all on table public.ops_media_costs_daily from public, anon, authenticated, service_role;

grant select on table public.ops_media_stalled to service_role;
grant select on table public.ops_media_costs_daily to service_role;

revoke all on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) to service_role;
