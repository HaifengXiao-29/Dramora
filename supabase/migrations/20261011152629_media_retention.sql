-- =============================================================================
-- Milestone 11, Phase 1.4 — media retention (OFF unless the Product Owner sets
-- days) and the per-job cost reconciliation view (decision record D-18, D-19)
--
--   media_retention_sweep()  marks ready media assets older than a cutoff
--                            `deleted` (which tombstones their files and
--                            clears every pointer to them: the existing
--                            media_assets_tombstone trigger), in bounded
--                            batches. Two independent rules, each applied
--                            only when its cutoff is given:
--                              unapproved  not pointed at by any
--                                          approved_asset_id,
--                                          keyframe_asset_id or
--                                          selected_take_asset_id
--                              approved    pointed at by one of them
--                            The app calls it only when a rule is configured
--                            (MEDIA_RETENTION_UNAPPROVED_DAYS /
--                            MEDIA_RETENTION_APPROVED_DAYS, 7–3650 days;
--                            lib/media/retention.ts from the maintenance
--                            sweep); unset, nothing is ever deleted. A cutoff
--                            later than 7 days ago is refused, so a bug can't
--                            delete fresh files. Never touches a file an
--                            active job produced or reads as its input, never
--                            a job row and never the credit ledger.
--   ops_media_job_costs      view: one row per media job — credits from the
--                            ledger (charge, refund), estimated and actual
--                            provider cost, the spend reservation — for the
--                            paid acceptance test's console reconciliation.
--
-- Additive: one function, one partial index, one view. No table, column or
-- row changes; nothing runs on its own (the app decides when to call it).
-- =============================================================================


-- The retention scan walks ready assets oldest first.
create index media_assets_retention_idx
  on public.media_assets (created_at, id)
  where status = 'ready';


