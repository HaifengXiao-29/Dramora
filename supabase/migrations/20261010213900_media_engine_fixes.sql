-- =============================================================================
-- Milestone 11, Phase 1.1 — media job engine fixes (review of
-- 20261010134700_media.sql; decisions D-2, D-3, D-4 in
-- docs/milestones/M11-decision-record.md)
--
--   media_claim_jobs()      a queued video job whose provider isn't wired in
--                           any more (no key in p_slots) is leased like any
--                           other due job instead of never: the worker then
--                           settles it without calling a provider (never sent
--                           → refunded; sent with an unknown outcome →
--                           reconciled until its horizon). Before, it stayed
--                           queued, charged and holding its subject and the
--                           user's in-flight slot forever. A provider that is
--                           listed keeps its slot limit, under the same lock.
--   media_assets_guard()    a result is stored only for a job that can still
--                           produce one (active), or for an EXPIRED job (a
--                           late result, delivered free). The insert locks the
--                           job row (FOR SHARE), so it can't interleave with a
--                           settlement of the job (see the trigger below).
--   media_jobs_drop_unsettled_output (trigger)
--                           a job that ends failed or cancelled — refunded —
--                           keeps no result: a file stored for it meanwhile
--                           (a worker that lost its lease mid-upload) is
--                           marked deleted, which tombstones it. EXPIRED is
--                           the exception (late delivery).
--
-- Together the last two close a race that left a refunded job with a ready,
-- downloadable result (a free generation): whichever of "store the result"
-- and "settle the job" commits first, the other sees it.
--
-- CREATE OR REPLACE keeps the functions' owners, grants and comments; no
-- table, column or row changes. Additive and compatible with the code before
-- it (it only refuses inserts that code never meant to make).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- media_claim_jobs(worker, limit, lease_seconds, slots) — see
-- 20261010134700_media.sql. Changed: a queued video_clip job is held back by
-- the slot check only when `p_slots` lists its provider; a provider that
-- isn't listed is not wired in, so the worker never submits to it (it
-- settles or reconciles the job without a provider call) and no slot is
-- needed. A listed provider whose count isn't a positive number still gets
-- no slot (fail closed).
-- -----------------------------------------------------------------------------

create or replace function public.media_claim_jobs(
  p_worker        text,
  p_limit         integer,
  p_lease_seconds integer,
  p_slots         jsonb
)
returns setof public.media_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.media_jobs;
  v_claimed integer := 0;
  v_slots_locked boolean := false;
  v_slots integer;
  v_busy integer;
begin
  if p_worker is null or char_length(p_worker) not between 1 and 100 or btrim(p_worker) = '' then
    raise exception 'media_claim_jobs: the worker id must be 1-100 characters' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'media_claim_jobs: the limit must be 1-100' using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds not between 1 and 3600 then
    raise exception 'media_claim_jobs: the lease must be 1-3600 seconds' using errcode = '22023';
  end if;
  if p_slots is null or jsonb_typeof(p_slots) <> 'object' then
    raise exception 'media_claim_jobs: slots must be a JSON object' using errcode = '22023';
  end if;

  for v_job in
    select j.*
      from public.media_jobs j
     where ((j.status in ('queued', 'provider_processing', 'reconciling') and j.next_run_at <= now())
            or (j.status = 'running' and (j.lease_expires_at is null or j.lease_expires_at < now())))
       and (j.lease_owner is null or j.lease_expires_at < now())
     order by j.next_run_at nulls first, j.id
       for update of j skip locked
  loop
    -- Only a provider the worker will submit to (listed) needs a free slot.
    if v_job.status = 'queued' and v_job.kind = 'video_clip' and p_slots ? v_job.provider then
      if not v_slots_locked then
        perform pg_advisory_xact_lock(hashtextextended('public.media_jobs:provider_slots', 0));
        v_slots_locked := true;
      end if;
      v_slots := case
        when jsonb_typeof(p_slots -> v_job.provider) = 'number'
          then least(greatest(floor((p_slots ->> v_job.provider)::numeric), 0), 1000)::integer
        else 0
      end;
      select count(*) into v_busy
        from public.media_jobs a
       where a.kind = 'video_clip'
         and a.provider = v_job.provider
         and (a.status in ('running', 'provider_processing', 'reconciling')
              or (a.status = 'queued' and a.lease_owner is not null and a.lease_expires_at > now()));
      if v_busy >= v_slots then
        continue;
      end if;
    end if;

    update public.media_jobs
       set lease_owner = p_worker,
           lease_expires_at = now() + make_interval(secs => p_lease_seconds)
     where id = v_job.id
     returning * into v_job;
    return next v_job;

    v_claimed := v_claimed + 1;
    exit when v_claimed >= p_limit;
  end loop;
  return;
