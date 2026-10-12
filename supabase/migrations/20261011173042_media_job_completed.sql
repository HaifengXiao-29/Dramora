-- =============================================================================
-- Milestone 11, Phase 1 — a media job's success status is `completed`
-- (review item R-1; the Product Owner, 2026-10-10: use the repository's
-- naming, as drama_analyses, story_versions and episode_versions do)
--
-- `succeeded` becomes `completed` everywhere the database spells it (checked
-- against the catalog: pg_constraint, pg_indexes, pg_proc, pg_views,
-- pg_trigger, pg_policies and the columns):
--
--   media_jobs_status_check        the status list
--   media_jobs_succeeded_no_error  → media_jobs_completed_no_error
--   media_jobs_output_on_success   a result only on a completed job
--   media_jobs_guard()             the legal transitions and the settled set
--                                  (create or replace: the trigger keeps
--                                  pointing at it; owner and grants stay)
--   ops_media_costs_daily          its `succeeded` column → `completed`: a
--                                  view column can't be renamed by create or
--                                  replace, so the view is dropped and created
--                                  again with the same definition otherwise,
--                                  security_invoker, comment and grants
--                                  (service_role: select only); nothing
--                                  depends on it
--   existing rows                  status 'succeeded' → 'completed'
--
-- Nothing else spells it: the partial indexes, media_claim_jobs,
-- media_assets_guard, media_jobs_drop_unsettled_output, media_retention_sweep,
-- media_extend_spend, media_reserve_spend, ops_unsettled_users,
-- ops_media_stalled and ops_media_job_costs name only active, failed or
-- cancelled statuses, and stay as they are. Kling's own task status
-- `succeeded` is mapped to `completed` in lib/media/providers/kling.ts only.
--
-- The rename of existing rows: settled rows are frozen by media_jobs_guard,
-- and media_jobs_set_updated_at would stamp them, so both triggers are
-- disabled for that one UPDATE only and enabled again right after it (inside
-- the migration's transaction, before any other statement can see the
-- table). The rows keep every other column — updated_at included — as it was;
-- no other trigger reacts to it (media_jobs_drop_unsettled_output only to
-- failed or cancelled). The three constraints are dropped before the UPDATE
-- (the old list doesn't allow `completed`) and added again after it (the new
-- one doesn't allow `succeeded`, so a row the UPDATE missed would fail the
-- migration instead of staying behind).
--
-- No table, column of a table, grant or other row changes. Nothing is
-- deployed yet; the app code of the same change reads and writes
-- `completed`.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- Constraints that spell the status (added again below, after the rename).
-- -----------------------------------------------------------------------------

alter table public.media_jobs
  drop constraint media_jobs_status_check,
  drop constraint media_jobs_succeeded_no_error,
  drop constraint media_jobs_output_on_success;


-- -----------------------------------------------------------------------------
-- Existing rows: succeeded → completed, nothing else.
-- -----------------------------------------------------------------------------

alter table public.media_jobs disable trigger media_jobs_guard;
alter table public.media_jobs disable trigger media_jobs_set_updated_at;

update public.media_jobs
   set status = 'completed'
 where status = 'succeeded';

alter table public.media_jobs enable trigger media_jobs_set_updated_at;
alter table public.media_jobs enable trigger media_jobs_guard;


alter table public.media_jobs
  add constraint media_jobs_status_check
    check (status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling',
                      'completed', 'failed', 'cancelled')),
  add constraint media_jobs_completed_no_error
    check (status <> 'completed' or error_code is null),
  add constraint media_jobs_output_on_success
    check (output_asset_id is null or status = 'completed');


-- -----------------------------------------------------------------------------
-- Job lifecycle — see 20261010134700_media.sql. Changed: the success status is
-- `completed`. Legal transitions only:
--   claimed             → queued | failed | cancelled
--   queued              → running | cancelled | failed
--   running             → queued | provider_processing | reconciling | completed | failed
--   provider_processing → provider_processing | reconciling | completed | failed
--   reconciling         → reconciling | provider_processing | queued | completed | failed
-- (an update that keeps an active status — a lease, a backoff — is allowed).
-- Owner, request, kind, subject, price, input and created_at never change; a
-- provider task id, once known, never changes, and a job with one is never
-- queued again (no blind resubmission). Completing needs a ready asset this
-- job produced. Settled rows (completed, failed, cancelled) are frozen except
-- for refund bookkeeping (credits_refunded false → true), the actual provider
-- cost, and the output pointer being cleared when its asset is deleted.
-- Entering a settled status ends the lease and stamps completed_at.
-- -----------------------------------------------------------------------------

