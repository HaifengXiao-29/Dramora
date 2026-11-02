-- =============================================================================
-- Review item R-15, Phase 3 — location reference images
--
-- A location (media_locations, Phase 2) gets reference images the way a
-- character does: a paid image job of the new kind 'location_reference'
-- through the unchanged job engine (one job = one provider task = one credit
-- charge "media_job:{id}"; validation, refunds, spending caps, private
-- storage, owner checks), and one of its ready images can be approved as the
-- location's reference (media_locations.approved_asset_id; keyframes use it
-- in Phase 4). Live-action and empty of people, like every other image (the
-- PO's answer to reviewer item V-5: no story style for now).
--
--   media_jobs / media_assets   gain location_id (the subject of a
--                               location_reference) and the kind; the
--                               subject checks name exactly one subject per
--                               kind. A job's location is of its owner (a
--                               deferred key, like a character's or a
--                               shot's: a location that has jobs can't be
--                               deleted on its own — the service refuses
--                               first, LOCATION_IN_USE); an asset's location
--                               is of its story (removing the location —
--                               only possible without jobs — removes them).
--   media_locations             gains approved_asset_id (a ready
--                               location_reference image of this location —
--                               media_locations_guard, hint
--                               media_asset_pointer; deleting the image
--                               clears it). Approving doesn't change the
--                               location's revision (only its text does).
--
-- Every function that knew only characters and shots now knows locations
-- too (CREATE OR REPLACE keeps their owners, grants, comments and triggers;
-- each body is its latest definition with only the location added):
--   media_jobs_one_active_idx     one active job per kind and subject:
--                                 coalesce(character_id, shot_id,
--                                 location_id) — without it a location's
--                                 key would be null and allow parallel jobs
--   media_jobs_story_in_flight()  a location job counts toward its story's
--                                 limit (MEDIA_LIMITS.inFlightPerStory; it
--                                 returned early for a job with neither a
--                                 character nor a shot)
--   media_jobs_guard()            the location never changes
--   media_assets_guard()          an asset's location is its job's
--   media_assets_tombstone()      a deleted image clears the location's
--                                 approval
--   media_retention_sweep()       an approved location reference counts as
--                                 approved; the location row is locked
--                                 before the pointer check (it would have
--                                 been skipped forever otherwise)
--   media_locations_guard()       the approval pointer (above)
-- media_claim_jobs, the spend functions and the cost views are kind-agnostic
-- and unchanged.
--
-- Additive (expand): new nullable columns (no rewrite), two CHECK pairs
-- replaced with wider ones (validated: a scan of media_jobs and
-- media_assets), one unique index re-created in this transaction under the
-- same name, new keys and indexes, column grants. The deployed code never
-- writes the new kind or column and reads only the columns it names.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- media_jobs: the location subject
-- -----------------------------------------------------------------------------

alter table public.media_jobs
  add column location_id uuid;

alter table public.media_jobs
  drop constraint media_jobs_kind_check;

alter table public.media_jobs
  add constraint media_jobs_kind_check
  check (kind in ('character_reference', 'keyframe', 'video_clip', 'location_reference'));

alter table public.media_jobs
  drop constraint media_jobs_subject_matches_kind;

alter table public.media_jobs
  add constraint media_jobs_subject_matches_kind check (
    (kind = 'character_reference' and character_id is not null and shot_id is null and location_id is null)
    or (kind in ('keyframe', 'video_clip') and shot_id is not null and character_id is null and location_id is null)
    or (kind = 'location_reference' and location_id is not null and character_id is null and shot_id is null)
  );

-- Deferred (checked at commit), like the character's and the shot's: a
-- location that still has jobs can't be deleted on its own, while deleting
-- the whole account works whatever the cascade order.
alter table public.media_jobs
  add constraint media_jobs_location_owner_fk
  foreign key (location_id, user_id) references public.media_locations (id, user_id)
  deferrable initially deferred;

create index media_jobs_location_idx
  on public.media_jobs (location_id, created_at desc)
  where location_id is not null;

-- One active job per kind and subject (character, shot or location).
drop index public.media_jobs_one_active_idx;

create unique index media_jobs_one_active_idx
  on public.media_jobs (kind, coalesce(character_id, shot_id, location_id))
  where status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling');


-- -----------------------------------------------------------------------------
-- media_assets: the location subject
-- -----------------------------------------------------------------------------

alter table public.media_assets
  add column location_id uuid;

alter table public.media_assets
  drop constraint media_assets_kind_check;

alter table public.media_assets
  add constraint media_assets_kind_check
  check (kind in ('character_reference', 'keyframe', 'video_clip', 'location_reference'));

alter table public.media_assets
  drop constraint media_assets_subject_matches_kind;

alter table public.media_assets
  add constraint media_assets_subject_matches_kind check (
    (kind = 'character_reference' and character_id is not null and shot_id is null and location_id is null)
    or (kind in ('keyframe', 'video_clip') and shot_id is not null and character_id is null and location_id is null)
    or (kind = 'location_reference' and location_id is not null and character_id is null and shot_id is null)
  );