end;
$$;

comment on function public.media_claim_jobs(text, integer, integer, jsonb) is
  'Service-only: leases due media jobs (SKIP LOCKED; queued video jobs of a listed provider only within its concurrency slots).';


-- -----------------------------------------------------------------------------
-- media_assets_guard() — see 20261010134700_media.sql. Changed: the producing
-- job is read FOR SHARE and must still be able to produce a result (claimed,
-- queued, running, provider_processing or reconciling), or be EXPIRED (a
-- late result, delivered free). A job settled in any other way (succeeded
-- with its own result, failed or cancelled and refunded) gets no file.
-- -----------------------------------------------------------------------------

create or replace function public.media_assets_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_job record;
begin
  if tg_op = 'INSERT' then
    new.status := 'ready';
    if new.job_id is not null then
      -- FOR SHARE: a settlement of this job running at the same time waits for
      -- this insert (and then drops its file), or this insert waits for it
      -- (and then sees the settled job).
      select j.user_id, j.kind, j.character_id, j.shot_id, j.status, j.error_code into v_job
        from public.media_jobs j
       where j.id = new.job_id
         for share;
      if not found
         or v_job.user_id <> new.user_id
         or v_job.kind <> new.kind
         or v_job.character_id is distinct from new.character_id
         or v_job.shot_id is distinct from new.shot_id then
        raise exception 'media asset: job % did not generate this %', new.job_id, new.kind
          using errcode = 'P0001', hint = 'media_asset_job';
      end if;
      if not (v_job.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')
              or (v_job.status = 'failed' and v_job.error_code = 'EXPIRED')) then
        raise exception 'media asset: job % is % and stores no result', new.job_id, v_job.status
          using errcode = 'P0001', hint = 'media_asset_job_settled';
      end if;
    end if;
    return new;
  end if;

  if (to_jsonb(new) - array['status', 'job_id']) is distinct from (to_jsonb(old) - array['status', 'job_id'])
     or (new.status is distinct from old.status and not (old.status = 'ready' and new.status = 'deleted'))
     or (new.job_id is not null and new.job_id is distinct from old.job_id) then
    raise exception 'media asset % cannot change (it can only be marked deleted)', old.id
      using errcode = 'P0001', hint = 'media_asset_immutable';
  end if;
  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- A job that ends failed or cancelled (and so is refunded) keeps no result:
-- its ready files are marked deleted, which tombstones them and clears every
-- pointer to them (media_assets_tombstone). EXPIRED keeps its file: a result
-- that arrives after expiry is delivered free. SECURITY DEFINER so it works
-- whoever settles the job.
-- -----------------------------------------------------------------------------

create or replace function public.media_jobs_drop_unsettled_output()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.media_assets
     set status = 'deleted'
   where job_id = new.id
     and status = 'ready';
  return null;
end;
$$;

create trigger media_jobs_drop_unsettled_output
  after update of status on public.media_jobs
  for each row
  when (old.status is distinct from new.status
        and new.status in ('failed', 'cancelled')
        and new.error_code is distinct from 'EXPIRED')
  execute function public.media_jobs_drop_unsettled_output();

revoke all on function public.media_jobs_drop_unsettled_output() from public, anon, authenticated;
