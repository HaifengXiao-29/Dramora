-- =============================================================================
-- Milestone 11, Phase 1 — the per-story in-flight trigger's replay check locks
-- the job it found (review of R-3, 2026-10-11)
--
-- media_jobs_story_in_flight() (20261011174719_media_story_in_flight.sql)
-- skips its count for a retried claim — an existing job with the same user and
-- request id — so the insert reaches the unique key and ON CONFLICT DO
-- NOTHING. It only looked for that job, without locking it. When the job it
-- found was an unstarted claim being deleted at that moment (the repository's
-- deleteClaim after a refusal) and the request id was reused for a subject on
-- another story (request ids come from the client), the insert skipped the
-- count, ON CONFLICT then waited for the delete, found no conflict once it
-- committed, and inserted the job uncounted: a story already at its limit got
-- one more job in progress. (The app's confirm() — per-user limit 2, failing
-- closed — undoes such a claim today; the database's own guarantee must not
-- depend on that.)
--
-- Changed: the replay check locks the job it finds (FOR KEY SHARE). That lock
-- conflicts with a delete (and with a change of the job's keys, which the
-- guard refuses anyway) but not with the worker's status and lease updates,
-- so:
--   * a live job: it can't be deleted until this insert's transaction ends,
--     so the insert always reaches ON CONFLICT DO NOTHING (replays are still
--     never refused, and inserting nothing is still what they do);
--   * a job being deleted: the check waits for the delete; once it commits
--     the job is skipped (READ COMMITTED re-check), nothing is found, and the
--     claim is counted like any other (refused at the limit); if the delete
--     rolls back, the job is found and the claim is a replay as before.
-- The wait happens while the story's advisory lock is held; a delete of a
-- claim never takes that lock (no delete trigger inserts a job), so the two
-- can't deadlock.
--
-- Everything else is unchanged: the same limit (MEDIA_LIMITS.inFlightPerStory
-- in lib/config/media.ts; tests/media-config.test.ts reads it from the latest
-- definition), the same story lookup, advisory lock, count and refusal (P0001,
-- hint 'media_story_in_flight'). `create or replace` keeps the trigger,
-- owner and grants; the function stays not callable through the API. No
-- table, column, row, index, grant or other function changes.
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

revoke all on function public.media_jobs_story_in_flight() from public, anon, authenticated;