-- The location is of the asset's story (and so of its owner).
alter table public.media_assets
  add constraint media_assets_location_fk
  foreign key (location_id, story_id) references public.media_locations (id, story_id) on delete cascade;

create index media_assets_location_idx
  on public.media_assets (location_id, created_at desc)
  where location_id is not null;


-- -----------------------------------------------------------------------------
-- media_locations: the approved reference
-- -----------------------------------------------------------------------------

alter table public.media_locations
  add column approved_asset_id uuid;

comment on column public.media_locations.approved_asset_id is
  'The user-approved reference image (a ready location_reference image of this location; media_locations_guard); keyframes use it. Changing it doesn''t change the revision.';

-- Deferred, like the other pointers: checked at commit; a deleted asset clears it.
alter table public.media_locations
  add constraint media_locations_approved_asset_fk
  foreign key (approved_asset_id) references public.media_assets (id)
  on delete set null deferrable initially deferred;

create index media_locations_approved_asset_idx
  on public.media_locations (approved_asset_id)
  where approved_asset_id is not null;


-- -----------------------------------------------------------------------------
-- media_locations_guard() — see 20261018220708_media_locations.sql. Changed:
-- the approved reference is a ready reference image of this location (hint
-- media_asset_pointer, as for a character). It isn't part of the revision.
-- -----------------------------------------------------------------------------

create or replace function public.media_locations_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- VISUAL_BIBLE_LOCATION_LIMITS.perStory (lib/config/visual-bible.ts).
  v_limit constant integer := 40;
begin
  if tg_op = 'INSERT' then
    new.name_key := lower(btrim(new.name));
    new.revision := 1;
    if coalesce(new.origin = 'extracted', false) is distinct from (new.extracted_by_run_id is not null) then
      raise exception 'an extracted location names the run that extracted it, and only an extracted one names a run'
        using errcode = 'P0001', hint = 'media_location_run';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('public.media_locations:' || new.story_id::text, 0));
    if (select count(*) from (
          select 1 from public.media_locations l where l.story_id = new.story_id limit v_limit
        ) x) >= v_limit then
      raise exception 'location limit reached (% per story)', v_limit
        using errcode = 'P0001', hint = 'media_location_limit';
    end if;
  else
    if new.id is distinct from old.id
       or new.user_id is distinct from old.user_id
       or new.story_id is distinct from old.story_id
       or new.origin is distinct from old.origin
       or new.created_at is distinct from old.created_at
       or (new.extracted_by_run_id is distinct from old.extracted_by_run_id and new.extracted_by_run_id is not null) then
      raise exception 'media location %: owner, story, origin and run never change', old.id
        using errcode = 'P0001', hint = 'media_location_immutable';
    end if;

    new.name_key := lower(btrim(new.name));
    if new.name_key is distinct from old.name_key then
      -- A rename meets an extraction's name lookup (media_apply_location_extraction) in order.
      perform pg_advisory_xact_lock(hashtextextended('public.media_locations:' || new.story_id::text, 0));
    end if;

    if new.name is distinct from old.name
       or new.description is distinct from old.description
       or new.day_notes is distinct from old.day_notes
       or new.night_notes is distinct from old.night_notes then
      new.revision := old.revision + 1;
    else
      new.revision := old.revision;
    end if;
  end if;

  if new.extracted_by_run_id is not null
     and tg_op = 'INSERT'
     and not exists (
       select 1 from public.visual_bible_runs r
        where r.id = new.extracted_by_run_id
          and r.user_id = new.user_id
          and r.story_id = new.story_id
          and r.kind = 'locations'
     ) then
    raise exception 'an extracted location names a locations run of its own story'
      using errcode = 'P0001', hint = 'media_location_run';
  end if;

  if new.approved_asset_id is not null
     and (tg_op = 'INSERT' or new.approved_asset_id is distinct from old.approved_asset_id)
     and not exists (
       select 1 from public.media_assets a
        where a.id = new.approved_asset_id
          and a.location_id = new.id
          and a.kind = 'location_reference'
          and a.status = 'ready'
     ) then
    raise exception 'the approved reference must be a ready reference image of this location'
      using errcode = 'P0001', hint = 'media_asset_pointer';
  end if;
  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- media_jobs_guard() — see 20261011173042_media_job_completed.sql. Changed:
-- the location (a subject) never changes either.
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
     or new.location_id is distinct from old.location_id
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
-- media_jobs_story_in_flight() — see 20261011182658_media_story_in_flight_replay.sql.
-- Changed: a location job's story is its location's, and the count includes
-- the story's location jobs. Same limit, lock, replay check and refusal.
-- -----------------------------------------------------------------------------

create or replace function public.media_jobs_story_in_flight()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- MEDIA_LIMITS.inFlightPerStory (lib/config/media.ts).
  v_limit constant integer := 2;
  v_story uuid;
  v_owner uuid;
