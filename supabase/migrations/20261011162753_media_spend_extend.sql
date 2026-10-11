-- =============================================================================
-- Milestone 11, Phase 1.4 — spending caps before every image retry (decision
-- record D-5; P1.4 review)
--
--   media_extend_spend()  raises a live spend reservation to the total a job
--                         may have spent once its next provider call is made,
--                         only if the four caps still allow the difference.
--
-- An image job reserves one estimate when it starts (media_reserve_spend). A
-- call whose answer was lost or unclear may still have been billed, so the
-- worker may call again (≤ submitMaxAttempts) and counts every call; before
-- this function those later calls were recorded after the fact without a cap
-- check, so a job could spend up to four estimates when one was checked —
-- even past a full global cap. The worker now calls this before each later
-- call and, on false or any error, settles the job (refunded) without calling.
--
-- Additive: one function. No table, column or row changes.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- media_extend_spend(job, user, total, caps…) — one more possibly-billed call.
--
-- Raises (22023) on any null argument or a non-positive total or cap (the
-- caller refuses on any error). Serializes on media_reserve_spend's advisory
-- lock. False (nothing changed) unless the job is this user's queued or running
-- media job with a live (unreleased) reservation. A total at or below what the
-- reservation counts now (coalesce(actual, estimate)) → true, unchanged
-- (idempotent). Otherwise the difference is checked against the user's and
-- everyone's spend of the reservation's own UTC day and month — the buckets it
-- counts in, as media_reserve_spend checks them: over any of the four caps →
-- false; else the reservation counts the new total (actual_micros, which
-- media_finalize_spend later replaces with the job's recorded spend) → true.
-- -----------------------------------------------------------------------------

create or replace function public.media_extend_spend(
  p_job_id           uuid,
  p_user_id          uuid,
  p_total_micros     bigint,
  p_user_day_cap     bigint,
  p_user_month_cap   bigint,
  p_global_day_cap   bigint,
  p_global_month_cap bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reservation public.media_spend_reservations;
  v_add bigint;
begin
  if p_job_id is null or p_user_id is null
     or p_total_micros is null or p_total_micros <= 0
     or p_user_day_cap is null or p_user_day_cap <= 0
     or p_user_month_cap is null or p_user_month_cap <= 0
     or p_global_day_cap is null or p_global_day_cap <= 0
     or p_global_month_cap is null or p_global_month_cap <= 0 then
    raise exception 'media_extend_spend: every argument is required; the total and the caps must be positive'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('public.media_spend_reservations', 0));

  select * into v_reservation from public.media_spend_reservations r where r.job_id = p_job_id;
  if not found or v_reservation.user_id <> p_user_id or v_reservation.released_at is not null then
    return false;
  end if;
  if not exists (
    select 1 from public.media_jobs j
     where j.id = p_job_id and j.user_id = p_user_id and j.status in ('queued', 'running')
  ) then
    return false;
  end if;

  v_add := p_total_micros - coalesce(v_reservation.actual_micros, v_reservation.estimate_micros);
  if v_add <= 0 then
    return true;
  end if;

  if (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
        from public.media_spend_reservations r
       where r.user_id = p_user_id and r.day = v_reservation.day and r.released_at is null) + v_add > p_user_day_cap
     or (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
           from public.media_spend_reservations r
          where r.user_id = p_user_id and r.month = v_reservation.month and r.released_at is null) + v_add > p_user_month_cap
     or (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
           from public.media_spend_reservations r
          where r.day = v_reservation.day and r.released_at is null) + v_add > p_global_day_cap
     or (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
           from public.media_spend_reservations r
          where r.month = v_reservation.month and r.released_at is null) + v_add > p_global_month_cap then
    return false;
  end if;

  update public.media_spend_reservations
     set actual_micros = p_total_micros
   where job_id = p_job_id;
  return true;
end;
$$;

comment on function public.media_extend_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint) is
  'Service-only: raises a queued/running media job''s live spend reservation to a new total (one more possibly-billed provider call) only within the user and global day/month caps (micro-USD); raises on missing caps.';

revoke all on function public.media_extend_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint) from public, anon, authenticated;
grant execute on function public.media_extend_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint) to service_role;
