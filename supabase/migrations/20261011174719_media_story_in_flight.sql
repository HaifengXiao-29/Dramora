-- =============================================================================
-- Milestone 11, Phase 1 — at most 2 media jobs in progress per story
-- (review item R-3; confirmed by the Product Owner, 2026-10-10)
--
-- A story's character references, keyframes and clips together may have at
-- most MEDIA_LIMITS.inFlightPerStory (lib/config/media.ts; 2) jobs in
-- progress — status claimed, queued, running, provider_processing or
-- reconciling, the same set as media_jobs_one_active_idx and the per-user
-- in-flight count (lib/media/quota.ts) — counted from media_jobs in the same
-- statement that claims the job:
--
--   media_jobs_story_in_flight()  BEFORE INSERT on media_jobs. Finds the
--                                 story of the new job's subject (the
--                                 character's or the shot's story_id), takes
--                                 a transaction-level advisory lock keyed by
--                                 that story — so concurrent claims for one
--                                 story serialize and can't both pass the
--                                 count (the per-user row caps' pattern,
--                                 20261009120000_hardening.sql) — and refuses
--                                 the insert (P0001, hint
--                                 'media_story_in_flight') when the story
--                                 already has that many jobs in progress.
--
-- Rules:
--   * A retried claim (the same user and request id as an existing job) skips
--     the count, so it still reaches the unique key and ON CONFLICT DO NOTHING
--     — the app then answers with the job that request already claimed
--     (replays are never refused).
--   * Finished jobs (completed, failed — EXPIRED included — and cancelled)
--     don't count; neither do other stories' jobs.
--   * Jobs are counted through the story's owner: a story's characters and
--     shots belong to its owner ((story_id, user_id) keys), and so do their
--     jobs ((character_id | shot_id, user_id) keys), so the owner's in-progress
--     jobs (media_jobs_user_active_idx) whose subject is on the story are
--     exactly the story's.
--   * A subject that doesn't exist, or belongs to another user, isn't counted
--     for: the deferred owner keys refuse such a row at commit anyway.
--
-- The value is mirrored in lib/config/media.ts (MEDIA_LIMITS.inFlightPerStory;
-- tests/media-config.test.ts pins that both agree). Only the service role
-- writes media_jobs; the function is not callable through the API. No table,
-- column, row, grant or other function changes.
-- =============================================================================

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
  end if;
  -- No such subject, or another user's: the deferred owner keys refuse the
  -- row at commit — nothing to count.
  if v_story is null or v_owner is distinct from new.user_id then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('public.media_jobs:story:' || v_story::text, 0));

  -- A retried start (same request id) must still reach the unique key, so the
  -- app can return the job that request already claimed.
  if exists (
    select 1 from public.media_jobs j where j.user_id = new.user_id and j.request_id = new.request_id
  ) then
    return new;
  end if;

  if (select count(*) from (
        select 1
          from public.media_jobs j
          left join public.media_characters c on c.id = j.character_id
          left join public.media_shots s on s.id = j.shot_id
         where j.user_id = new.user_id
           and j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')
           and coalesce(c.story_id, s.story_id) = v_story
         limit v_limit
      ) x) >= v_limit then
    raise exception 'media story % already has % generations in progress', v_story, v_limit
      using errcode = 'P0001', hint = 'media_story_in_flight';
  end if;
  return new;
end;
$$;

create trigger media_jobs_story_in_flight
  before insert on public.media_jobs
  for each row execute function public.media_jobs_story_in_flight();

revoke all on function public.media_jobs_story_in_flight() from public, anon, authenticated;