begin
  if new.character_id is not null then
    select c.story_id, c.user_id into v_story, v_owner
      from public.media_characters c
     where c.id = new.character_id;
  elsif new.shot_id is not null then
    select s.story_id, s.user_id into v_story, v_owner
      from public.media_shots s
     where s.id = new.shot_id;
  elsif new.location_id is not null then
    select l.story_id, l.user_id into v_story, v_owner
      from public.media_locations l
     where l.id = new.location_id;
  end if;
  -- No such subject, or another user's: the deferred owner keys refuse the
  -- row at commit — nothing to count.
  if v_story is null or v_owner is distinct from new.user_id then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('public.media_jobs:story:' || v_story::text, 0));

  -- A retried start (same request id) must still reach the unique key, so the
  -- app can return the job that request already claimed. The lock keeps that
  -- job from being deleted before this insert meets it at ON CONFLICT; a job
  -- deleted meanwhile isn't found, and this claim is counted below.
  perform 1
     from public.media_jobs j
    where j.user_id = new.user_id
      and j.request_id = new.request_id
      for key share of j;
  if found then
    return new;
  end if;

  if (select count(*) from (
        select 1
          from public.media_jobs j
          left join public.media_characters c on c.id = j.character_id
          left join public.media_shots s on s.id = j.shot_id
          left join public.media_locations l on l.id = j.location_id
         where j.user_id = new.user_id
           and j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')
           and coalesce(c.story_id, s.story_id, l.story_id) = v_story
         limit v_limit
      ) x) >= v_limit then
    raise exception 'media story % already has % generations in progress', v_story, v_limit
      using errcode = 'P0001', hint = 'media_story_in_flight';
  end if;
  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- media_assets_guard() — see 20261010213900_media_engine_fixes.sql. Changed:
-- the asset's location is its job's too.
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
      select j.user_id, j.kind, j.character_id, j.shot_id, j.location_id, j.status, j.error_code into v_job
        from public.media_jobs j
       where j.id = new.job_id
         for share;
      if not found
         or v_job.user_id <> new.user_id
         or v_job.kind <> new.kind
         or v_job.character_id is distinct from new.character_id
         or v_job.shot_id is distinct from new.shot_id
         or v_job.location_id is distinct from new.location_id then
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
-- media_assets_tombstone() — see 20261010134700_media.sql. Changed: marking
-- an image deleted clears a location's approval of it too.
-- -----------------------------------------------------------------------------

create or replace function public.media_assets_tombstone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.media_storage_tombstones (bucket, path)
  values (old.bucket, old.path)
  on conflict (bucket, path) do nothing;
  if tg_op = 'UPDATE' then
    update public.media_characters set approved_asset_id = null where approved_asset_id = old.id;
    update public.media_locations set approved_asset_id = null where approved_asset_id = old.id;
    update public.media_shots set keyframe_asset_id = null where keyframe_asset_id = old.id;
    update public.media_shots set selected_take_asset_id = null where selected_take_asset_id = old.id;
  end if;
  return null;
end;
$$;


-- -----------------------------------------------------------------------------
-- media_retention_sweep(unapproved_before, approved_before, limit) — see
-- 20261011152629_media_retention.sql. Changed: an image a location approved
-- is "approved", and a location's image is locked through its location row
-- (as a character's through its character) — before, it fell to the shot
-- branch, found no row and was skipped forever. Everything else unchanged.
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
      select a.id, a.character_id, a.shot_id, a.location_id, a.job_id, a.created_at,
             (exists (select 1 from public.media_characters c where c.approved_asset_id = a.id)
              or exists (select 1 from public.media_locations l where l.approved_asset_id = a.id)
              or exists (select 1 from public.media_shots s where s.keyframe_asset_id = a.id)
              or exists (select 1 from public.media_shots s where s.selected_take_asset_id = a.id)) as pointed
        from public.media_assets a
       where a.status = 'ready'
         and a.created_at < greatest(coalesce(p_unapproved_before, '-infinity'::timestamptz),
                                     coalesce(p_approved_before, '-infinity'::timestamptz))
    )
    select r.id, r.character_id, r.shot_id, r.location_id, r.created_at
      from ready r
     where ((not r.pointed and r.created_at < p_unapproved_before)
            or (r.pointed and r.created_at < p_approved_before))
       and not exists (select 1 from public.media_jobs j where j.id = r.job_id and j.status = any (v_active))
       and not exists (select 1 from active_inputs i where i.asset_id = r.id::text)
     order by r.created_at, r.id
     limit p_limit
  loop
    -- The row that can point at the asset (its character, location or shot), then the asset itself.
    if v_asset.character_id is not null then
      perform 1 from public.media_characters c where c.id = v_asset.character_id for update skip locked;
    elsif v_asset.location_id is not null then
      perform 1 from public.media_locations l where l.id = v_asset.location_id for update skip locked;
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
              or exists (select 1 from public.media_locations l where l.approved_asset_id = v_asset.id)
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


-- -----------------------------------------------------------------------------
-- Access: users read the new columns of their own rows (the policies are the
-- tables' existing ones); every write stays server-only.
-- -----------------------------------------------------------------------------

grant select (location_id) on public.media_jobs to authenticated;
grant select (location_id) on public.media_assets to authenticated;
grant select (approved_asset_id) on public.media_locations to authenticated;