-- -----------------------------------------------------------------------------
-- media_retention_sweep(unapproved_before, approved_before, limit)
--
-- Marks at most `p_limit` (1–500) ready assets deleted, oldest first, and
-- returns how many of each rule it marked. A null cutoff turns that rule off;
-- both null → nothing (0, 0). A cutoff later than now() - 7 days → raises
-- (22023): retention never deletes anything younger than a week.
--
-- Skipped (picked up again by a later call when still eligible):
--   * an asset an active job (claimed, queued, running, provider_processing,
--     reconciling) produced, or reads as its input (a keyframe's reference
--     images, a clip's first frame: media_jobs.input);
--   * an asset whose character or shot row, or whose own row, another
--     transaction holds locked (SKIP LOCKED: never waits, never deadlocks).
-- The character or shot row is locked before the pointer check: approving or
-- selecting writes that row, so an approval racing this sweep either commits
-- first (the asset is then "approved" and judged by that rule) or waits and is
-- refused afterwards by the pointer guard (the asset is no longer ready).
-- A job claimed at the same instant with an approved asset as its input can
-- still lose it (the approved rule only); the job then fails and is refunded.
-- Idempotent: a deleted asset never becomes ready again.
-- -----------------------------------------------------------------------------

create or replace function public.media_retention_sweep(
  p_unapproved_before timestamptz,
  p_approved_before   timestamptz,
  p_limit             integer
)
returns table (unapproved integer, approved integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_floor constant timestamptz := now() - interval '7 days';
  v_active constant text[] := array['claimed', 'queued', 'running', 'provider_processing', 'reconciling'];
  v_asset record;
  v_pointed boolean;
  v_unapproved integer := 0;
  v_approved integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception 'media_retention_sweep: the limit must be 1-500' using errcode = '22023';
  end if;
  if p_unapproved_before > v_floor or p_approved_before > v_floor then
    raise exception 'media_retention_sweep: a cutoff must be at least 7 days ago' using errcode = '22023';
  end if;
  if p_unapproved_before is null and p_approved_before is null then
    return query select 0, 0;
    return;
  end if;

  for v_asset in
    with active_inputs as (
      select r.value ->> 'assetId' as asset_id
        from public.media_jobs j
       cross join lateral jsonb_array_elements(
               case when jsonb_typeof(j.input -> 'references') = 'array' then j.input -> 'references' else '[]'::jsonb end
             ) r
       where j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')
      union
      select j.input -> 'keyframe' ->> 'assetId'
        from public.media_jobs j
       where j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')
         and jsonb_typeof(j.input -> 'keyframe') = 'object'
    ),
    ready as (
      select a.id, a.character_id, a.shot_id, a.job_id, a.created_at,
             (exists (select 1 from public.media_characters c where c.approved_asset_id = a.id)
              or exists (select 1 from public.media_shots s where s.keyframe_asset_id = a.id)
              or exists (select 1 from public.media_shots s where s.selected_take_asset_id = a.id)) as pointed
        from public.media_assets a
       where a.status = 'ready'
         and a.created_at < greatest(coalesce(p_unapproved_before, '-infinity'::timestamptz),
                                     coalesce(p_approved_before, '-infinity'::timestamptz))
    )
    select r.id, r.character_id, r.shot_id, r.created_at
      from ready r
     where ((not r.pointed and r.created_at < p_unapproved_before)
            or (r.pointed and r.created_at < p_approved_before))
       and not exists (select 1 from public.media_jobs j where j.id = r.job_id and j.status = any (v_active))
       and not exists (select 1 from active_inputs i where i.asset_id = r.id::text)
     order by r.created_at, r.id
     limit p_limit
  loop
    -- The row that can point at the asset (its character or its shot), then the asset itself.
    if v_asset.character_id is not null then
      perform 1 from public.media_characters c where c.id = v_asset.character_id for update skip locked;
    else
      perform 1 from public.media_shots s where s.id = v_asset.shot_id for update skip locked;
    end if;
    if not found then
      continue;
    end if;
    perform 1 from public.media_assets a where a.id = v_asset.id and a.status = 'ready' for update skip locked;
    if not found then
      continue;
    end if;

    -- Checked again under the locks (each statement sees what has committed since the scan).
    v_pointed := exists (select 1 from public.media_characters c where c.approved_asset_id = v_asset.id)
              or exists (select 1 from public.media_shots s where s.keyframe_asset_id = v_asset.id)
              or exists (select 1 from public.media_shots s where s.selected_take_asset_id = v_asset.id);
    if v_pointed and not coalesce(v_asset.created_at < p_approved_before, false) then
      continue;
    end if;
    if not v_pointed and not coalesce(v_asset.created_at < p_unapproved_before, false) then
      continue;
    end if;
    if exists (
         select 1 from public.media_assets a
           join public.media_jobs j on j.id = a.job_id
          where a.id = v_asset.id and j.status = any (v_active)
       )
       or exists (
         select 1 from public.media_jobs j
          where j.status = any (v_active)
            and (j.input -> 'keyframe' ->> 'assetId' = v_asset.id::text
                 or (jsonb_typeof(j.input -> 'references') = 'array'
                     and exists (select 1 from jsonb_array_elements(j.input -> 'references') r
                                  where r.value ->> 'assetId' = v_asset.id::text)))
       ) then
      continue;
    end if;

    -- Tombstones the file and clears the pointers (media_assets_tombstone).
    update public.media_assets set status = 'deleted' where id = v_asset.id and status = 'ready';
    if found then
      if v_pointed then
        v_approved := v_approved + 1;
      else
        v_unapproved := v_unapproved + 1;
      end if;
    end if;
  end loop;

  return query select v_unapproved, v_approved;
end;
$$;

comment on function public.media_retention_sweep(timestamptz, timestamptz, integer) is
  'Service-only: marks ready media assets older than the given cutoffs deleted (unapproved / approved rules; null = off; cutoffs at least 7 days ago), skipping assets of active jobs; returns the counts.';

revoke all on function public.media_retention_sweep(timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.media_retention_sweep(timestamptz, timestamptz, integer) to service_role;


-- -----------------------------------------------------------------------------
-- ops_media_job_costs — one row per media job, for reconciling the app's
-- record with the providers' consoles (docs/milestones/M11-paid-acceptance-runbook.md).
--
--   price_credits          what the job was priced at (media_jobs.credits_charged)
--   credits_charged        the ledger's charge for "media_job:{id}" (0 = none)
--   credits_refunded       the ledger's refund for it (0 = none)
--   refund_recorded        the job's refund flag (also set, with no refund
--                          row, for a job that was never charged)
--   estimate/actual        provider cost in micro-USD (actual: where the
--                          provider reported it)
--   spend_*                the spend reservation the caps count (a retried
--                          image job's counts every earlier call)
--   clip_seconds/clip_audio, reference_images
--                          what the cost follows (from the frozen input);
--                          no prompt or other user text
-- Provider units aren't stored: for Kling, units = actual_usd_micros / 140,000
-- (the adapter prices units at the $0.14 list price).
-- -----------------------------------------------------------------------------

create view public.ops_media_job_costs
with (security_invoker = true)
as
select
  j.id                                             as job_id,
  j.user_id,
  j.kind,
  j.provider,
  j.model,
  j.price_version,
  j.status,
  j.error_code,
  j.provider_task_id,
  j.attempts,
  case when jsonb_typeof(j.input -> 'durationSeconds') = 'number'
       then (j.input ->> 'durationSeconds')::numeric::integer end            as clip_seconds,
  j.input ->> 'audio'                                                         as clip_audio,
  case when jsonb_typeof(j.input -> 'references') = 'array'
       then jsonb_array_length(j.input -> 'references') end                   as reference_images,
  j.credits_charged                                as price_credits,
  coalesce(-charge.amount, 0)::integer             as credits_charged,
  coalesce(refund.amount, 0)::integer              as credits_refunded,
  j.credits_refunded                               as refund_recorded,
  j.estimate_usd_micros,
  j.actual_usd_micros,
  s.estimate_micros                                as spend_reserved_micros,
  s.actual_micros                                  as spend_actual_micros,
  (s.released_at is not null)                      as spend_released,
  j.created_at,
  j.submitted_at,
  j.completed_at
from public.media_jobs j
left join public.credit_transactions charge
  on charge.type = 'generation' and charge.reference_id = 'media_job:' || j.id::text
left join public.credit_transactions refund
  on refund.type = 'refund' and refund.reference_id = 'media_job:' || j.id::text
left join public.media_spend_reservations s
  on s.job_id = j.id;

comment on view public.ops_media_job_costs is
  'Service-only: one row per media job with ledger credits (charge, refund), estimated/actual provider cost (micro-USD) and the spend reservation, for console reconciliation.';

revoke all on table public.ops_media_job_costs from public, anon, authenticated, service_role;
grant select on table public.ops_media_job_costs to service_role;