create or replace function public.media_jobs_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_settled constant text[] := array['completed', 'failed', 'cancelled'];
  v_free constant text[] := array['credits_refunded', 'actual_usd_micros', 'output_asset_id', 'updated_at'];
begin
  if new.user_id is distinct from old.user_id
     or new.request_id is distinct from old.request_id
     or new.kind is distinct from old.kind
     or new.character_id is distinct from old.character_id
     or new.shot_id is distinct from old.shot_id
     or new.credits_charged is distinct from old.credits_charged
     or new.estimate_usd_micros is distinct from old.estimate_usd_micros
     or new.provider is distinct from old.provider
     or new.model is distinct from old.model
     or new.price_version is distinct from old.price_version
     or new.input is distinct from old.input
     or new.created_at is distinct from old.created_at
     or (old.provider_task_id is not null and new.provider_task_id is distinct from old.provider_task_id) then
    raise exception 'media job %: owner, request, subject, price, input and provider task never change', old.id
      using errcode = 'P0001', hint = 'media_job_immutable';
  end if;

  if old.status = any (v_settled) then
    if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free)
       or (old.credits_refunded and not new.credits_refunded)
       or (new.output_asset_id is not null and new.output_asset_id is distinct from old.output_asset_id)
       or (old.actual_usd_micros is not null and new.actual_usd_micros is null) then
      raise exception 'media job % is settled and cannot change', old.id
        using errcode = 'P0001', hint = 'media_job_settled';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'claimed' and new.status in ('queued', 'failed', 'cancelled'))
    or (old.status = 'queued' and new.status in ('running', 'cancelled', 'failed'))
    or (old.status = 'running' and new.status in ('queued', 'provider_processing', 'reconciling', 'completed', 'failed'))
    or (old.status = 'provider_processing' and new.status in ('reconciling', 'completed', 'failed'))
    or (old.status = 'reconciling' and new.status in ('provider_processing', 'queued', 'completed', 'failed'))
  ) then
    raise exception 'media job %: % -> % is not a legal transition', old.id, old.status, new.status
      using errcode = 'P0001', hint = 'media_job_transition';
  end if;

  if new.status = 'queued' and new.provider_task_id is not null then
    raise exception 'media job % has a provider task and is never submitted again', old.id
      using errcode = 'P0001', hint = 'media_job_transition';
  end if;

  if new.lease_owner is null then
    new.lease_expires_at := null;
  end if;

  if new.status = any (v_settled) then
    new.lease_owner := null;
    new.lease_expires_at := null;
    new.next_run_at := null;
    new.completed_at := coalesce(new.completed_at, now());
    if new.status = 'completed' then
      if new.output_asset_id is null or not exists (
           select 1 from public.media_assets a
            where a.id = new.output_asset_id and a.job_id = new.id and a.status = 'ready'
         ) then
        raise exception 'media job % completes only with a ready asset it produced', old.id
          using errcode = 'P0001', hint = 'media_job_output';
      end if;
      new.error_code := null;
      new.error_retryable := null;
    elsif new.status = 'cancelled' then
      new.error_code := 'CANCELLED';
    end if;
  elsif new.status in ('queued', 'provider_processing', 'reconciling') then
    -- A runnable job is always due at some point.
    new.next_run_at := coalesce(new.next_run_at, now());
  end if;
  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- ops_media_costs_daily — see 20261010134800_media_ops.sql. Changed: the
-- count of completed jobs is the `completed` column (was `succeeded`), in the
-- same position.
-- -----------------------------------------------------------------------------

drop view public.ops_media_costs_daily;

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
  count(*) filter (where j.status = 'completed')::bigint         as completed,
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

-- Server-only, read-only for service_role (as before).
revoke all on table public.ops_media_costs_daily from public, anon, authenticated, service_role;
grant select on table public.ops_media_costs_daily to service_role;
