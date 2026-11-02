-- Media schema tests (supabase/migrations/20261010134700_media.sql):
--   * access: owners read their own characters, shots, shot characters, jobs
--     and assets — only the listed columns (job internals, storage location,
--     checksum and provider stay hidden) — nobody else's; no user writes at
--     all; anon reads nothing; the server-only tables are unreadable; every
--     user table carries the byte-identical anonymous-session guard
--   * characters: name key, bounds, owner and story, immutability, approved
--     reference
--   * shots: the version pin (completed, generated, own, same story; never
--     changes), the scene check, bounds, 60 per version; ≤ 3 characters of
--     the shot's story; the revision (20261011120806_media_video.sql): 1 on
--     insert, bumped once per update that changes the prompt, duration or
--     audio mode, owned by the guard (a writer can't set or rewind it), a
--     compare-and-swap on it matches once
--   * jobs: created claimed; subject matches kind; request id unique per
--     user; one active job per kind and subject; input cap; only the legal
--     status transitions (full matrix); no resubmission once a provider task
--     exists; identity frozen; settled rows frozen except refund bookkeeping
--     and the actual cost; success needs an asset the job produced; only
--     unstarted claims can be deleted on their own; the success status is
--     `completed` (20261011173042_media_job_completed.sql): `succeeded` is
--     refused by the guard and the status check, and no media constraint,
--     index, function, trigger, view or column spells it; at most 2 jobs in
--     progress per story (20261011174719_media_story_in_flight.sql): any
--     kinds together, every in-progress status counts, finished jobs and
--     other stories don't, a retried claim reaches the unique key
--   * assets: integrity checks, the producing job (active, or EXPIRED for a
--     late result), one-way soft delete, tombstones, pointers cleared; a job
--     settled as failed or cancelled (not EXPIRED) keeps no result
--   * media_claim_jobs: due jobs, leases (live leases skipped, expired ones
--     taken over), order, limit, provider slots (a provider not listed is
--     leased without one), argument checks
--   * media_reserve_spend / media_finalize_spend: argument checks (fail
--     closed), each of the four caps, released and actual spend, UTC day and
--     month, idempotency; media_extend_spend
--     (20261011162753_media_spend_extend.sql): argument checks, each cap on
--     the reservation's own day and month, only a live reservation of the
--     user's queued or running job, idempotent
--   * media_access (20261011004206_media_access.sql): server-only — no user
--     reads or writes any row (not even their own), RLS with no policies;
--     the service role grants, changes and revokes; key, bounds, user FK;
--     video_tester (20261011120806_media_video.sql): false by default, set
--     and cleared only by the service role, never null, unreadable and
--     unwritable for users
--   * the media kill switch's operator refund (docs/PRODUCTION_CHECKLIST.md,
--     verbatim): only never-sent queued jobs are cancelled, their spend
--     released, and the sweep lists them for their refund
--   * deletion: a shot or character with jobs (also only settled ones) can't
--     be deleted on its own; deleting the account removes everything (its
--     media access too) and leaves tombstones
--   * retention (20261011152629_media_retention.sql): media_retention_sweep
--     marks nothing without a cutoff, refuses cutoffs younger than 7 days,
--     takes the oldest first within its limit, applies the unapproved and
--     approved rules separately (pointers clear), skips files of active jobs
--     (produced or read as input), tombstones what it marks, is idempotent
--     and never changes a job, the ledger or a spend reservation; server-only;
--     ops_media_job_costs reads a job's length, sound and reference count
-- Concurrency (SKIP LOCKED, slots, caps and the per-story limit under
-- parallel callers) is in scripts/db/media-concurrency.sh. Runs in a
-- rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- Runs `stmt`; fails unless it raises `state` (and, when given, `want_hint`).
create function pg_temp.expect_error(label text, stmt text, state text, want_hint text default null)
returns void
language plpgsql
as $$
declare
  v_state text;
  v_hint text;
  v_message text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_message = message_text;
    if v_state <> state or (want_hint is not null and v_hint is distinct from want_hint) then
      raise exception 'FAIL %: expected % %, got % % (%)', label, state, coalesce(want_hint, ''), v_state,
        coalesce(v_hint, ''), v_message;
    end if;
    return;
  end;
  raise exception 'FAIL %: no error (expected % %)', label, state, coalesce(want_hint, '');
end;
$$;

-- A fresh character_reference (or shot) job of Alice's in `p_status`,
-- reached through legal transitions only. Its subject is on a story of its
-- own (a fresh story, with an episode and a generated script version for a
-- shot), so the jobs these fixtures leave in progress never meet the
-- per-story in-flight limit (20261011174719_media_story_in_flight.sql),
-- which has its own tests below.
create function pg_temp.job_at(
  p_status text, p_kind text default 'character_reference', p_provider text default 'fake'
)
returns uuid
language plpgsql
as $$
declare
  v_story uuid;
  v_episode uuid;
  v_version uuid;
  v_subject uuid;
  v_job uuid;
begin
  insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
  values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'Job story', repeat('j', 30), 5, 60)
  returning id into v_story;
  if p_kind = 'character_reference' then
    insert into public.media_characters (user_id, story_id, display_name)
    values ('a1a1a1a1-0000-4000-8000-000000000001', v_story, 'Character ' || gen_random_uuid())
    returning id into v_subject;
    insert into public.media_jobs
      (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), p_kind, v_subject, 10, 50000, p_provider,
            'fake-model', 'v1', '{"prompt": "p"}')
    returning id into v_job;
  else
    insert into public.episodes (user_id, story_id, episode_number)
    values ('a1a1a1a1-0000-4000-8000-000000000001', v_story, 1)
    returning id into v_episode;
    insert into public.episode_versions
      (episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
    values (v_episode, 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 0, 'fake', 'm', 'v1', 'v1')
    returning id into v_version;
    update public.episode_versions
       set status = 'completed', content = '{"title": "J", "scenes": [{"number": 1}]}', script_text = 'J'
     where id = v_version;
    insert into public.media_shots
      (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
    values ('a1a1a1a1-0000-4000-8000-000000000001', v_story, v_episode, v_version, 1, 'Shot', 5, 'native')
    returning id into v_subject;
    insert into public.media_jobs
      (user_id, request_id, kind, shot_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), p_kind, v_subject, 100, 4000000, p_provider,
            'fake-model', 'v1', '{"prompt": "p"}')
    returning id into v_job;
  end if;

  if p_status = 'claimed' then return v_job; end if;
  update public.media_jobs set status = 'queued' where id = v_job;
  if p_status = 'queued' then return v_job; end if;
  if p_status = 'cancelled' then
    update public.media_jobs set status = 'cancelled' where id = v_job;
    return v_job;
  end if;
  update public.media_jobs set status = 'running', lease_owner = 'fixture', lease_expires_at = now() + interval '2 minutes'
   where id = v_job;
  if p_status = 'running' then return v_job; end if;
  if p_status = 'provider_processing' then
    update public.media_jobs
       set status = 'provider_processing', provider_task_id = 'task-' || v_job::text, submitted_at = now()
     where id = v_job;
  elsif p_status = 'reconciling' then
    update public.media_jobs set status = 'reconciling' where id = v_job;
  elsif p_status = 'failed' then
    update public.media_jobs set status = 'failed', error_code = 'PROVIDER_FAILED' where id = v_job;
  elsif p_status = 'completed' then
    update public.media_jobs set status = 'completed', output_asset_id = pg_temp.asset_for(v_job) where id = v_job;
  else
    raise exception 'job_at: unknown status %', p_status;
  end if;
  return v_job;
end;
$$;

-- A ready asset produced by `p_job` (for its subject and kind).
create function pg_temp.asset_for(p_job uuid)
returns uuid
language plpgsql
as $$
declare
  j record;
  v_story uuid;
  v_id uuid;
  v_video boolean;
begin
  select * into j from public.media_jobs where id = p_job;
  if j.character_id is not null then
    select story_id into v_story from public.media_characters where id = j.character_id;
  else
    select story_id into v_story from public.media_shots where id = j.shot_id;
  end if;
  v_video := j.kind = 'video_clip';
  insert into public.media_assets
    (user_id, story_id, kind, character_id, shot_id, job_id, bucket, path, mime, byte_size, width, height,
     duration_ms, video_codec, has_audio, sha256, provider, model)
  values (j.user_id, v_story, j.kind, j.character_id, j.shot_id, j.id, 'media',
          'test/' || gen_random_uuid() || case when v_video then '.mp4' else '.png' end,
          case when v_video then 'video/mp4' else 'image/png' end, 1000, 720, 1280,
          case when v_video then 5000 end, case when v_video then 'avc1' end, case when v_video then true end,
          repeat('ab', 32), j.provider, j.model)
  returning id into v_id;
  return v_id;
end;
$$;

grant execute on function pg_temp.expect_error(text, text, text, text) to authenticated, anon, service_role;
grant execute on function pg_temp.job_at(text, text, text) to service_role;
grant execute on function pg_temp.asset_for(uuid) to service_role;


-- ------------------------------------------------------------------ fixtures
insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story', repeat('p', 30), 5, 60),
  ('a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story Two', repeat('p', 30), 5, 60),
  ('b0000000-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(),
   'Bob Story', repeat('b', 30), 5, 60);
insert into public.episodes (id, user_id, story_id, episode_number) values
  ('a0000000-0000-4000-8000-0000000e0a11', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 1),
  ('a0000000-0000-4000-8000-0000000e0a12', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 2),
  ('a0000000-0000-4000-8000-0000000e0a21', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', 1),
  ('b0000000-0000-4000-8000-0000000e0b11', 'b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000005b1', 1);

set local role service_role;

insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version) values
  ('a0000000-0000-4000-8000-00000000f5a1', 'a0000000-0000-4000-8000-0000000005a1',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('a0000000-0000-4000-8000-00000000f5a2', 'a0000000-0000-4000-8000-0000000005a2',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('b0000000-0000-4000-8000-00000000f5b1', 'b0000000-0000-4000-8000-0000000005b1',
   'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'story', '{}', 'v1', 'v1');
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}';

-- Script versions. Episode A1E1: ev01 a generated episode (scenes 1-3), ev02 a
-- regenerated scene, ev03 a free edit, ev04 failed, ev05 completed without
-- scenes, ev06 still processing. A1E2: ev11. A2E1: ev21. Bob's B1E1: evb1.
create function pg_temp.add_version(p_id uuid, p_episode uuid, p_user uuid, p_kind text, p_end text, p_content jsonb)
returns void
language plpgsql
as $$
begin
  insert into public.episode_versions
    (id, episode_id, user_id, request_id, kind, target, credits_charged, provider, model, prompt_version, schema_version)
  values (p_id, p_episode, p_user, gen_random_uuid(), p_kind, case when p_kind = 'scene' then 2 end, 0,
          case when p_kind <> 'edit' then 'fake' end, case when p_kind <> 'edit' then 'm' end, 'v1', 'v1');
  if p_end = 'completed' then
    update public.episode_versions set status = 'completed', content = p_content, script_text = 'EPISODE'
     where id = p_id;
  elsif p_end = 'failed' then
    update public.episode_versions set status = 'failed', error_code = 'TIMEOUT' where id = p_id;
  end if;
end;
$$;
grant execute on function pg_temp.add_version(uuid, uuid, uuid, text, text, jsonb) to service_role;

select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a01', 'a0000000-0000-4000-8000-0000000e0a11',
  'a1a1a1a1-0000-4000-8000-000000000001', 'episode', 'completed',
  '{"title": "E1", "scenes": [{"number": 1}, {"number": 2}, {"number": 3}]}') \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a02', 'a0000000-0000-4000-8000-0000000e0a11',
  'a1a1a1a1-0000-4000-8000-000000000001', 'scene', 'completed',
  '{"title": "E1", "scenes": [{"number": 1}, {"number": 2}, {"number": 3}]}') \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a03', 'a0000000-0000-4000-8000-0000000e0a11',
  'a1a1a1a1-0000-4000-8000-000000000001', 'edit', 'completed',
  '{"title": "E1", "scenes": [{"number": 1}, {"number": 2}, {"number": 3}]}') \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a04', 'a0000000-0000-4000-8000-0000000e0a11',
  'a1a1a1a1-0000-4000-8000-000000000001', 'episode', 'failed', null) \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a05', 'a0000000-0000-4000-8000-0000000e0a11',
  'a1a1a1a1-0000-4000-8000-000000000001', 'episode', 'completed', '{"title": "No scenes"}') \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a06', 'a0000000-0000-4000-8000-0000000e0a11',
  'a1a1a1a1-0000-4000-8000-000000000001', 'episode', 'processing', null) \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a11', 'a0000000-0000-4000-8000-0000000e0a12',
  'a1a1a1a1-0000-4000-8000-000000000001', 'episode', 'completed', '{"title": "E2", "scenes": [{"number": 1}]}') \g /dev/null
select pg_temp.add_version('a0000000-0000-4000-8000-0000000e5a21', 'a0000000-0000-4000-8000-0000000e0a21',
  'a1a1a1a1-0000-4000-8000-000000000001', 'episode', 'completed', '{"title": "E1", "scenes": [{"number": 1}]}') \g /dev/null
select pg_temp.add_version('b0000000-0000-4000-8000-0000000e5b01', 'b0000000-0000-4000-8000-0000000e0b11',
  'b2b2b2b2-0000-4000-8000-000000000002', 'episode', 'completed', '{"title": "B1", "scenes": [{"number": 1}]}') \g /dev/null

-- Characters: C1-C4 on Alice's first story, C5 on her second, CB Bob's.
insert into public.media_characters (id, user_id, story_id, display_name, appearance, linked_story_version_id) values
  ('a0000000-0000-4000-8000-0000000c0001', 'a1a1a1a1-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-0000000005a1', '  Mei Lin ', 'Short black hair', 'a0000000-0000-4000-8000-00000000f5a1'),
  ('a0000000-0000-4000-8000-0000000c0002', 'a1a1a1a1-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-0000000005a1', 'Jun', '', null),
  ('a0000000-0000-4000-8000-0000000c0003', 'a1a1a1a1-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-0000000005a1', 'Lan', '', null),
  ('a0000000-0000-4000-8000-0000000c0004', 'a1a1a1a1-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-0000000005a1', 'Bo', '', null),
  ('a0000000-0000-4000-8000-0000000c0005', 'a1a1a1a1-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-0000000005a2', 'Mei Lin', '', null),
  ('b0000000-0000-4000-8000-0000000c0001', 'b2b2b2b2-0000-4000-8000-000000000002',
   'b0000000-0000-4000-8000-0000000005b1', 'Kai', '', null);

-- Shots: S1 (scene 1) and S2 (scene 2) of ev01; Bob's SB of evb1.
insert into public.media_shots
  (id, user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode) values
  ('a0000000-0000-4000-8000-0000000d0001', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
   'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a01', 1, 'Mei at the window', 5, 'native'),
  ('a0000000-0000-4000-8000-0000000d0002', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
   'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a01', 2, 'Jun runs', 8, 'off'),
  ('b0000000-0000-4000-8000-0000000d0001', 'b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000005b1',
   'b0000000-0000-4000-8000-0000000e0b11', 'b0000000-0000-4000-8000-0000000e5b01', 1, 'Kai waits', 5, 'native');
insert into public.media_shot_characters (shot_id, character_id, user_id) values
  ('a0000000-0000-4000-8000-0000000d0001', 'a0000000-0000-4000-8000-0000000c0001', 'a1a1a1a1-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-0000000d0001', 'b0000000-0000-4000-8000-0000000c0001', 'b2b2b2b2-0000-4000-8000-000000000002');

-- Jobs: JA1 Alice's keyframe for S1 and JA2 her reference for C1 (both
-- completed, with assets AA1/AC1); JB1 Bob's keyframe for SB (queued, with an
-- asset AB1).
insert into public.media_jobs
  (id, user_id, request_id, kind, character_id, shot_id, credits_charged, estimate_usd_micros, provider, model,
   price_version, input) values
  ('a0000000-0000-4000-8000-0000000b0001', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000aa01',
   'keyframe', null, 'a0000000-0000-4000-8000-0000000d0001', 10, 50400, 'fake', 'fake-image', 'v1', '{"prompt": "k"}'),
  ('a0000000-0000-4000-8000-0000000b0002', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000aa02',
   'character_reference', 'a0000000-0000-4000-8000-0000000c0001', null, 10, 50400, 'fake', 'fake-image', 'v1',
   '{"prompt": "r"}'),
  ('b0000000-0000-4000-8000-0000000b0001', 'b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-00000000bb01',
   'keyframe', null, 'b0000000-0000-4000-8000-0000000d0001', 10, 50400, 'fake', 'fake-image', 'v1', '{"prompt": "b"}');
update public.media_jobs set status = 'queued';
update public.media_jobs set status = 'running', lease_owner = 'fixture', lease_expires_at = now() + interval '2 minutes'
 where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
insert into public.media_assets
  (id, user_id, story_id, kind, character_id, shot_id, job_id, bucket, path, mime, byte_size, width, height, sha256,
   provider, model) values
  ('a0000000-0000-4000-8000-0000000fa001', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
   'keyframe', null, 'a0000000-0000-4000-8000-0000000d0001', 'a0000000-0000-4000-8000-0000000b0001', 'media',
   'alice/kf1.png', 'image/png', 2048, 768, 1376, repeat('1', 64), 'fake', 'fake-image'),
  ('a0000000-0000-4000-8000-0000000fa002', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
   'character_reference', 'a0000000-0000-4000-8000-0000000c0001', null, 'a0000000-0000-4000-8000-0000000b0002', 'media',
   'alice/ref1.jpg', 'image/jpeg', 4096, 1536, 2752, repeat('2', 64), 'fake', 'fake-image'),
  ('b0000000-0000-4000-8000-0000000fb001', 'b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000005b1',
   'keyframe', null, 'b0000000-0000-4000-8000-0000000d0001', 'b0000000-0000-4000-8000-0000000b0001', 'media',
   'bob/kf1.png', 'image/png', 2048, 768, 1376, repeat('3', 64), 'fake', 'fake-image');
update public.media_jobs set status = 'completed', output_asset_id = 'a0000000-0000-4000-8000-0000000fa001', actual_usd_micros = 50400
 where id = 'a0000000-0000-4000-8000-0000000b0001';
update public.media_jobs set status = 'completed', output_asset_id = 'a0000000-0000-4000-8000-0000000fa002'
 where id = 'a0000000-0000-4000-8000-0000000b0002';
update public.media_characters set approved_asset_id = 'a0000000-0000-4000-8000-0000000fa002'
 where id = 'a0000000-0000-4000-8000-0000000c0001';
update public.media_shots set keyframe_asset_id = 'a0000000-0000-4000-8000-0000000fa001'
 where id = 'a0000000-0000-4000-8000-0000000d0001';
-- Deferred keys hold.
set constraints all immediate;
set constraints all deferred;
reset role;

do $$
begin
  assert (select status from public.media_jobs where id = 'a0000000-0000-4000-8000-0000000b0001') = 'completed';
  assert (select lease_owner is null and lease_expires_at is null and next_run_at is null and completed_at = now()
            from public.media_jobs where id = 'a0000000-0000-4000-8000-0000000b0001'),
    'a settled job has no lease or schedule and is stamped';
  raise notice 'PASS fixtures: characters, shots, jobs and assets for Alice and Bob';
end $$;


-- ------------------------------------------------------------------ access
-- Server-side columns per table (must exist, must be unreadable).
create function pg_temp.hidden_columns()
returns table (tbl text, col text)
language sql
as $$
  values
    ('media_jobs', 'request_id'), ('media_jobs', 'provider'), ('media_jobs', 'model'), ('media_jobs', 'price_version'),
    ('media_jobs', 'input'), ('media_jobs', 'provider_task_id'), ('media_jobs', 'attempts'), ('media_jobs', 'next_run_at'),
    ('media_jobs', 'lease_owner'), ('media_jobs', 'lease_expires_at'), ('media_jobs', 'deadline_at'),
    ('media_jobs', 'reconcile_until'), ('media_jobs', 'estimate_usd_micros'), ('media_jobs', 'actual_usd_micros'),
    ('media_assets', 'bucket'), ('media_assets', 'path'), ('media_assets', 'sha256'), ('media_assets', 'provider'),
    ('media_assets', 'model')
$$;
grant execute on function pg_temp.hidden_columns() to authenticated;

do $$
declare
  t text;
begin
  -- Exactly the readable columns (both ways), per table.
  assert (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = 'public.media_jobs'::regclass and a.attnum > 0 and not a.attisdropped
             and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
         = array['character_id', 'completed_at', 'created_at', 'credits_charged', 'credits_refunded', 'error_code',
                 'error_retryable', 'id', 'kind', 'location_id', 'output_asset_id', 'shot_id', 'status', 'submitted_at',
                 'updated_at', 'user_id'],
    'job columns users read';
  assert (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = 'public.media_assets'::regclass and a.attnum > 0 and not a.attisdropped
             and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
         = array['byte_size', 'character_id', 'created_at', 'duration_ms', 'has_audio', 'height', 'id', 'job_id', 'kind',
                 'location_id', 'mime', 'shot_id', 'status', 'story_id', 'user_id', 'video_codec', 'width'],
    'asset columns users read';
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters'] loop
    assert not exists (
      select 1 from pg_attribute a
       where a.attrelid = format('public.%I', t)::regclass and a.attnum > 0 and not a.attisdropped
         and not has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
    ), format('every column of %s is readable by its owner', t);
  end loop;
  -- Never a table-level grant, never a write, never anything for anon.
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets',
                           'media_storage_tombstones', 'media_spend_reservations', 'media_access'] loop
    assert not has_table_privilege('authenticated', format('public.%I', t), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
      format('authenticated writes nothing in %s', t);
    assert not has_any_column_privilege('authenticated', format('public.%I', t), 'INSERT,UPDATE,REFERENCES'),
      format('authenticated writes no column of %s', t);
    assert not has_any_column_privilege('anon', format('public.%I', t), 'SELECT,INSERT,UPDATE,REFERENCES')
       and not has_table_privilege('anon', format('public.%I', t), 'DELETE,TRUNCATE,TRIGGER'),
      format('anon has nothing on %s', t);
    assert has_table_privilege('service_role', format('public.%I', t), 'SELECT')
       and has_table_privilege('service_role', format('public.%I', t), 'INSERT')
       and has_table_privilege('service_role', format('public.%I', t), 'UPDATE')
       and has_table_privilege('service_role', format('public.%I', t), 'DELETE'),
      format('service_role reads and writes %s', t);
    assert (select relrowsecurity from pg_class where oid = format('public.%I', t)::regclass), format('RLS on %s', t);
  end loop;
  foreach t in array array['media_storage_tombstones', 'media_spend_reservations', 'media_access'] loop
    assert not has_any_column_privilege('authenticated', format('public.%I', t), 'SELECT'),
      format('%s is server-only', t);
  end loop;
  raise notice 'PASS users read only the listed media columns, write nothing; anon has nothing; server tables are server-only';
end $$;

-- The anonymous-session guard: one restrictive FOR ALL policy per user media
-- table, with exactly the condition of every other copy.
do $$
declare
  t text;
begin
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets'] loop
    assert (select count(*) from pg_policy p
             where p.polrelid = format('public.%I', t)::regclass and p.polname = 'Anonymous sessions have no access'
               and not p.polpermissive and p.polcmd = '*' and p.polroles = array['authenticated'::regrole::oid]
               and pg_get_expr(p.polqual, p.polrelid) = pg_get_expr(p.polwithcheck, p.polrelid)
               and pg_get_expr(p.polqual, p.polrelid) = (
                 select pg_get_expr(g.polqual, g.polrelid) from pg_policy g
                  where g.polrelid = 'public.profiles'::regclass and g.polname = 'Anonymous sessions have no access')) = 1,
      format('%s has the anonymous guard', t);
    assert (select count(*) from pg_policy p where p.polrelid = format('public.%I', t)::regclass and p.polpermissive) = 1,
      format('%s has one permissive policy (owner reads)', t);
  end loop;
  foreach t in array array['media_storage_tombstones', 'media_spend_reservations', 'media_access'] loop
    assert not exists (select 1 from pg_policy p where p.polrelid = format('public.%I', t)::regclass),
      format('%s has no policies', t);
  end loop;
  raise notice 'PASS every user media table has the identical anonymous guard and one owner policy';
end $$;

-- Alice as a signed-in user.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
declare
  t text;
  h record;
  n bigint;
begin
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets'] loop
    execute format('select count(*) from public.%I where user_id <> %L', t, 'a1a1a1a1-0000-4000-8000-000000000001') into n;
    assert n = 0, format('Alice sees nobody else''s %s', t);
    execute format('select count(*) from public.%I', t) into n;
    assert n >= 1, format('Alice reads her own %s', t);
  end loop;
  assert (select count(*) from public.media_characters) = 5;
  assert (select name_key from public.media_characters where id = 'a0000000-0000-4000-8000-0000000c0001') = 'mei lin';
  assert (select status from public.media_jobs where id = 'a0000000-0000-4000-8000-0000000b0001') = 'completed';
  assert (select mime from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fa002') = 'image/jpeg';
  -- The shot revision the page sends back with a start (a pointer change didn't bump it).
  assert (select revision from public.media_shots where id = 'a0000000-0000-4000-8000-0000000d0001') = 1,
    'Alice reads her shot''s revision';

  for h in select * from pg_temp.hidden_columns() loop
    perform pg_temp.expect_error(format('Alice reads %s.%s', h.tbl, h.col),
      format('select %I from public.%I', h.col, h.tbl), '42501');
  end loop;
  perform pg_temp.expect_error('select * from media_jobs', 'select * from public.media_jobs', '42501');
  perform pg_temp.expect_error('select * from media_assets', 'select * from public.media_assets', '42501');
  perform pg_temp.expect_error('read tombstones', 'select count(*) from public.media_storage_tombstones', '42501');
  perform pg_temp.expect_error('read spend', 'select count(*) from public.media_spend_reservations', '42501');
  perform pg_temp.expect_error('read media access', 'select count(*) from public.media_access', '42501');

  -- No writes, not even on her own rows.
  perform pg_temp.expect_error('insert a character', $s$
    insert into public.media_characters (user_id, story_id, display_name)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'Hacker') $s$, '42501');
  perform pg_temp.expect_error('approve a reference', $s$
    update public.media_characters set approved_asset_id = null where id = 'a0000000-0000-4000-8000-0000000c0001' $s$, '42501');
  perform pg_temp.expect_error('edit a shot prompt', $s$
    update public.media_shots set prompt = 'x' where id = 'a0000000-0000-4000-8000-0000000d0001' $s$, '42501');
  perform pg_temp.expect_error('set a shot revision', $s$
    update public.media_shots set revision = 1 where id = 'a0000000-0000-4000-8000-0000000d0001' $s$, '42501');
  perform pg_temp.expect_error('approve a keyframe', $s$
    update public.media_shots set keyframe_asset_id = null where id = 'a0000000-0000-4000-8000-0000000d0001' $s$, '42501');
  perform pg_temp.expect_error('select a take', $s$
    update public.media_shots set selected_take_asset_id = null where id = 'a0000000-0000-4000-8000-0000000d0001' $s$,
    '42501');
  perform pg_temp.expect_error('remove a shot', $s$
    delete from public.media_shots where id = 'a0000000-0000-4000-8000-0000000d0002' $s$, '42501');
  perform pg_temp.expect_error('link a character', $s$
    insert into public.media_shot_characters (shot_id, character_id, user_id)
    values ('a0000000-0000-4000-8000-0000000d0002', 'a0000000-0000-4000-8000-0000000c0002',
            'a1a1a1a1-0000-4000-8000-000000000001') $s$, '42501');
  perform pg_temp.expect_error('create a job', $s$
    insert into public.media_jobs (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros,
                                   provider, model, price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'character_reference',
            'a0000000-0000-4000-8000-0000000c0002', 1, 0, 'fake', 'm', 'v1', '{}') $s$, '42501');
  perform pg_temp.expect_error('refund a job', $s$
    update public.media_jobs set credits_refunded = true where id = 'a0000000-0000-4000-8000-0000000b0001' $s$, '42501');
  perform pg_temp.expect_error('delete a job', $s$
    delete from public.media_jobs where id = 'a0000000-0000-4000-8000-0000000b0001' $s$, '42501');
  perform pg_temp.expect_error('register an asset', $s$
    insert into public.media_assets (user_id, story_id, kind, character_id, bucket, path, mime, byte_size, width,
                                     height, sha256)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'character_reference',
            'a0000000-0000-4000-8000-0000000c0002', 'media', 'bob/kf1.png', 'image/png', 1, 1, 1, repeat('0', 64)) $s$,
    '42501');
  perform pg_temp.expect_error('delete an asset', $s$
    delete from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fa001' $s$, '42501');
  perform pg_temp.expect_error('write a tombstone', $s$
    insert into public.media_storage_tombstones (bucket, path) values ('media', 'x') $s$, '42501');
  perform pg_temp.expect_error('write spend', $s$
    insert into public.media_spend_reservations (job_id, user_id, day, month, estimate_micros)
    values (gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001', current_date,
            date_trunc('month', current_date)::date, 1) $s$, '42501');
  perform pg_temp.expect_error('lease jobs', $s$ select * from public.media_claim_jobs('w', 1, 60, '{}') $s$, '42501');
  perform pg_temp.expect_error('reserve spend', $s$
    select public.media_reserve_spend(gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001', 1, 9, 9, 9, 9) $s$,
    '42501');
  perform pg_temp.expect_error('finalize spend', $s$ select public.media_finalize_spend(gen_random_uuid(), 0, false) $s$,
    '42501');
  perform pg_temp.expect_error('extend spend', $s$
    select public.media_extend_spend(gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001', 1, 9, 9, 9, 9) $s$,
    '42501');
  raise notice 'PASS an owner reads her media rows (listed columns only) and can write none of them';
end $$;

-- Bob sees none of Alice's rows; an anonymous session of Alice's sees nothing.
select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null
do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets'] loop
    execute format('select count(*) from public.%I where user_id = %L', t, 'a1a1a1a1-0000-4000-8000-000000000001') into n;
    assert n = 0, format('Bob reads none of Alice''s %s', t);
    execute format('select count(*) from public.%I', t) into n;
    assert n = 1, format('Bob reads his one %s row', t);
  end loop;
  assert not exists (select 1 from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fa001'),
    'an asset id of another user finds nothing';
  raise notice 'PASS other users see none of the rows';
end $$;

select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": true}', true) \g /dev/null
do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets'] loop
    execute format('select count(*) from public.%I', t) into n;
    assert n = 0, format('an anonymous session read %s', t);
  end loop;
  raise notice 'PASS an anonymous session reads none of its own media rows';
end $$;

reset role;
set local role anon;
do $$
declare
  t text;
begin
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets',
                           'media_storage_tombstones', 'media_spend_reservations', 'media_access'] loop
    perform pg_temp.expect_error(format('anon reads %s', t), format('select count(*) from public.%I', t), '42501');
  end loop;
  raise notice 'PASS anon reads no media table';
end $$;
reset role;


-- ------------------------------------------------------------ media_access
-- Invite-only media access: the service role grants, reads, changes and
-- revokes rows; users (signed in, anonymous sessions, anon) can't read or
-- write any row, not even their own; RLS has no policies, so even a grant
-- made by mistake would show no rows.
set local role service_role;
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  bob constant uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
begin
  insert into public.media_access (user_id, granted_by) values (alice, 'ops: initial invite');
  insert into public.media_access (user_id) values (bob);
  assert (select count(*) from public.media_access) = 2, 'the service role reads every row';
  assert (select granted_at = now() and granted_by is null from public.media_access where user_id = bob),
    'granted now, by nobody in particular';
  update public.media_access set granted_by = repeat('g', 80) where user_id = bob;
  assert (select char_length(granted_by) = 80 from public.media_access where user_id = bob), '80 characters fit';
  perform pg_temp.expect_error('granted_by over 80 characters', format(
    'update public.media_access set granted_by = repeat(%L, 81) where user_id = %L', 'g', bob), '23514');
  perform pg_temp.expect_error('granted twice', format('insert into public.media_access (user_id) values (%L)', alice),
    '23505');
  perform pg_temp.expect_error('a user that doesn''t exist',
    'insert into public.media_access (user_id) values (gen_random_uuid())', '23503');
  perform pg_temp.expect_error('no user', 'insert into public.media_access (user_id) values (null)', '23502');
  -- Revoked and granted again.
  delete from public.media_access where user_id = alice;
  assert not exists (select 1 from public.media_access where user_id = alice), 'revoked';
  insert into public.media_access (user_id, granted_by) values (alice, 'ops');
  assert (select count(*) from public.media_access) = 2;
  raise notice 'PASS the service role grants, reads, changes and revokes media access; key, bounds and user hold';
end $$;

-- Video testers (20261011120806_media_video.sql): an invitation alone isn't
-- one; the service role sets and clears the flag; it is never null.
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  bob constant uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
begin
  assert (select bool_and(not video_tester) from public.media_access), 'an invitation is not a video tester by default';
  assert (select count(*) from public.media_access) = 2;
  assert exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.media_access'::regclass and a.attname = 'video_tester' and a.attnotnull
                    and pg_get_expr((select d.adbin from pg_attrdef d where d.adrelid = a.attrelid and d.adnum = a.attnum),
                                    a.attrelid) = 'false'),
    'video_tester is not null, default false';
  update public.media_access set video_tester = true where user_id = alice;
  assert (select video_tester from public.media_access where user_id = alice), 'the service role makes Alice a tester';
  assert not (select video_tester from public.media_access where user_id = bob), 'Bob stays invited only';
  perform pg_temp.expect_error('a null flag', format('update public.media_access set video_tester = null where user_id = %L',
    bob), '23502');
  -- A new invitation can be a tester from the start; clearing the flag keeps the invitation.
  delete from public.media_access where user_id = bob;
  insert into public.media_access (user_id, granted_by, video_tester) values (bob, 'ops: video spike', true);
  assert (select video_tester from public.media_access where user_id = bob);
  update public.media_access set video_tester = false where user_id = bob;
  assert exists (select 1 from public.media_access where user_id = bob and not video_tester), 'still invited';
  raise notice 'PASS video testers: false by default, never null, set and cleared by the service role';
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null
do $$
begin
  perform pg_temp.expect_error('Alice reads media access', 'select count(*) from public.media_access', '42501');
  perform pg_temp.expect_error('Alice reads her own access row', $s$
    select user_id from public.media_access where user_id = 'a1a1a1a1-0000-4000-8000-000000000001' $s$, '42501');
  perform pg_temp.expect_error('Alice grants herself access', $s$
    insert into public.media_access (user_id) values ('a1a1a1a1-0000-4000-8000-000000000001')
    on conflict do nothing $s$, '42501');
  perform pg_temp.expect_error('Alice grants Bob access', $s$
    insert into public.media_access (user_id) values ('b2b2b2b2-0000-4000-8000-000000000002') $s$, '42501');
  perform pg_temp.expect_error('Alice edits an access row', $s$
    update public.media_access set granted_by = 'me' $s$, '42501');
  perform pg_temp.expect_error('Alice revokes Bob''s access', $s$
    delete from public.media_access where user_id = 'b2b2b2b2-0000-4000-8000-000000000002' $s$, '42501');
  perform pg_temp.expect_error('Alice empties media access', 'truncate public.media_access', '42501');
  perform pg_temp.expect_error('Alice reads her video tester flag', $s$
    select video_tester from public.media_access where user_id = 'a1a1a1a1-0000-4000-8000-000000000001' $s$, '42501');
  perform pg_temp.expect_error('Bob''s flag through Alice', 'select count(*) from public.media_access where video_tester',
    '42501');
  perform pg_temp.expect_error('Alice makes Bob a video tester', $s$
    update public.media_access set video_tester = true where user_id = 'b2b2b2b2-0000-4000-8000-000000000002' $s$, '42501');
  perform pg_temp.expect_error('Alice invites herself as a video tester', $s$
    insert into public.media_access (user_id, video_tester) values ('a1a1a1a1-0000-4000-8000-000000000001', true)
    on conflict (user_id) do update set video_tester = true $s$, '42501');
  raise notice 'PASS a signed-in user can''t read or write media access, not even her own row or her video tester flag';
end $$;

select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": true}', true) \g /dev/null
do $$
begin
  perform pg_temp.expect_error('an anonymous session reads media access', 'select count(*) from public.media_access',
    '42501');
  perform pg_temp.expect_error('an anonymous session grants itself access', $s$
    insert into public.media_access (user_id) values ('a1a1a1a1-0000-4000-8000-000000000001') $s$, '42501');
  perform pg_temp.expect_error('an anonymous session makes itself a video tester', $s$
    update public.media_access set video_tester = true $s$, '42501');
  raise notice 'PASS an anonymous session can''t read or write media access';
end $$;
reset role;

set local role anon;
do $$
begin
  perform pg_temp.expect_error('anon grants access', $s$
    insert into public.media_access (user_id) values ('a1a1a1a1-0000-4000-8000-000000000001') $s$, '42501');
  perform pg_temp.expect_error('anon revokes access', 'delete from public.media_access', '42501');
  perform pg_temp.expect_error('anon reads video testers', 'select user_id from public.media_access where video_tester',
    '42501');
  perform pg_temp.expect_error('anon makes a video tester', 'update public.media_access set video_tester = true', '42501');
  raise notice 'PASS anon can''t write media access';
end $$;
reset role;

-- Defense in depth: RLS with no policies hides every row even from a role
-- that was granted SELECT by mistake (granted and taken back right here).
grant select on public.media_access to authenticated;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.media_access) = 0, 'no policy, no rows';
  assert (select count(*) from public.media_access where video_tester) = 0, 'not even who the video testers are';
  raise notice 'PASS media access has no policies: a mistaken grant still shows no rows';
end $$;
reset role;
revoke select on public.media_access from authenticated;
do $$
begin
  assert not has_any_column_privilege('authenticated', 'public.media_access', 'SELECT'), 'the test grant is gone';
end $$;


-- -------------------------------------------------------------- characters
set local role service_role;
do $$
begin
  assert (select name_key from public.media_characters where id = 'a0000000-0000-4000-8000-0000000c0005') = 'mei lin',
    'the same name on another story';
  -- The key is computed, whatever the writer passes.
  insert into public.media_characters (id, user_id, story_id, display_name, name_key)
  values ('a0000000-0000-4000-8000-0000000c0099', 'a1a1a1a1-0000-4000-8000-000000000001',
          'a0000000-0000-4000-8000-0000000005a2', 'Old Wu', 'someone else');
  assert (select name_key from public.media_characters where id = 'a0000000-0000-4000-8000-0000000c0099') = 'old wu';
  perform pg_temp.expect_error('the same name twice on a story', $s$
    insert into public.media_characters (user_id, story_id, display_name)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'MEI LIN') $s$, '23505');
  perform pg_temp.expect_error('Bob''s character on Alice''s story', $s$
    insert into public.media_characters (user_id, story_id, display_name)
    values ('b2b2b2b2-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000005a1', 'Spy') $s$, '23503');
  perform pg_temp.expect_error('linked to another story''s version', $s$
    insert into public.media_characters (user_id, story_id, display_name, linked_story_version_id)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'Linked',
            'a0000000-0000-4000-8000-00000000f5a2') $s$, '23503');
  perform pg_temp.expect_error('blank name', $s$
    insert into public.media_characters (user_id, story_id, display_name)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', '   ') $s$, '23514');
  perform pg_temp.expect_error('81-character name', $s$
    insert into public.media_characters (user_id, story_id, display_name)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', repeat('n', 81)) $s$, '23514');
  perform pg_temp.expect_error('601-character appearance', $s$
    update public.media_characters set appearance = repeat('a', 601) where id = 'a0000000-0000-4000-8000-0000000c0002' $s$,
    '23514');
  perform pg_temp.expect_error('401-character wardrobe', $s$
    update public.media_characters set wardrobe = repeat('w', 401) where id = 'a0000000-0000-4000-8000-0000000c0002' $s$,
    '23514');
  perform pg_temp.expect_error('401-character traits', $s$
    update public.media_characters set consistent_traits = repeat('t', 401)
     where id = 'a0000000-0000-4000-8000-0000000c0002' $s$, '23514');
  update public.media_characters
     set appearance = repeat('a', 600), wardrobe = repeat('w', 400), consistent_traits = repeat('t', 400),
         profile_revision = 2, display_name = 'JUN '
   where id = 'a0000000-0000-4000-8000-0000000c0002';
  assert (select name_key from public.media_characters where id = 'a0000000-0000-4000-8000-0000000c0002') = 'jun',
    'a case-only rename keeps the key';
  perform pg_temp.expect_error('rename to another character', $s$
    update public.media_characters set display_name = 'Jin' where id = 'a0000000-0000-4000-8000-0000000c0002' $s$,
    'P0001', 'media_character_immutable');
  perform pg_temp.expect_error('move to another story', $s$
    update public.media_characters set story_id = 'a0000000-0000-4000-8000-0000000005a2'
     where id = 'a0000000-0000-4000-8000-0000000c0002' $s$, 'P0001', 'media_character_immutable');
  perform pg_temp.expect_error('change owner', $s$
    update public.media_characters set user_id = 'b2b2b2b2-0000-4000-8000-000000000002'
     where id = 'a0000000-0000-4000-8000-0000000c0002' $s$, 'P0001', 'media_character_immutable');
  perform pg_temp.expect_error('change the key', $s$
    update public.media_characters set name_key = 'x' where id = 'a0000000-0000-4000-8000-0000000c0002' $s$,
    'P0001', 'media_character_immutable');
  perform pg_temp.expect_error('revision goes back', $s$
    update public.media_characters set profile_revision = 1 where id = 'a0000000-0000-4000-8000-0000000c0002' $s$,
    'P0001', 'media_character_immutable');
  raise notice 'PASS characters: computed name key, unique per story, bounded, same owner/story, identity fixed';
end $$;

do $$
begin
  perform pg_temp.expect_error('approve another character''s reference', $s$
    update public.media_characters set approved_asset_id = 'a0000000-0000-4000-8000-0000000fa002'
     where id = 'a0000000-0000-4000-8000-0000000c0002' $s$, 'P0001', 'media_asset_pointer');
  perform pg_temp.expect_error('approve a keyframe as a reference', $s$
    update public.media_characters set approved_asset_id = 'a0000000-0000-4000-8000-0000000fa001'
     where id = 'a0000000-0000-4000-8000-0000000c0001' $s$, 'P0001', 'media_asset_pointer');
  perform pg_temp.expect_error('approve an asset that doesn''t exist', $s$
    update public.media_characters set approved_asset_id = gen_random_uuid()
     where id = 'a0000000-0000-4000-8000-0000000c0001' $s$, 'P0001', 'media_asset_pointer');
  perform pg_temp.expect_error('approve Bob''s asset', $s$
    update public.media_characters set approved_asset_id = 'b0000000-0000-4000-8000-0000000fb001'
     where id = 'a0000000-0000-4000-8000-0000000c0001' $s$, 'P0001', 'media_asset_pointer');
  update public.media_characters set approved_asset_id = null where id = 'a0000000-0000-4000-8000-0000000c0001';
  update public.media_characters set approved_asset_id = 'a0000000-0000-4000-8000-0000000fa002'
   where id = 'a0000000-0000-4000-8000-0000000c0001';
  raise notice 'PASS the approved reference is a ready reference image of the same character';
end $$;


-- ------------------------------------------------------------------- shots
do $$
declare
  shot text := $s$
    insert into public.media_shots
      (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
    values (%L, %L, %L, %L, %s, 'p', 5, 'off') $s$;
  alice constant text := 'a1a1a1a1-0000-4000-8000-000000000001';
  a1 constant text := 'a0000000-0000-4000-8000-0000000005a1';
  a1e1 constant text := 'a0000000-0000-4000-8000-0000000e0a11';
begin
  perform pg_temp.expect_error('a processing version', format(shot, alice, a1, a1e1,
    'a0000000-0000-4000-8000-0000000e5a06', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('a failed version', format(shot, alice, a1, a1e1,
    'a0000000-0000-4000-8000-0000000e5a04', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('an edited version', format(shot, alice, a1, a1e1,
    'a0000000-0000-4000-8000-0000000e5a03', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('another user''s version', format(shot, alice, 'b0000000-0000-4000-8000-0000000005b1',
    'b0000000-0000-4000-8000-0000000e0b11', 'b0000000-0000-4000-8000-0000000e5b01', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('Alice''s story, Bob''s version', format(shot, alice, a1,
    'b0000000-0000-4000-8000-0000000e0b11', 'b0000000-0000-4000-8000-0000000e5b01', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('Bob pinning Alice''s version', format(shot, 'b2b2b2b2-0000-4000-8000-000000000002',
    'b0000000-0000-4000-8000-0000000005b1', a1e1, 'a0000000-0000-4000-8000-0000000e5a01', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('an episode of another story', format(shot, alice, a1,
    'a0000000-0000-4000-8000-0000000e0a21', 'a0000000-0000-4000-8000-0000000e5a21', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('a version of another episode', format(shot, alice, a1, a1e1,
    'a0000000-0000-4000-8000-0000000e5a11', 1), 'P0001', 'media_shot_version');
  perform pg_temp.expect_error('a version that doesn''t exist', format(shot, alice, a1, a1e1, gen_random_uuid(), 1),
    'P0001', 'media_shot_version');
  perform pg_temp.expect_error('a scene the version doesn''t have', format(shot, alice, a1, a1e1,
    'a0000000-0000-4000-8000-0000000e5a01', 4), 'P0001', 'media_shot_scene');
  perform pg_temp.expect_error('a version without scenes', format(shot, alice, a1, a1e1,
    'a0000000-0000-4000-8000-0000000e5a05', 1), 'P0001', 'media_shot_scene');
  -- Generated versions are fine: a whole episode, a regenerated scene.
  execute format(shot, alice, a1, a1e1, 'a0000000-0000-4000-8000-0000000e5a01', 3);
  execute format(shot, alice, a1, a1e1, 'a0000000-0000-4000-8000-0000000e5a02', 2);
  execute format(shot, alice, 'a0000000-0000-4000-8000-0000000005a2', 'a0000000-0000-4000-8000-0000000e0a21',
    'a0000000-0000-4000-8000-0000000e5a21', 1);
  raise notice 'PASS a shot pins a completed, generated script version of the owner''s episode of its story, for a scene it has';
end $$;

do $$
declare
  s1 constant text := 'a0000000-0000-4000-8000-0000000d0001';
begin
  perform pg_temp.expect_error('re-pin to another version', format(
    'update public.media_shots set episode_version_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000e5a02', s1),
    'P0001', 'media_shot_immutable');
  perform pg_temp.expect_error('re-pin to an edit', format(
    'update public.media_shots set episode_version_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000e5a03', s1),
    'P0001', 'media_shot_immutable');
  perform pg_temp.expect_error('another scene', format('update public.media_shots set scene_number = 2 where id = %L', s1),
    'P0001', 'media_shot_immutable');
  perform pg_temp.expect_error('another episode', format('update public.media_shots set episode_id = %L where id = %L',
    'a0000000-0000-4000-8000-0000000e0a12', s1), 'P0001', 'media_shot_immutable');
  perform pg_temp.expect_error('another story', format('update public.media_shots set story_id = %L where id = %L',
    'a0000000-0000-4000-8000-0000000005a2', s1), 'P0001', 'media_shot_immutable');
  perform pg_temp.expect_error('another owner', format('update public.media_shots set user_id = %L where id = %L',
    'b2b2b2b2-0000-4000-8000-000000000002', s1), 'P0001', 'media_shot_immutable');
  -- The user's direction can change (a new revision).
  update public.media_shots set prompt = repeat('x', 2000), duration_seconds = 8, audio_mode = 'off', position = 3
   where id = s1::uuid;
  assert (select revision from public.media_shots where id = s1::uuid) = 2, 'the edit is revision 2';
  perform pg_temp.expect_error('empty prompt', format($s$update public.media_shots set prompt = '' where id = %L$s$, s1), '23514');
  perform pg_temp.expect_error('blank prompt', format($s$update public.media_shots set prompt = '  ' where id = %L$s$, s1), '23514');
  perform pg_temp.expect_error('2001-character prompt', format(
    $s$update public.media_shots set prompt = repeat('x', 2001) where id = %L$s$, s1), '23514');
  perform pg_temp.expect_error('6 seconds', format('update public.media_shots set duration_seconds = 6 where id = %L', s1), '23514');
  perform pg_temp.expect_error('audio mode', format($s$update public.media_shots set audio_mode = 'loud' where id = %L$s$, s1),
    '23514');
  perform pg_temp.expect_error('16:9', format($s$update public.media_shots set aspect = '16:9' where id = %L$s$, s1), '23514');
  perform pg_temp.expect_error('1080p', format($s$update public.media_shots set resolution = '1080p' where id = %L$s$, s1),
    '23514');
  perform pg_temp.expect_error('negative position', format('update public.media_shots set position = -1 where id = %L', s1),
    '23514');
  perform pg_temp.expect_error('scene 0', $s$
    insert into public.media_shots
      (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
            'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a01', 0, 'p', 5, 'off') $s$,
    'P0001', 'media_shot_scene');
  assert exists (select 1 from pg_constraint where conrelid = 'public.media_shots'::regclass and contype = 'c'
                    and pg_get_constraintdef(oid) = 'CHECK ((scene_number > 0))'), 'and scene numbers are positive';
  -- First frame / selected take: ready assets of this shot, of the right kind.
  perform pg_temp.expect_error('another shot''s keyframe', format(
    'update public.media_shots set keyframe_asset_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000fa001',
    'a0000000-0000-4000-8000-0000000d0002'), 'P0001', 'media_asset_pointer');
  perform pg_temp.expect_error('a keyframe as the take', format(
    'update public.media_shots set selected_take_asset_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000fa001', s1),
    'P0001', 'media_asset_pointer');
  perform pg_temp.expect_error('a reference as the first frame', format(
    'update public.media_shots set keyframe_asset_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000fa002', s1),
    'P0001', 'media_asset_pointer');
  raise notice 'PASS a shot''s pin, scene, episode, story and owner never change; its direction is bounded; pointers are checked';
end $$;

-- The shot revision (20261011120806_media_video.sql): starts at 1, goes up by
-- one with each update that changes the prompt, the duration or the audio
-- mode, and is the guard's alone — a writer can't set, rewind or skip it, so a
-- stale page's compare-and-swap never matches again.
do $$
declare
  s uuid;
  s1 constant uuid := 'a0000000-0000-4000-8000-0000000d0001';
  rev integer;
  n integer;
begin
  insert into public.media_shots
    (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode, revision)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
          'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a01', 1, 'Rain', 5, 'native', 7)
  returning id, revision into s, rev;
  assert rev = 1, 'a new shot is at revision 1, whatever the insert says';
  assert exists (select 1 from pg_constraint where conrelid = 'public.media_shots'::regclass and contype = 'c'
                    and pg_get_constraintdef(oid) = 'CHECK ((revision >= 1))'), 'revisions are positive';

  update public.media_shots set prompt = 'Rain on the glass' where id = s returning revision into rev;
  assert rev = 2, 'a new prompt bumps it';
  update public.media_shots set duration_seconds = 8 where id = s returning revision into rev;
  assert rev = 3, 'a new duration bumps it';
  update public.media_shots set audio_mode = 'off' where id = s returning revision into rev;
  assert rev = 4, 'a new audio mode bumps it';
  update public.media_shots set prompt = 'Thunder', duration_seconds = 5, audio_mode = 'native' where id = s
  returning revision into rev;
  assert rev = 5, 'one edit of all three is one revision';

  -- Nothing the price or the clip follows changed: the same revision.
  update public.media_shots set prompt = 'Thunder', duration_seconds = 5, audio_mode = 'native' where id = s
  returning revision into rev;
  assert rev = 5, 'saving the same direction again is no new revision';
  update public.media_shots set position = 4 where id = s returning revision into rev;
  assert rev = 5, 'moving a shot is no new revision';
  select revision into n from public.media_shots where id = s1;
  update public.media_shots set keyframe_asset_id = null where id = s1;
  update public.media_shots set keyframe_asset_id = 'a0000000-0000-4000-8000-0000000fa001' where id = s1;
  assert (select revision from public.media_shots where id = s1) = n, 'clearing or approving a keyframe is no new revision';

  -- The guard owns the number.
  update public.media_shots set revision = 1 where id = s returning revision into rev;
  assert rev = 5, 'a writer can''t rewind the revision';
  update public.media_shots set revision = 99 where id = s returning revision into rev;
  assert rev = 5, 'nor skip ahead';
  update public.media_shots set prompt = 'Hail', revision = 1 where id = s returning revision into rev;
  assert rev = 6, 'an edit that names a revision still moves on by one from the stored one';

  -- A compare-and-swap on the revision the page showed matches exactly once.
  update public.media_shots set prompt = 'Snow' where id = s and revision = 6;
  get diagnostics n = row_count;
  assert n = 1, 'the page that showed revision 6 saves';
  update public.media_shots set prompt = 'Fog' where id = s and revision = 6;
  get diagnostics n = row_count;
  assert n = 0, 'a second page that showed revision 6 matches nothing';
  assert (select prompt = 'Snow' and revision = 7 from public.media_shots where id = s), 'the first save stands';

  -- A refused edit leaves the revision as it was.
  perform pg_temp.expect_error('an edit of the pinned scene', format(
    'update public.media_shots set prompt = %L, scene_number = 2 where id = %L', 'Sleet', s), 'P0001', 'media_shot_immutable');
  perform pg_temp.expect_error('a 7-second clip', format('update public.media_shots set duration_seconds = 7 where id = %L', s),
    '23514');
  assert (select revision from public.media_shots where id = s) = 7, 'refused edits change nothing';

  delete from public.media_shots where id = s;
  raise notice 'PASS a shot''s revision starts at 1 and moves on once per edit of its prompt, duration or audio, owned by the guard';
end $$;

-- 60 shots per script version (counted within one statement, too).
do $$
begin
  insert into public.media_shots
    (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
  select 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
         'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a02', 1 + g % 3, 'Shot ' || g, 5, 'off'
    from generate_series(2, 60) g;
  assert (select count(*) from public.media_shots where episode_version_id = 'a0000000-0000-4000-8000-0000000e5a02') = 60;
  perform pg_temp.expect_error('the 61st shot of a version', $s$
    insert into public.media_shots
      (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
            'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a02', 1, 'p', 5, 'off') $s$,
    'P0001', 'media_shot_limit');
  perform pg_temp.expect_error('61 shots in one statement', $s$
    insert into public.media_shots
      (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
    select 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2',
           'a0000000-0000-4000-8000-0000000e0a21', 'a0000000-0000-4000-8000-0000000e5a21', 1, 'p', 5, 'off'
      from generate_series(1, 61) $s$, 'P0001', 'media_shot_limit');
  assert (select count(*) from public.media_shots where episode_version_id = 'a0000000-0000-4000-8000-0000000e5a21') = 1,
    'nothing of the refused statement stayed';
  raise notice 'PASS at most 60 shots per script version';
end $$;


-- --------------------------------------------------------- shot characters
do $$
declare
  link text := 'insert into public.media_shot_characters (shot_id, character_id, user_id) values (%L, %L, %L)';
  s2 constant text := 'a0000000-0000-4000-8000-0000000d0002';
  alice constant text := 'a1a1a1a1-0000-4000-8000-000000000001';
begin
  execute format(link, s2, 'a0000000-0000-4000-8000-0000000c0001', alice);
  execute format(link, s2, 'a0000000-0000-4000-8000-0000000c0002', alice);
  perform pg_temp.expect_error('the same character twice', format(link, s2, 'a0000000-0000-4000-8000-0000000c0002', alice),
    '23505');
  perform pg_temp.expect_error('a character of another story', format(link, s2, 'a0000000-0000-4000-8000-0000000c0005', alice),
    'P0001', 'media_shot_character_story');
  perform pg_temp.expect_error('Bob''s character (as Bob)', format(link, s2, 'b0000000-0000-4000-8000-0000000c0001',
    'b2b2b2b2-0000-4000-8000-000000000002'), 'P0001', 'media_shot_character_story');
  perform pg_temp.expect_error('a character that doesn''t exist', format(link, s2, gen_random_uuid(), alice), '23503');
  execute format(link, s2, 'a0000000-0000-4000-8000-0000000c0003', alice);
  perform pg_temp.expect_error('a fourth character', format(link, s2, 'a0000000-0000-4000-8000-0000000c0004', alice),
    'P0001', 'media_shot_character_limit');
  perform pg_temp.expect_error('four in one statement', format(
    'insert into public.media_shot_characters (shot_id, character_id, user_id) select %L, id, %L from public.media_characters
      where story_id = %L and id <> %L', 'a0000000-0000-4000-8000-0000000d0001', alice,
    'a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000c0001'), 'P0001', 'media_shot_character_limit');
  perform pg_temp.expect_error('change a link', format(
    'update public.media_shot_characters set character_id = %L where shot_id = %L and character_id = %L',
    'a0000000-0000-4000-8000-0000000c0004', s2, 'a0000000-0000-4000-8000-0000000c0003'),
    'P0001', 'media_shot_character_immutable');
  delete from public.media_shot_characters where shot_id = s2::uuid and character_id = 'a0000000-0000-4000-8000-0000000c0003';
  execute format(link, s2, 'a0000000-0000-4000-8000-0000000c0004', alice);
  assert (select count(*) from public.media_shot_characters where shot_id = s2::uuid) = 3;
  raise notice 'PASS a shot references at most 3 distinct characters of its own story';
end $$;


-- -------------------------------------------------------------------- jobs
do $$
declare
  j record;
  v uuid;
begin
  -- Created claimed, whatever the writer passes.
  insert into public.media_jobs
    (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version,
     input, status, credits_refunded, provider_task_id, lease_owner, lease_expires_at, next_run_at, attempts,
     error_code, actual_usd_micros, completed_at)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000aa10', 'character_reference',
          'a0000000-0000-4000-8000-0000000c0003', 10, 50400, 'fake', 'fake-image', 'v1', '{"prompt": "p"}',
          'completed', true, 'task-x', 'w', now(), now(), 3, 'REFUSED', 7, now())
  returning * into j;
  assert j.status = 'claimed' and not j.credits_refunded and j.provider_task_id is null and j.lease_owner is null
     and j.lease_expires_at is null and j.next_run_at is null and j.attempts = 0 and j.error_code is null
     and j.actual_usd_micros is null and j.completed_at is null, 'a new job is an unstarted claim';

  perform pg_temp.expect_error('the same request twice', $s$
    insert into public.media_jobs
      (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000aa10', 'character_reference',
            'a0000000-0000-4000-8000-0000000c0004', 10, 0, 'fake', 'm', 'v1', '{}') $s$, '23505');
  perform pg_temp.expect_error('a second active job for the subject', $s$
    insert into public.media_jobs
      (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'character_reference',
            'a0000000-0000-4000-8000-0000000c0003', 10, 0, 'fake', 'm', 'v1', '{}') $s$, '23505');
  -- Bob may use the same request id; a keyframe and a clip of one shot can run together.
  insert into public.media_jobs
    (user_id, request_id, kind, shot_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
  values ('b2b2b2b2-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000aa10', 'video_clip',
          'b0000000-0000-4000-8000-0000000d0001', 100, 0, 'fake', 'm', 'v1', '{}');
  -- Once settled, the subject is free again.
  update public.media_jobs set status = 'failed', error_code = 'REFUSED' where id = j.id;
  insert into public.media_jobs
    (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
  values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'character_reference',
          'a0000000-0000-4000-8000-0000000c0003', 10, 0, 'fake', 'm', 'v1', '{}')
  returning id into v;
  delete from public.media_jobs where id = v;
  raise notice 'PASS jobs start claimed; one per request id per user; one active job per kind and subject';
end $$;

-- At most 2 jobs in progress per story (20261011174719_media_story_in_flight.sql;
-- MEDIA_LIMITS.inFlightPerStory, review item R-3): a story's character
-- references, keyframes and clips together, counted from media_jobs when a
-- job is claimed. A retried claim (same request id) still reaches the unique
-- key; finished jobs (EXPIRED included) and other stories don't count.
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  sp constant uuid := 'a0000000-0000-4000-8000-0000000005f1';
  sq constant uuid := 'a0000000-0000-4000-8000-0000000005f2';
  ep constant uuid := 'a0000000-0000-4000-8000-0000000e0f11';
  vp constant uuid := 'a0000000-0000-4000-8000-0000000e5f11';
  p1 constant uuid := 'a0000000-0000-4000-8000-0000000c0f01';
  p2 constant uuid := 'a0000000-0000-4000-8000-0000000c0f02';
  p3 constant uuid := 'a0000000-0000-4000-8000-0000000c0f03';
  q1 constant uuid := 'a0000000-0000-4000-8000-0000000c0f11';
  shot constant uuid := 'a0000000-0000-4000-8000-0000000d0f01';
  req1 constant uuid := 'a0000000-0000-4000-8000-00000000af01';
  job constant text := $s$
    insert into public.media_jobs
      (user_id, request_id, kind, character_id, shot_id, credits_charged, estimate_usd_micros, provider, model,
       price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', %L, %L, %L, %L, 10, 0, 'fake', 'm', 'v1', '{}') $s$;
  j1 uuid;
  j2 uuid;
  j3 uuid;
  j4 uuid;
  v_status text;
begin
  assert (select count(*) from information_schema.triggers
           where event_object_table = 'media_jobs' and trigger_name = 'media_jobs_story_in_flight') = 1
     and exists (select 1 from information_schema.triggers
                  where event_object_table = 'media_jobs' and trigger_name = 'media_jobs_story_in_flight'
                    and event_manipulation = 'INSERT' and action_timing = 'BEFORE' and action_orientation = 'ROW')
     and (select tgenabled from pg_trigger where tgname = 'media_jobs_story_in_flight') = 'O',
    'the per-story cap is an enabled BEFORE INSERT row trigger on media_jobs (insert only)';

  -- Story SP: three characters and a shot; story SQ (also Alice's): one character.
  insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
    (sp, alice, gen_random_uuid(), 'In Flight', repeat('f', 30), 5, 60),
    (sq, alice, gen_random_uuid(), 'In Flight Two', repeat('f', 30), 5, 60);
  insert into public.episodes (id, user_id, story_id, episode_number) values (ep, alice, sp, 1);
  perform pg_temp.add_version(vp, ep, alice, 'episode', 'completed', '{"title": "F", "scenes": [{"number": 1}]}');
  insert into public.media_characters (id, user_id, story_id, display_name) values
    (p1, alice, sp, 'Flight One'), (p2, alice, sp, 'Flight Two'), (p3, alice, sp, 'Flight Three'),
    (q1, alice, sq, 'Flight Four');
  insert into public.media_shots
    (id, user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
  values (shot, alice, sp, ep, vp, 1, 'Flight shot', 5, 'native');

  -- A character reference and a keyframe of the same story: two in progress (any kinds count together).
  execute format(job || ' returning id', req1, 'character_reference', p1, null) into j1;
  execute format(job || ' returning id', gen_random_uuid(), 'keyframe', null, shot) into j2;
  -- A third — another character's reference, the shot's clip — is refused, whatever its kind and subject.
  perform pg_temp.expect_error('a third job in progress in the story (a reference)',
    format(job, gen_random_uuid(), 'character_reference', p2, null), 'P0001', 'media_story_in_flight');
  perform pg_temp.expect_error('a third job in progress in the story (a clip)',
    format(job, gen_random_uuid(), 'video_clip', null, shot), 'P0001', 'media_story_in_flight');

  -- A retried claim (same user and request id) isn't counted: it reaches the unique key, so ON CONFLICT
  -- DO NOTHING (the repository's claim) inserts nothing and raises nothing, and a plain insert gets 23505.
  execute format(job || ' on conflict (user_id, request_id) do nothing returning id', req1, 'character_reference', p3, null)
    into j3;
  assert j3 is null, 'a replay of a claimed request inserts nothing and is never refused by the cap';
  perform pg_temp.expect_error('a replay without on conflict', format(job, req1, 'character_reference', p3, null), '23505');
  assert (select count(*) from public.media_jobs where character_id in (p1, p2, p3) or shot_id = shot) = 2,
    'nothing past the two was written';

  -- Other stories are unaffected: Alice's other story takes a job while SP is full; Bob's story, full
  -- itself (his queued keyframe and clip above), refuses his third — and counts nothing of Alice's.
  execute format(job || ' returning id', gen_random_uuid(), 'character_reference', q1, null) into j3;
  assert j3 is not null, 'another story of the same user has its own two';
  delete from public.media_jobs where id = j3;
  assert (select count(*) from public.media_jobs j join public.media_shots s on s.id = j.shot_id
           where s.story_id = 'b0000000-0000-4000-8000-0000000005b1'
             and j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')) = 2,
    'fixture: Bob''s story has two jobs in progress';
  perform pg_temp.expect_error('a third job in progress in Bob''s story', $s$
    insert into public.media_jobs
      (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
    values ('b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'character_reference',
            'b0000000-0000-4000-8000-0000000c0001', 10, 0, 'fake', 'm', 'v1', '{}') $s$, 'P0001', 'media_story_in_flight');

  -- Every status in progress counts.
  update public.media_jobs set status = 'queued' where id = j2;
  foreach v_status in array array['queued', 'running', 'provider_processing', 'reconciling'] loop
    if v_status = 'running' then
      update public.media_jobs set status = 'running', lease_owner = 'w', lease_expires_at = now() + interval '2 minutes'
       where id = j2;
    elsif v_status = 'provider_processing' then
      update public.media_jobs set status = 'provider_processing', provider_task_id = 'flight-' || j2::text,
                                   submitted_at = now()
       where id = j2;
    elsif v_status = 'reconciling' then
      update public.media_jobs set status = 'reconciling' where id = j2;
    end if;
    assert (select status from public.media_jobs where id = j2) = v_status, 'fixture: ' || v_status;
    perform pg_temp.expect_error('a third job while one is ' || v_status,
      format(job, gen_random_uuid(), 'character_reference', p2, null), 'P0001', 'media_story_in_flight');
  end loop;

  -- Finished jobs don't count: failed (EXPIRED: its task may still run, but it is settled), cancelled,
  -- completed — and an unstarted claim deleted (refused before any charge) frees its place.
  update public.media_jobs set status = 'failed', error_code = 'EXPIRED' where id = j2;
  execute format(job || ' returning id', gen_random_uuid(), 'character_reference', p2, null) into j3;
  perform pg_temp.expect_error('full again (j1 and j3)',
    format(job, gen_random_uuid(), 'character_reference', p3, null), 'P0001', 'media_story_in_flight');
  update public.media_jobs set status = 'cancelled' where id = j1;
  update public.media_jobs set status = 'queued' where id = j3;
  update public.media_jobs set status = 'running', lease_owner = 'w', lease_expires_at = now() + interval '2 minutes'
   where id = j3;
  update public.media_jobs set status = 'completed', output_asset_id = pg_temp.asset_for(j3) where id = j3;
  execute format(job || ' returning id', gen_random_uuid(), 'character_reference', p3, null) into j4;
  execute format(job || ' returning id', gen_random_uuid(), 'video_clip', null, shot) into j1;
  perform pg_temp.expect_error('full again (two new claims)',
    format(job, gen_random_uuid(), 'character_reference', p1, null), 'P0001', 'media_story_in_flight');
  delete from public.media_jobs where id = j4;
  execute format(job || ' returning id', gen_random_uuid(), 'character_reference', p1, null) into j4;
  assert j4 is not null, 'a deleted claim frees its place';

  -- Leave the story with nothing in progress.
  update public.media_jobs set status = 'cancelled' where id in (j1, j4);
  assert not exists (select 1 from public.media_jobs j
                      where (j.character_id in (p1, p2, p3) or j.shot_id = shot)
                        and j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')),
    'fixture: the story has nothing in progress';
  raise notice 'PASS at most 2 jobs in progress per story (any kinds together); replays reach the unique key; finished jobs and other stories don''t count';
end $$;

do $$
declare
  job text := $s$
    insert into public.media_jobs
      (user_id, request_id, kind, character_id, shot_id, credits_charged, estimate_usd_micros, provider, model,
       price_version, input)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), %L, %L, %L, %s, %s, 'fake', 'm', 'v1', %L) $s$;
  c4 constant text := 'a0000000-0000-4000-8000-0000000c0004';
  s2 constant text := 'a0000000-0000-4000-8000-0000000d0002';
begin
  perform pg_temp.expect_error('a reference for a shot', format(job, 'character_reference', null, s2, 10, 0, '{}'), '23514');
  perform pg_temp.expect_error('a keyframe for a character', format(job, 'keyframe', c4, null, 10, 0, '{}'), '23514');
  perform pg_temp.expect_error('a clip for both', format(job, 'video_clip', c4, s2, 10, 0, '{}'), '23514');
  perform pg_temp.expect_error('no subject', format(job, 'keyframe', null, null, 10, 0, '{}'), '23514');
  perform pg_temp.expect_error('another kind', format(job, 'audio', c4, null, 10, 0, '{}'), '23514');
  perform pg_temp.expect_error('free', format(job, 'character_reference', c4, null, 0, 0, '{}'), '23514');
  perform pg_temp.expect_error('negative estimate', format(job, 'character_reference', c4, null, 10, -1, '{}'), '23514');
  perform pg_temp.expect_error('input not an object', format(job, 'character_reference', c4, null, 10, 0, '[]'), '23514');
  perform pg_temp.expect_error('input over 16 KiB', format(job, 'character_reference', c4, null, 10, 0,
    jsonb_build_object('prompt', repeat('x', 16384))), '23514');
  -- Just under the cap is fine (16384 bytes as text).
  execute format(job, 'character_reference', c4, null, 10, 0,
    jsonb_build_object('p', repeat('x', 16384 - octet_length('{"p": ""}'))));
  assert (select max(octet_length(input::text)) from public.media_jobs) = 16384;
  update public.media_jobs set status = 'cancelled' where character_id = c4::uuid;
  -- Same-owner subjects (checked at commit: deferred keys).
  perform pg_temp.expect_error('Alice''s job for Bob''s character', format(job, 'character_reference',
    'b0000000-0000-4000-8000-0000000c0001', null, 10, 0, '{}') || '; set constraints media_jobs_character_owner_fk immediate',
    '23503');
  perform pg_temp.expect_error('a job for a character that doesn''t exist', format(job, 'character_reference',
    gen_random_uuid(), null, 10, 0, '{}') || '; set constraints media_jobs_character_owner_fk immediate', '23503');
  perform pg_temp.expect_error('a job for a shot that doesn''t exist', format(job, 'video_clip', null,
    gen_random_uuid(), 10, 0, '{}') || '; set constraints media_jobs_shot_owner_fk immediate', '23503');
  set constraints all deferred;
  perform pg_temp.expect_error('an unknown error code', format(
    $s$update public.media_jobs set status = 'failed', error_code = 'OOPS' where id = %L$s$,
    pg_temp.job_at('queued')), '23514');
  raise notice 'PASS a job''s subject matches its kind and owner; charge, estimate and input are bounded';
end $$;

-- The full transition matrix: every active status to every status, each on a
-- fresh job (rolled back), compared with the legal table.
do $$
declare
  f text;
  t text;
  v_job uuid;
  v_asset uuid;
  v_state text;
  v_hint text;
  legal text[] := '{}';
  want constant text[] := array[
    'claimed>claimed', 'claimed>queued', 'claimed>failed', 'claimed>cancelled',
    'queued>queued', 'queued>running', 'queued>failed', 'queued>cancelled',
    'running>queued', 'running>running', 'running>provider_processing', 'running>reconciling', 'running>completed',
    'running>failed',
    'provider_processing>provider_processing', 'provider_processing>reconciling', 'provider_processing>completed',
    'provider_processing>failed',
    'reconciling>queued', 'reconciling>provider_processing', 'reconciling>reconciling', 'reconciling>completed',
    'reconciling>failed'
  ];
  statuses constant text[] := array['claimed', 'queued', 'running', 'provider_processing', 'reconciling',
                                    'completed', 'failed', 'cancelled'];
begin
  foreach f in array statuses[1:5] loop
    foreach t in array statuses loop
      begin
        v_job := pg_temp.job_at(f);
        v_asset := case when t = 'completed' then pg_temp.asset_for(v_job) end;
        begin
          update public.media_jobs
             set status = t,
                 provider_task_id = case when t = 'provider_processing' then coalesce(provider_task_id, 'task-' || id::text)
                                         else provider_task_id end,
                 error_code = case when t = 'failed' then 'PROVIDER_FAILED' else error_code end,
                 output_asset_id = v_asset
           where id = v_job;
          legal := legal || (f || '>' || t);
        exception when others then
          get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
          if v_state <> 'P0001' or v_hint is distinct from 'media_job_transition' then
            raise exception 'FAIL % > % failed for another reason: % %', f, t, v_state, v_hint;
          end if;
        end;
        raise exception using errcode = 'ZZ999';
      exception when sqlstate 'ZZ999' then null;
      end;
    end loop;
  end loop;
  if (select array_agg(x order by x) from unnest(legal) x) is distinct from (select array_agg(x order by x) from unnest(want) x) then
    raise exception 'FAIL transitions: allowed % but the legal table is %', legal, want;
  end if;
  raise notice 'PASS only the legal job transitions are accepted (all 40 from an active status checked)';
end $$;

-- Settled jobs are frozen: no status change, no rescheduling, no lease, no
-- edits; only refund bookkeeping, the actual cost and a cleared output.
do $$
declare
  f text;
  t text;
  v_job uuid;
  stmt text;
begin
  foreach f in array array['completed', 'failed', 'cancelled'] loop
    v_job := pg_temp.job_at(f);
    foreach t in array array['claimed', 'queued', 'running', 'provider_processing', 'reconciling', 'completed', 'failed',
                             'cancelled'] loop
      continue when t = f;
      perform pg_temp.expect_error(format('%s > %s', f, t), format(
        $s$update public.media_jobs set status = %L, error_code = %L, provider_task_id = coalesce(provider_task_id, 't')
            where id = %L$s$, t, case when t = 'failed' then 'TIMEOUT' end, v_job), 'P0001', 'media_job_settled');
    end loop;
    foreach stmt in array array[
      $s$update public.media_jobs set next_run_at = now() where id = %L$s$,
      $s$update public.media_jobs set lease_owner = 'w', lease_expires_at = now() + interval '1 minute' where id = %L$s$,
      $s$update public.media_jobs set attempts = attempts + 1 where id = %L$s$,
      $s$update public.media_jobs set error_retryable = true where id = %L$s$,
      $s$update public.media_jobs set completed_at = now() - interval '1 day' where id = %L$s$,
      $s$update public.media_jobs set submitted_at = now() where id = %L$s$,
      $s$update public.media_jobs set reconcile_until = now() where id = %L$s$
    ] loop
      perform pg_temp.expect_error(format('%s: %s', f, stmt), format(stmt, v_job), 'P0001', 'media_job_settled');
    end loop;
    -- The actual cost may be recorded (a late success's cost), never cleared.
    update public.media_jobs set actual_usd_micros = 42 where id = v_job;
    update public.media_jobs set actual_usd_micros = 43 where id = v_job;
    perform pg_temp.expect_error(format('%s: clear the cost', f), format(
      'update public.media_jobs set actual_usd_micros = null where id = %L', v_job), 'P0001', 'media_job_settled');
    if f = 'completed' then
      perform pg_temp.expect_error('refund a success', format(
        'update public.media_jobs set credits_refunded = true where id = %L', v_job), '23514');
      perform pg_temp.expect_error('another output', format(
        'update public.media_jobs set output_asset_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000fa001', v_job),
        'P0001', 'media_job_settled');
    else
      update public.media_jobs set credits_refunded = true where id = v_job;
      perform pg_temp.expect_error(format('%s: un-refund', f), format(
        'update public.media_jobs set credits_refunded = false where id = %L', v_job), 'P0001', 'media_job_settled');
      perform pg_temp.expect_error(format('%s: an output', f), format(
        'update public.media_jobs set output_asset_id = %L where id = %L', 'a0000000-0000-4000-8000-0000000fa001', v_job),
        'P0001', 'media_job_settled');
      perform pg_temp.expect_error(format('%s: another error', f), format(
        $s$update public.media_jobs set error_code = 'TIMEOUT' where id = %L$s$, v_job), 'P0001', 'media_job_settled');
    end if;
  end loop;
  raise notice 'PASS settled jobs are frozen except refund bookkeeping (once) and the actual cost';
end $$;

-- Owner, request, subject, price, input and the provider task never change;
-- a job with a provider task is never queued (resubmitted) again.
do $$
declare
  v_queued uuid := pg_temp.job_at('queued');
  v_at uuid := pg_temp.job_at('provider_processing');
  v_running uuid := pg_temp.job_at('running');
  stmt text;
begin
  foreach stmt in array array[
    $s$update public.media_jobs set user_id = 'b2b2b2b2-0000-4000-8000-000000000002' where id = %L$s$,
    $s$update public.media_jobs set request_id = gen_random_uuid() where id = %L$s$,
    $s$update public.media_jobs set character_id = 'a0000000-0000-4000-8000-0000000c0002' where id = %L$s$,
    $s$update public.media_jobs set credits_charged = 1 where id = %L$s$,
    $s$update public.media_jobs set estimate_usd_micros = 1 where id = %L$s$,
    $s$update public.media_jobs set provider = 'other' where id = %L$s$,
    $s$update public.media_jobs set model = 'other' where id = %L$s$,
    $s$update public.media_jobs set price_version = 'v2' where id = %L$s$,
    $s$update public.media_jobs set input = '{"prompt": "changed"}' where id = %L$s$,
    $s$update public.media_jobs set created_at = now() - interval '1 day' where id = %L$s$
  ] loop
    perform pg_temp.expect_error(stmt, format(stmt, v_queued), 'P0001', 'media_job_immutable');
  end loop;
  perform pg_temp.expect_error('kind', format($s$update public.media_jobs set kind = 'keyframe', character_id = null,
    shot_id = 'a0000000-0000-4000-8000-0000000d0002' where id = %L$s$, v_queued), 'P0001', 'media_job_immutable');
  perform pg_temp.expect_error('another task id', format(
    $s$update public.media_jobs set provider_task_id = 'task-2' where id = %L$s$, v_at), 'P0001', 'media_job_immutable');
  perform pg_temp.expect_error('drop the task id', format(
    $s$update public.media_jobs set status = 'reconciling', provider_task_id = null where id = %L$s$, v_at),
    'P0001', 'media_job_immutable');
  -- At the provider → reconciling (deadline) → queued: never, the task exists.
  update public.media_jobs set status = 'reconciling' where id = v_at;
  perform pg_temp.expect_error('resubmit a job with a task', format(
    $s$update public.media_jobs set status = 'queued' where id = %L$s$, v_at), 'P0001', 'media_job_transition');
  perform pg_temp.expect_error('back to queued while storing a task', format(
    $s$update public.media_jobs set status = 'queued', provider_task_id = 'task-r' where id = %L$s$, v_running),
    'P0001', 'media_job_transition');
  perform pg_temp.expect_error('at the provider without a task', format(
    $s$update public.media_jobs set status = 'provider_processing' where id = %L$s$, v_running), '23514');
  update public.media_jobs set status = 'provider_processing' where id = v_at;
  assert (select status from public.media_jobs where id = v_at) = 'provider_processing', 'found again by reconciliation';
  -- A task id is set once (no task → task) and unique per provider.
  perform pg_temp.expect_error('a task of another job', format(
    $s$update public.media_jobs set status = 'provider_processing', provider_task_id = %L where id = %L$s$,
    'task-' || v_at::text, v_running), '23505');
  raise notice 'PASS a job''s identity, price, input and provider task never change; a submitted job is never queued again';
end $$;

-- What entering a status does.
do $$
declare
  v uuid;
  j record;
  other uuid := pg_temp.job_at('running');
begin
  -- claimed → queued without a schedule: due now.
  v := pg_temp.job_at('claimed');
  update public.media_jobs set status = 'queued' where id = v returning * into j;
  assert j.next_run_at = now(), 'a queued job is due';
  -- Dropping the lease drops its expiry.
  update public.media_jobs set lease_owner = 'w', lease_expires_at = now() + interval '1 minute' where id = v;
  update public.media_jobs set lease_owner = null where id = v returning * into j;
  assert j.lease_expires_at is null, 'no lease, no expiry';
  perform pg_temp.expect_error('an expiry-less lease', format(
    $s$update public.media_jobs set lease_owner = 'w', lease_expires_at = null where id = %L$s$, v), '23514');
  -- Failing needs a reason; cancelling records CANCELLED; CANCELLED isn't a failure.
  perform pg_temp.expect_error('failed without a code', format(
    $s$update public.media_jobs set status = 'failed' where id = %L$s$, v), '23514');
  perform pg_temp.expect_error('failed as CANCELLED', format(
    $s$update public.media_jobs set status = 'failed', error_code = 'CANCELLED' where id = %L$s$, v), '23514');
  perform pg_temp.expect_error('a refund flag while active', format(
    'update public.media_jobs set credits_refunded = true where id = %L', v), '23514');
  update public.media_jobs set status = 'cancelled', error_code = 'PROVIDER_FAILED' where id = v returning * into j;
  assert j.error_code = 'CANCELLED' and j.completed_at = now() and j.next_run_at is null, 'cancelled';

  -- Completing needs a ready asset this job produced.
  v := pg_temp.job_at('running');
  update public.media_jobs set error_code = 'PROVIDER_UNAVAILABLE', error_retryable = true where id = v;
  perform pg_temp.expect_error('complete without an asset', format(
    $s$update public.media_jobs set status = 'completed' where id = %L$s$, v), 'P0001', 'media_job_output');
  perform pg_temp.expect_error('complete with another job''s asset', format(
    $s$update public.media_jobs set status = 'completed', output_asset_id = %L where id = %L$s$,
    pg_temp.asset_for(other), v), 'P0001', 'media_job_output');
  perform pg_temp.expect_error('an output before success', format(
    'update public.media_jobs set output_asset_id = %L where id = %L', pg_temp.asset_for(v), v), '23514');
  update public.media_jobs set status = 'completed',
         output_asset_id = (select id from public.media_assets where job_id = v)
   where id = v returning * into j;
  assert j.error_code is null and j.error_retryable is null and j.lease_owner is null and j.completed_at = now(),
    'a success clears the last transient error and the lease';
  -- …and a deleted asset doesn't count.
  v := pg_temp.job_at('running');
  other := pg_temp.asset_for(v);
  update public.media_assets set status = 'deleted' where id = other;
  perform pg_temp.expect_error('complete with a deleted asset', format(
    $s$update public.media_jobs set status = 'completed', output_asset_id = (select id from public.media_assets
        where job_id = %L) where id = %L$s$, v, v), 'P0001', 'media_job_output');
  raise notice 'PASS entering a status: due when queued, lease and expiry together, reasons recorded, success needs its asset';
end $$;

-- The success status is `completed`, as in the text tools (review item R-1,
-- 20261011173042_media_job_completed.sql): the old name `succeeded` is no
-- status — the guard refuses it as a transition and the status check refuses
-- it even past every trigger — and no media constraint, index, function,
-- trigger, view or column spells it any more (Kling's own `succeeded` lives
-- only in lib/media/providers/kling.ts). As the table owner: only a superuser
-- may switch session_replication_role (the server's role is restored after).
reset role;
do $$
declare
  v uuid;
  done uuid;
  c text;
  hits text[];
begin
  v := pg_temp.job_at('running');
  done := pg_temp.job_at('completed');
  perform pg_temp.expect_error('running > succeeded', format(
    $s$update public.media_jobs set status = 'succeeded' where id = %L$s$, v), 'P0001', 'media_job_transition');
  perform pg_temp.expect_error('completed > succeeded', format(
    $s$update public.media_jobs set status = 'succeeded' where id = %L$s$, done), 'P0001', 'media_job_settled');

  -- The CHECK constraints themselves: replica mode skips the triggers (not the checks) for these statements only.
  perform set_config('session_replication_role', 'replica', true);
  begin
    update public.media_jobs set status = 'succeeded' where id = v;
    raise exception 'FAIL the status check accepts succeeded';
  exception when check_violation then
    get stacked diagnostics c = constraint_name;
    assert c = 'media_jobs_status_check', format('the status check refuses succeeded, got %s', c);
  end;
  begin
    update public.media_jobs set error_code = 'REFUSED' where id = done;
    raise exception 'FAIL a completed job accepts an error code';
  exception when check_violation then
    get stacked diagnostics c = constraint_name;
    assert c = 'media_jobs_completed_no_error', format('a completed job has no error, got %s', c);
  end;
  begin
    update public.media_jobs set output_asset_id = (select output_asset_id from public.media_jobs where id = done)
     where id = v;
    raise exception 'FAIL a running job accepts an output';
  exception when check_violation then
    get stacked diagnostics c = constraint_name;
    assert c = 'media_jobs_output_on_success', format('an output only on a completed job, got %s', c);
  end;
  perform set_config('session_replication_role', 'origin', true);
  assert current_setting('session_replication_role') = 'origin';

  select array_agg(x order by x) into hits from (
    select 'constraint ' || conrelid::regclass::text || '.' || conname
      from pg_constraint
     where connamespace = 'public'::regnamespace and conrelid::regclass::text ~ '^(public\.)?media_'
       and (conname ~* 'succeed' or pg_get_constraintdef(oid) ~* 'succeed')
    union all
    select 'index ' || indexname from pg_indexes
     where schemaname = 'public' and tablename ~ '^media_' and (indexname ~* 'succeed' or indexdef ~* 'succeed')
    union all
    select 'function ' || proname from pg_proc
     where pronamespace = 'public'::regnamespace and proname ~ '^(media|ops)_' and prosrc ~* 'succeed'
    union all
    select 'trigger ' || t.tgname from pg_trigger t join pg_class r on r.oid = t.tgrelid
     where r.relnamespace = 'public'::regnamespace and r.relname ~ '^media_' and not t.tgisinternal
       and pg_get_triggerdef(t.oid) ~* 'succeed'
    union all
    select 'view ' || viewname from pg_views
     where schemaname = 'public' and viewname ~ '^(media|ops_media)_' and definition ~* 'succeed'
    union all
    select 'column ' || table_name || '.' || column_name from information_schema.columns
     where table_schema = 'public' and table_name ~ '^(media|ops_media)_' and column_name ~* 'succeed'
  ) s(x);
  assert hits is null, format('media objects still spell succeeded: %s', hits);
  assert (select pg_get_constraintdef(oid) ~ '''completed''' from pg_constraint
           where conrelid = 'public.media_jobs'::regclass and conname = 'media_jobs_status_check');
  raise notice 'PASS the success status is completed: succeeded is refused (guard and check) and no media object spells it';
end $$;
set local role service_role;

-- Only an unstarted claim is deleted on its own.
do $$
declare
  s text;
  v uuid := pg_temp.job_at('claimed');
begin
  delete from public.media_jobs where id = v;
  assert not exists (select 1 from public.media_jobs where id = v);
  foreach s in array array['queued', 'running', 'provider_processing', 'reconciling', 'completed', 'failed', 'cancelled'] loop
    perform pg_temp.expect_error(format('delete a %s job', s), format(
      'delete from public.media_jobs where id = %L', pg_temp.job_at(s)), 'P0001', 'media_job_delete');
  end loop;
  raise notice 'PASS only an unstarted claim can be deleted (refused before any charge)';
end $$;


-- ------------------------------------------------------------------ assets
do $$
declare
  asset text := $s$
    insert into public.media_assets
      (user_id, story_id, kind, character_id, shot_id, job_id, bucket, path, mime, byte_size, width, height,
       duration_ms, video_codec, has_audio, sha256)
    values ('a1a1a1a1-0000-4000-8000-000000000001', %L, %L, %L, %L, %L, %L, %L, %L, %s, %s, %s, %s, %L, %L, %L) $s$;
  a1 constant text := 'a0000000-0000-4000-8000-0000000005a1';
  c2 constant text := 'a0000000-0000-4000-8000-0000000c0002';
  s2 constant text := 'a0000000-0000-4000-8000-0000000d0002';
  sha constant text := repeat('c', 64);
  v uuid;
begin
  perform pg_temp.expect_error('a keyframe as mp4', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.mp4',
    'video/mp4', 10, 1, 1, 'null', 'avc1', 'true', sha), '23514');
  perform pg_temp.expect_error('a clip as png', format(asset, a1, 'video_clip', null, s2, null, 'media', 'x/1.png',
    'image/png', 10, 1, 1, 5000, 'avc1', 'true', sha), '23514');
  perform pg_temp.expect_error('a clip without duration', format(asset, a1, 'video_clip', null, s2, null, 'media', 'x/1.mp4',
    'video/mp4', 10, 1, 1, 'null', 'avc1', 'true', sha), '23514');
  perform pg_temp.expect_error('an image with audio', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.png',
    'image/png', 10, 1, 1, 'null', null, 'true', sha), '23514');
  perform pg_temp.expect_error('svg', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.svg',
    'image/svg+xml', 10, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('another bucket', format(asset, a1, 'keyframe', null, s2, null, 'public', 'x/1.png',
    'image/png', 10, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('a path climbing up', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/../y.png',
    'image/png', 10, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('an absolute path', format(asset, a1, 'keyframe', null, s2, null, 'media', '/x.png',
    'image/png', 10, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('an empty file', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.png',
    'image/png', 0, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('over 50 MiB', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.png',
    'image/png', 52428801, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('no width', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.png',
    'image/png', 10, 0, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('a bad checksum', format(asset, a1, 'keyframe', null, s2, null, 'media', 'x/1.png',
    'image/png', 10, 1, 1, 'null', null, null, 'ABC'), '23514');
  perform pg_temp.expect_error('a reference without its character', format(asset, a1, 'character_reference', null, null,
    null, 'media', 'x/1.png', 'image/png', 10, 1, 1, 'null', null, null, sha), '23514');
  perform pg_temp.expect_error('a path already used', format(asset, a1, 'keyframe', null, s2, null, 'media', 'alice/kf1.png',
    'image/png', 10, 1, 1, 'null', null, null, sha), '23505');
  perform pg_temp.expect_error('a character of another story', format(asset, 'a0000000-0000-4000-8000-0000000005a2',
    'character_reference', c2, null, null, 'media', 'x/2.png', 'image/png', 10, 1, 1, 'null', null, null, sha), '23503');
  perform pg_temp.expect_error('Bob''s shot', format(asset, a1, 'keyframe', null, 'b0000000-0000-4000-8000-0000000d0001',
    null, 'media', 'x/3.png', 'image/png', 10, 1, 1, 'null', null, null, sha), '23503');
  -- The producing job: same owner, kind and subject.
  perform pg_temp.expect_error('another subject''s job', format(asset, a1, 'keyframe', null, s2,
    'a0000000-0000-4000-8000-0000000b0001', 'media', 'x/4.png', 'image/png', 10, 1, 1, 'null', null, null, sha),
    'P0001', 'media_asset_job');
  perform pg_temp.expect_error('another kind''s job', format(asset, a1, 'video_clip', null,
    'a0000000-0000-4000-8000-0000000d0001', 'a0000000-0000-4000-8000-0000000b0001', 'media', 'x/5.mp4', 'video/mp4', 10, 1,
    1, 5000, 'avc1', 'false', sha), 'P0001', 'media_asset_job');
  perform pg_temp.expect_error('Bob''s job', format(asset, a1, 'keyframe', null, 'a0000000-0000-4000-8000-0000000d0001',
    'b0000000-0000-4000-8000-0000000b0001', 'media', 'x/6.png', 'image/png', 10, 1, 1, 'null', null, null, sha),
    'P0001', 'media_asset_job');
  -- Created ready, whatever the writer passes (an upload without a job is fine).
  insert into public.media_assets
    (user_id, story_id, kind, shot_id, bucket, path, mime, byte_size, width, height, sha256, status)
  values ('a1a1a1a1-0000-4000-8000-000000000001', a1::uuid, 'keyframe', s2::uuid, 'media', 'x/7.png', 'image/png', 10,
          1, 1, sha, 'deleted')
  returning id into v;
  assert (select status from public.media_assets where id = v) = 'ready', 'created ready';
  raise notice 'PASS assets: type, size, dimensions, video metadata, checksum, private path, same story, producing job';
end $$;

-- A result is stored only for a job that can still produce one (active), or
-- an EXPIRED job (a late result, delivered free) — never for one refunded
-- (failed or cancelled otherwise) or already completed
-- (20261010213900_media_engine_fixes.sql).
do $$
declare
  v uuid;
  a uuid;
  s text;
begin
  foreach s in array array['claimed', 'queued', 'running', 'provider_processing', 'reconciling'] loop
    v := pg_temp.job_at(s, 'video_clip');
    a := pg_temp.asset_for(v);
    assert (select status from public.media_assets where id = a) = 'ready', format('stored for a %s job', s);
  end loop;

  v := pg_temp.job_at('running');
  update public.media_jobs set status = 'failed', error_code = 'INTERRUPTED', credits_refunded = true where id = v;
  perform pg_temp.expect_error('a result for an interrupted, refunded job', format('select pg_temp.asset_for(%L)', v),
    'P0001', 'media_asset_job_settled');
  foreach s in array array['failed', 'cancelled', 'completed'] loop
    v := pg_temp.job_at(s, 'video_clip');
    perform pg_temp.expect_error(format('a result for a %s job', s), format('select pg_temp.asset_for(%L)', v),
      'P0001', 'media_asset_job_settled');
  end loop;
  v := pg_temp.job_at('running', 'video_clip');
  update public.media_jobs set status = 'failed', error_code = 'SAVE_FAILED' where id = v;
  perform pg_temp.expect_error('a result for a job refunded after a failed save', format('select pg_temp.asset_for(%L)', v),
    'P0001', 'media_asset_job_settled');

  -- Expired (refunded): a late result is still stored.
  v := pg_temp.job_at('reconciling', 'video_clip');
  update public.media_jobs set status = 'failed', error_code = 'EXPIRED', credits_refunded = true where id = v;
  a := pg_temp.asset_for(v);
  assert (select status from public.media_assets where id = a) = 'ready', 'a late result of an expired job';
  raise notice 'PASS results are stored only for active jobs and expired ones (late delivery)';
end $$;

-- A job that ends failed or cancelled — refunded — keeps no result: one
-- stored meanwhile (a worker that lost its lease mid-save) is marked deleted,
-- tombstoned, and every pointer to it cleared. EXPIRED keeps its result.
do $$
declare
  v uuid;
  a uuid;
  v_path text;
  v_code text;
  v_char uuid;
begin
  v := pg_temp.job_at('running');
  a := pg_temp.asset_for(v);
  select path into v_path from public.media_assets where id = a;
  select character_id into v_char from public.media_jobs where id = v;
  update public.media_characters set approved_asset_id = a where id = v_char;
  update public.media_jobs set status = 'failed', error_code = 'INTERRUPTED' where id = v;
  assert (select status from public.media_assets where id = a) = 'deleted', 'an interrupted job''s stored result is marked deleted';
  assert exists (select 1 from public.media_storage_tombstones where path = v_path), 'its file is tombstoned';
  assert (select approved_asset_id from public.media_characters where id = v_char) is null, 'pointers to it are cleared';
  -- The refund bookkeeping afterwards changes nothing more.
  update public.media_jobs set credits_refunded = true where id = v;
  assert (select status from public.media_assets where id = a) = 'deleted';

  foreach v_code in array array['PROVIDER_FAILED', 'SAVE_FAILED', 'INVALID_OUTPUT', 'REFUSED'] loop
    v := pg_temp.job_at('provider_processing', 'video_clip');
    a := pg_temp.asset_for(v);
    update public.media_jobs set status = 'failed', error_code = v_code where id = v;
    assert (select status from public.media_assets where id = a) = 'deleted', format('no result for %s', v_code);
  end loop;

  v := pg_temp.job_at('queued');
  a := pg_temp.asset_for(v);
  update public.media_jobs set status = 'cancelled' where id = v;
  assert (select status from public.media_assets where id = a) = 'deleted', 'a cancelled job keeps no result';

  -- Expiry keeps the result (and so does its refund flag).
  v := pg_temp.job_at('reconciling', 'video_clip');
  a := pg_temp.asset_for(v);
  select path into v_path from public.media_assets where id = a;
  update public.media_jobs set status = 'failed', error_code = 'EXPIRED' where id = v;
  update public.media_jobs set credits_refunded = true where id = v;
  assert (select status from public.media_assets where id = a) = 'ready', 'an expired job keeps its (late) result';
  assert not exists (select 1 from public.media_storage_tombstones where path = v_path), 'and its file';
  raise notice 'PASS a job settled as failed or cancelled (not EXPIRED) has its stored results marked deleted and tombstoned';
end $$;

do $$
declare
  aa1 constant uuid := 'a0000000-0000-4000-8000-0000000fa001';
  stmt text;
begin
  foreach stmt in array array[
    $s$update public.media_assets set path = 'alice/other.png' where id = %L$s$,
    $s$update public.media_assets set mime = 'image/jpeg' where id = %L$s$,
    $s$update public.media_assets set byte_size = 1 where id = %L$s$,
    $s$update public.media_assets set sha256 = repeat('f', 64) where id = %L$s$,
    $s$update public.media_assets set user_id = 'b2b2b2b2-0000-4000-8000-000000000002' where id = %L$s$,
    $s$update public.media_assets set job_id = 'a0000000-0000-4000-8000-0000000b0002' where id = %L$s$
  ] loop
    perform pg_temp.expect_error(stmt, format(stmt, aa1), 'P0001', 'media_asset_immutable');
  end loop;
  raise notice 'PASS an asset row never changes (only ready → deleted)';
end $$;

-- Deleting: marking an asset deleted (one way) or removing its row leaves one
-- tombstone for its object and clears what pointed at it.
do $$
begin
  assert not exists (select 1 from public.media_storage_tombstones where path in ('alice/ref1.jpg', 'alice/kf1.png'));
  update public.media_assets set status = 'deleted' where id = 'a0000000-0000-4000-8000-0000000fa002';
  assert (select approved_asset_id from public.media_characters where id = 'a0000000-0000-4000-8000-0000000c0001') is null,
    'a deleted reference is no longer approved';
  assert exists (select 1 from public.media_storage_tombstones where bucket = 'media' and path = 'alice/ref1.jpg');
  perform pg_temp.expect_error('undelete', $s$
    update public.media_assets set status = 'ready' where id = 'a0000000-0000-4000-8000-0000000fa002' $s$,
    'P0001', 'media_asset_immutable');
  perform pg_temp.expect_error('approve a deleted reference', $s$
    update public.media_characters set approved_asset_id = 'a0000000-0000-4000-8000-0000000fa002'
     where id = 'a0000000-0000-4000-8000-0000000c0001' $s$, 'P0001', 'media_asset_pointer');
  -- Removing the row too: still one tombstone; the job keeps its record without the pointer.
  delete from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fa002';
  assert (select count(*) from public.media_storage_tombstones where path = 'alice/ref1.jpg') = 1;
  assert (select output_asset_id is null and status = 'completed' from public.media_jobs
           where id = 'a0000000-0000-4000-8000-0000000b0002'), 'a settled job loses only the pointer';
  -- A removed keyframe clears the shot's first frame and the job's output.
  delete from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fa001';
  assert (select keyframe_asset_id from public.media_shots where id = 'a0000000-0000-4000-8000-0000000d0001') is null;
  assert (select output_asset_id from public.media_jobs where id = 'a0000000-0000-4000-8000-0000000b0001') is null;
  assert exists (select 1 from public.media_storage_tombstones where path = 'alice/kf1.png');
  set constraints all immediate;
  set constraints all deferred;
  raise notice 'PASS a deleted asset leaves one storage tombstone and clears the pointers to it';
end $$;


-- -------------------------------------------------------- media_claim_jobs
-- Settle every active job left above (active → failed is always legal), so
-- only this section's jobs are due.
update public.media_jobs set status = 'failed', error_code = 'PROVIDER_FAILED'
 where status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling');

do $$
declare
  k1 uuid := pg_temp.job_at('queued');
  k2 uuid := pg_temp.job_at('queued');
  k3 uuid := pg_temp.job_at('provider_processing');
  k4 uuid := pg_temp.job_at('reconciling');
  k5 uuid := pg_temp.job_at('running');
  k6 uuid := pg_temp.job_at('running');
  k7 uuid := pg_temp.job_at('queued');
  k8 uuid := pg_temp.job_at('queued');
  k9 uuid := pg_temp.job_at('claimed');
  k10 uuid := pg_temp.job_at('failed');
  k11 uuid := pg_temp.job_at('completed');
  k12 uuid := pg_temp.job_at('running');
  got uuid[];
  m1 uuid;
  m2 uuid;
  m3 uuid;
begin
  update public.media_jobs set next_run_at = now() - interval '3 minutes', lease_owner = null where id = k1;
  update public.media_jobs set next_run_at = now() + interval '1 hour', lease_owner = null where id = k2;
  update public.media_jobs set next_run_at = now() - interval '2 minutes', lease_owner = null where id = k3;
  update public.media_jobs set next_run_at = now() - interval '1 minute', lease_owner = null where id = k4;
  -- k5 running under a live lease; k6 running, its lease expired (worker died).
  update public.media_jobs set next_run_at = now() - interval '10 minutes', lease_owner = 'alive',
         lease_expires_at = now() + interval '1 minute' where id = k5;
  update public.media_jobs set next_run_at = now() - interval '5 minutes', lease_owner = 'dead',
         lease_expires_at = now() - interval '1 second' where id = k6;
  -- k7 queued under another worker's live lease; k8 queued with an expired one.
  update public.media_jobs set next_run_at = now() - interval '270 seconds', lease_owner = 'alive',
         lease_expires_at = now() + interval '1 minute' where id = k7;
  update public.media_jobs set next_run_at = now() - interval '4 minutes', lease_owner = 'dead',
         lease_expires_at = now() - interval '1 second' where id = k8;
  -- k12 running without any lease (dropped): recoverable.
  update public.media_jobs set next_run_at = now() - interval '6 minutes', lease_owner = null where id = k12;
  -- k9 claimed, k10 failed and k11 completed are never leased.

  select array_agg(c.id order by c.ordinality) into got
    from public.media_claim_jobs('w1', 10, 120, '{}') with ordinality c;
  assert got = array[k12, k6, k8, k1, k3, k4],
    format('due jobs, oldest next_run_at first: got %s', got);
  assert (select bool_and(lease_owner = 'w1' and lease_expires_at = now() + interval '120 seconds')
            from public.media_jobs where id = any (got)), 'leased to w1 for 120 s';
  assert (select array_agg(status order by id) from public.media_jobs where id in (k6, k12)) = array['running', 'running'],
    'a recovered running job stays running (the worker decides what happened)';
  assert (select lease_owner from public.media_jobs where id = k5) = 'alive'
     and (select lease_owner from public.media_jobs where id = k7) = 'alive', 'live leases are left alone';
  assert (select count(*) from public.media_claim_jobs('w2', 10, 120, '{}')) = 0, 'nothing is leased twice';

  -- The stale worker's guarded writes no longer match.
  update public.media_jobs set status = 'failed', error_code = 'INTERRUPTED' where id = k6 and lease_owner = 'dead';
  assert (select status from public.media_jobs where id = k6) = 'running', 'a lost lease fences the old worker';

  -- An expired lease is taken over.
  update public.media_jobs set lease_expires_at = now() - interval '1 second' where id = k1;
  assert (select array_agg(id) from public.media_claim_jobs('w3', 10, 30, '{}')) = array[k1];
  assert (select lease_owner = 'w3' and lease_expires_at = now() + interval '30 seconds' from public.media_jobs where id = k1);

  -- The limit.
  m1 := pg_temp.job_at('queued');
  m2 := pg_temp.job_at('queued');
  m3 := pg_temp.job_at('queued');
  update public.media_jobs set next_run_at = now() - interval '10 minutes' where id = m1;
  update public.media_jobs set next_run_at = now() - interval '9 minutes' where id = m2;
  update public.media_jobs set next_run_at = now() - interval '8 minutes' where id = m3;
  assert (select array_agg(c.id order by c.ordinality) from public.media_claim_jobs('w4', 2, 60, '{}') with ordinality c)
         = array[m1, m2], 'at most p_limit jobs';
  assert (select array_agg(id) from public.media_claim_jobs('w5', 5, 60, '{}')) = array[m3];
  assert (select count(*) from public.media_claim_jobs('w6', 5, 60, '{}')) = 0;

  -- Not due yet; never claimed or settled jobs.
  assert (select lease_owner from public.media_jobs where id = k2) is null;
  assert (select count(*) from public.media_jobs where id in (k9, k10, k11) and lease_owner is not null) = 0;
  raise notice 'PASS media_claim_jobs leases due jobs oldest first, skips live leases, recovers expired ones, honours the limit';
end $$;

-- Provider slots for queued video jobs.
do $$
declare
  v1 uuid := pg_temp.job_at('queued', 'video_clip', 'vid');
  v2 uuid := pg_temp.job_at('queued', 'video_clip', 'vid');
  v3 uuid := pg_temp.job_at('queued', 'video_clip', 'vid');
  v4 uuid;
  v5 uuid;
  v6 uuid;
  v7 uuid;
  kf uuid;
begin
  update public.media_jobs set next_run_at = now() - interval '3 minutes' where id = v1;
  update public.media_jobs set next_run_at = now() - interval '2 minutes' where id = v2;
  update public.media_jobs set next_run_at = now() - interval '1 minute' where id = v3;

  assert (select array_agg(id) from public.media_claim_jobs('s1', 10, 120, '{"vid": 1}')) = array[v1], 'one slot';
  assert (select count(*) from public.media_claim_jobs('s2', 10, 120, '{"vid": 1}')) = 0,
    'a queued job just handed out holds its slot';
  assert (select array_agg(id) from public.media_claim_jobs('s3', 10, 120, '{"vid": 2}')) = array[v2];
  assert (select count(*) from public.media_claim_jobs('s4', 10, 120, '{"vid": 0}')) = 0, 'a listed provider without slots gets none';
  assert (select count(*) from public.media_claim_jobs('s5', 10, 120, '{"vid": "9"}')) = 0, 'a slot count must be a number';
  assert (select count(*) from public.media_claim_jobs('s5', 10, 120, '{"vid": -1}')) = 0, 'negative is none';
  assert (select count(*) from public.media_claim_jobs('s5', 10, 120, '{"vid": 2, "other": 9}')) = 0,
    'other providers'' slots aren''t this one''s';

  -- v1 submitted (at the provider), v2 mid-submit (running), v3's lease dropped.
  update public.media_jobs set status = 'running' where id in (v1, v2);
  update public.media_jobs set status = 'provider_processing', provider_task_id = 'vid-task-1',
         next_run_at = now() + interval '1 minute' where id = v1;
  update public.media_jobs set lease_owner = null where id = v3;
  assert (select count(*) from public.media_claim_jobs('s6', 10, 120, '{"vid": 2}')) = 0, 'running and at the provider are busy';
  assert (select array_agg(id) from public.media_claim_jobs('s7', 10, 120, '{"vid": 3}')) = array[v3];

  -- Reconciling holds a slot; a running job whose lease expired still does.
  v4 := pg_temp.job_at('queued', 'video_clip', 'vid');
  v5 := pg_temp.job_at('reconciling', 'video_clip', 'vid');
  update public.media_jobs set next_run_at = now() + interval '1 hour', lease_owner = null where id = v5;
  update public.media_jobs set lease_expires_at = now() - interval '1 second', next_run_at = now() + interval '1 hour'
   where id = v2;
  update public.media_jobs set lease_owner = null where id = v2;
  -- busy: v1 (provider_processing), v2 (running, no lease), v3 (queued, leased), v5 (reconciling) = 4
  assert (select count(*) from public.media_claim_jobs('s8', 10, 120, '{"vid": 4}') c where c.id = v4) = 0,
    'four busy, four slots';
  update public.media_jobs set lease_owner = 'keep', lease_expires_at = now() + interval '1 minute' where id = v2;
  assert (select array_agg(id) from public.media_claim_jobs('s9', 10, 120, '{"vid": 5}')) = array[v4], 'a fifth slot';

  -- Polls and image jobs are never held back by slots.
  v6 := pg_temp.job_at('provider_processing', 'video_clip', 'vid');
  update public.media_jobs set lease_owner = null, next_run_at = now() - interval '1 second' where id = v6;
  kf := pg_temp.job_at('queued', 'keyframe', 'vid');
  update public.media_jobs set next_run_at = now() - interval '2 seconds' where id = kf;
  assert (select array_agg(c.id order by c.ordinality) from public.media_claim_jobs('s10', 10, 120, '{}') with ordinality c)
         = array[kf, v6], 'an image job and a poll need no slot';

  -- Another provider's slots are its own.
  v7 := pg_temp.job_at('queued', 'video_clip', 'other');
  assert (select array_agg(id) from public.media_claim_jobs('s11', 10, 120, '{"other": 1, "vid": 0}')) = array[v7];
  raise notice 'PASS queued video jobs are leased only within their provider''s concurrency slots';
end $$;

-- A queued video job whose provider isn't listed (not wired in any more) is
-- leased without a slot (20261010213900_media_engine_fixes.sql): the worker
-- settles it without a provider call — before, it stayed queued, charged and
-- holding its subject forever. A listed provider keeps its limit.
do $$
declare
  g1 uuid := pg_temp.job_at('queued', 'video_clip', 'gone');
  g2 uuid := pg_temp.job_at('queued', 'video_clip', 'gone');
  busy uuid := pg_temp.job_at('provider_processing', 'video_clip', 'gone');
begin
  update public.media_jobs set next_run_at = now() - interval '2 minutes' where id = g1;
  update public.media_jobs set next_run_at = now() - interval '1 minute' where id = g2;
  update public.media_jobs set lease_owner = null, next_run_at = now() + interval '1 hour' where id = busy;
  assert (select count(*) from public.media_claim_jobs('g0', 10, 120, '{"gone": 1}') c where c.id in (g1, g2)) = 0,
    'listed: one slot, taken by the job at the provider';
  assert (select array_agg(c.id order by c.ordinality)
            from public.media_claim_jobs('g1', 10, 120, '{"vid": 5}') with ordinality c
           where c.id in (g1, g2)) = array[g1, g2],
    'not listed: leased (oldest first) although the provider has a job at work';
  assert (select count(*) from public.media_jobs where id in (g1, g2) and lease_owner = 'g1') = 2;
  raise notice 'PASS a queued video job whose provider isn''t listed is leased without a slot (the worker settles it)';
end $$;

do $$
begin
  perform pg_temp.expect_error('no worker', $s$ select * from public.media_claim_jobs(null, 1, 60, '{}') $s$, '22023');
  perform pg_temp.expect_error('blank worker', $s$ select * from public.media_claim_jobs('  ', 1, 60, '{}') $s$, '22023');
  perform pg_temp.expect_error('long worker', $s$ select * from public.media_claim_jobs(repeat('w', 101), 1, 60, '{}') $s$,
    '22023');
  perform pg_temp.expect_error('limit 0', $s$ select * from public.media_claim_jobs('w', 0, 60, '{}') $s$, '22023');
  perform pg_temp.expect_error('limit 101', $s$ select * from public.media_claim_jobs('w', 101, 60, '{}') $s$, '22023');
  perform pg_temp.expect_error('no limit', $s$ select * from public.media_claim_jobs('w', null, 60, '{}') $s$, '22023');
  perform pg_temp.expect_error('lease 0', $s$ select * from public.media_claim_jobs('w', 1, 0, '{}') $s$, '22023');
  perform pg_temp.expect_error('lease 3601', $s$ select * from public.media_claim_jobs('w', 1, 3601, '{}') $s$, '22023');
  perform pg_temp.expect_error('no slots', $s$ select * from public.media_claim_jobs('w', 1, 60, null) $s$, '22023');
  perform pg_temp.expect_error('slots not an object', $s$ select * from public.media_claim_jobs('w', 1, 60, '[]') $s$, '22023');
  raise notice 'PASS media_claim_jobs rejects bad arguments';
end $$;


-- --------------------------------------------- media_reserve_spend / finalize
do $$
declare
  big constant bigint := 1000000000000;
  j uuid := pg_temp.job_at('claimed');
  i integer;
  args bigint[];
  bad bigint;
begin
  -- Fail closed: any missing argument, a non-positive estimate or cap.
  perform pg_temp.expect_error('no job', format('select public.media_reserve_spend(null, %L, 1, 9, 9, 9, 9)',
    'a1a1a1a1-0000-4000-8000-000000000001'), '22023');
  perform pg_temp.expect_error('no user', format('select public.media_reserve_spend(%L, null, 1, 9, 9, 9, 9)', j), '22023');
  for i in 1..5 loop
    args := array[1, 9, 9, 9, 9]::bigint[];
    args[i] := null;
    perform pg_temp.expect_error(format('argument %s null', i + 2), format(
      'select public.media_reserve_spend(%L, %L, %s, %s, %s, %s, %s)', j, 'a1a1a1a1-0000-4000-8000-000000000001',
      coalesce(args[1]::text, 'null'), coalesce(args[2]::text, 'null'), coalesce(args[3]::text, 'null'),
      coalesce(args[4]::text, 'null'), coalesce(args[5]::text, 'null')), '22023');
    foreach bad in array array[0, -1]::bigint[] loop
      args[i] := bad;
      perform pg_temp.expect_error(format('argument %s = %s', i + 2, bad), format(
        'select public.media_reserve_spend(%L, %L, %s, %s, %s, %s, %s)', j, 'a1a1a1a1-0000-4000-8000-000000000001',
        args[1], args[2], args[3], args[4], args[5]), '22023');
    end loop;
  end loop;
  -- Only for this user's claimed job.
  perform pg_temp.expect_error('someone else''s job', format('select public.media_reserve_spend(%L, %L, 1, 9, 9, 9, 9)',
    j, 'b2b2b2b2-0000-4000-8000-000000000002'), '22023');
  perform pg_temp.expect_error('a job that doesn''t exist', format('select public.media_reserve_spend(%L, %L, 1, 9, 9, 9, 9)',
    gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001'), '22023');
  perform pg_temp.expect_error('a queued job', format('select public.media_reserve_spend(%L, %L, 1, 9, 9, 9, 9)',
    pg_temp.job_at('queued'), 'a1a1a1a1-0000-4000-8000-000000000001'), '22023');
  assert (select count(*) from public.media_spend_reservations) = 0, 'nothing reserved by a refused call';
  raise notice 'PASS media_reserve_spend raises on any missing or non-positive argument and on a job that isn''t a fresh claim';
end $$;

-- Each cap on its own (the others set out of reach), each case rolled back.
create function pg_temp.reserve(p_estimate bigint, p_ud bigint, p_um bigint, p_gd bigint, p_gm bigint)
returns boolean
language sql
as $$
  select public.media_reserve_spend(pg_temp.job_at('claimed'), 'a1a1a1a1-0000-4000-8000-000000000001', p_estimate,
                                    p_ud, p_um, p_gd, p_gm)
$$;
grant execute on function pg_temp.reserve(bigint, bigint, bigint, bigint, bigint) to service_role;

-- A spend row of `p_user` on `p_day` (estimate, optional actual and release).
create function pg_temp.spent(p_user uuid, p_day date, p_estimate bigint, p_actual bigint default null,
                              p_released boolean default false)
returns void
language sql
as $$
  insert into public.media_spend_reservations (job_id, user_id, day, month, estimate_micros, actual_micros, released_at)
  values (gen_random_uuid(), p_user, p_day, date_trunc('month', p_day::timestamp)::date, p_estimate, p_actual,
          case when p_released then now() end)
$$;
grant execute on function pg_temp.spent(uuid, date, bigint, bigint, boolean) to service_role;

do $$
declare
  big constant bigint := 1000000000000;
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  bob constant uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
  today constant date := (now() at time zone 'utc')::date;
  this_month constant date := date_trunc('month', (now() at time zone 'utc'))::date;
  -- Another day of this month, and a day of last month.
  other_day constant date := case when today = this_month then today + 1 else today - 1 end;
  last_month constant date := this_month - 1;
  c text;
begin
  foreach c in array array['user day', 'user month', 'global day', 'global month', 'released', 'actual', 'last month',
                           'boundary'] loop
    begin
      if c = 'user day' then
        perform pg_temp.spent(alice, today, 600);
        perform pg_temp.spent(alice, other_day, 5000);   -- another day: not today's
        perform pg_temp.spent(bob, today, 5000);         -- another user: not Alice's
        assert not pg_temp.reserve(401, 1000, big, big, big), 'over the user''s daily cap';
        assert pg_temp.reserve(400, 1000, big, big, big), 'up to the user''s daily cap';
      elsif c = 'user month' then
        perform pg_temp.spent(alice, other_day, 600);
        perform pg_temp.spent(bob, today, 5000);
        assert not pg_temp.reserve(401, 401, 1000, big, big), 'over the user''s monthly cap';
        assert pg_temp.reserve(400, 400, 1000, big, big), 'the daily cap counts only today';
      elsif c = 'global day' then
        perform pg_temp.spent(bob, today, 600);
        perform pg_temp.spent(bob, other_day, 5000);
        assert not pg_temp.reserve(401, 401, 401, 1000, big), 'over the global daily cap (Bob''s spend counts)';
        assert pg_temp.reserve(400, 400, 400, 1000, big), 'Bob''s spend isn''t Alice''s';
      elsif c = 'global month' then
        perform pg_temp.spent(bob, other_day, 600);
        assert not pg_temp.reserve(401, 401, 401, 401, 1000), 'over the global monthly cap';
        assert pg_temp.reserve(400, 400, 400, 400, 1000);
      elsif c = 'released' then
        perform pg_temp.spent(alice, today, 600, null, true);
        perform pg_temp.spent(bob, today, 600, null, true);
        assert pg_temp.reserve(400, 400, 400, 400, 400), 'released reservations don''t count';
      elsif c = 'actual' then
        perform pg_temp.spent(alice, today, 600, 100);
        assert not pg_temp.reserve(401, 500, big, big, big), 'the actual cost replaces the estimate';
        assert pg_temp.reserve(400, 500, big, big, big);
        perform pg_temp.spent(alice, today, 100, 900);
        -- today: 100 (actual) + 400 (estimate) + 900 (actual over its estimate of 100) = 1400
        assert not pg_temp.reserve(1, 1400, big, big, big), 'an actual above the estimate counts in full';
        assert pg_temp.reserve(1, 1401, big, big, big);
      elsif c = 'last month' then
        perform pg_temp.spent(alice, last_month, 5000);
        perform pg_temp.spent(bob, last_month, 5000);
        assert pg_temp.reserve(400, 400, 400, 400, 400), 'last month''s spend doesn''t count';
      elsif c = 'boundary' then
        -- Exactly at every cap is allowed; one micro-dollar over any is not.
        perform pg_temp.spent(alice, today, 600);
        assert not pg_temp.reserve(401, 1000, 1000, 1000, 1000);
        assert pg_temp.reserve(400, 1000, 1000, 1000, 1000);
        assert not pg_temp.reserve(1, 1001, 1001, 1001, 1000), 'the last cap binds too';
      end if;
      raise exception using errcode = 'ZZ999';
    exception when sqlstate 'ZZ999' then null;
    end;
  end loop;
  assert (select count(*) from public.media_spend_reservations) = 0;
  raise notice 'PASS media_reserve_spend refuses over each of the four caps (UTC day/month; released and actual spend)';
end $$;

do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  j uuid := pg_temp.job_at('claimed');
  k uuid := pg_temp.job_at('claimed');
  v_claim uuid;
  r record;
begin
  -- Idempotent per job: the same job again is true and reserves nothing more.
  assert public.media_reserve_spend(j, alice, 600, 1000, 1000, 1000, 1000);
  assert public.media_reserve_spend(j, alice, 600, 1000, 1000, 1000, 1000), 'a retry of the same job';
  assert public.media_reserve_spend(j, alice, 600, 1, 1, 1, 1), 'a retry is not re-checked against the caps';
  assert (select count(*) from public.media_spend_reservations where job_id = j) = 1;
  assert not public.media_reserve_spend(j, 'b2b2b2b2-0000-4000-8000-000000000002', 600, 1000, 1000, 1000, 1000),
    'another user can''t use the job''s reservation';
  select * into r from public.media_spend_reservations where job_id = j;
  assert r.user_id = alice and r.day = (now() at time zone 'utc')::date
     and r.month = date_trunc('month', now() at time zone 'utc')::date and r.estimate_micros = 600
     and r.actual_micros is null and r.released_at is null, 'the reservation row';
  -- The job moved on (queued): still idempotent.
  update public.media_jobs set status = 'queued' where id = j;
  assert public.media_reserve_spend(j, alice, 600, 1000, 1000, 1000, 1000);

  -- Finalize: the actual cost (idempotent; never released afterwards).
  perform public.media_finalize_spend(j, 300, false);
  perform public.media_finalize_spend(j, 300, false);
  assert (select actual_micros = 300 and released_at is null from public.media_spend_reservations where job_id = j);
  perform public.media_finalize_spend(j, null, true);
  assert (select released_at is null from public.media_spend_reservations where job_id = j),
    'a job that reached the provider keeps counting';
  assert public.media_reserve_spend(k, alice, 700, 1000, 1000, 1000, 1000), '300 actual + 700 = 1000';

  -- Release: a job that never reached the provider (idempotent).
  perform public.media_finalize_spend(k, null, true);
  select * into r from public.media_spend_reservations where job_id = k;
  assert r.released_at = now();
  perform public.media_finalize_spend(k, null, true);
  assert (select released_at = r.released_at from public.media_spend_reservations where job_id = k);
  assert not public.media_reserve_spend(k, alice, 700, 1000, 1000, 1000, 1000), 'a released reservation isn''t live again';
  -- …unless it did reach the provider after all (a late answer): its cost counts.
  perform public.media_finalize_spend(k, 50, false);
  assert (select actual_micros = 50 and released_at is null from public.media_spend_reservations where job_id = k);
  -- A claim refused after its reservation (quota, credits) is deleted: the
  -- reservation stops counting even if the caller didn't release it.
  v_claim := pg_temp.job_at('claimed');
  assert public.media_reserve_spend(v_claim, alice, 1, 1000000, 1000000, 1000000, 1000000);
  delete from public.media_jobs where id = v_claim;
  assert (select released_at = now() from public.media_spend_reservations where job_id = v_claim),
    'a deleted claim''s reservation is released';
  -- A job without a reservation: nothing happens.
  perform public.media_finalize_spend(gen_random_uuid(), 10, false);
  perform public.media_finalize_spend(gen_random_uuid(), null, true);
  assert (select count(*) from public.media_spend_reservations) = 3;

  perform pg_temp.expect_error('no job', 'select public.media_finalize_spend(null, 1, false)', '22023');
  perform pg_temp.expect_error('no flag', format('select public.media_finalize_spend(%L, 1, null)', j), '22023');
  perform pg_temp.expect_error('release with a cost', format('select public.media_finalize_spend(%L, 1, true)', j), '22023');
  perform pg_temp.expect_error('no cost', format('select public.media_finalize_spend(%L, null, false)', j), '22023');
  perform pg_temp.expect_error('negative cost', format('select public.media_finalize_spend(%L, -1, false)', j), '22023');
  raise notice 'PASS spend reservations are idempotent per job; finalize records the actual cost or releases, idempotently';
end $$;


-- -------------------------------- media_extend_spend (20261011162753_media_spend_extend.sql)
-- Before an image job's next provider call: its live reservation is raised to
-- the new total only within the caps of the reservation's own UTC day/month.
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  j uuid;
  i integer;
  args bigint[];
  bad bigint;
begin
  -- Rolled back at the end (ZZ999): no job or reservation is left for the suites below.
  begin
  j := pg_temp.job_at('claimed');
  assert public.media_reserve_spend(j, alice, 300, 1000000, 1000000, 1000000, 1000000);
  update public.media_jobs set status = 'queued' where id = j;
  -- Fail closed: any missing argument, a non-positive total or cap.
  perform pg_temp.expect_error('no job', format('select public.media_extend_spend(null, %L, 600, 9, 9, 9, 9)', alice), '22023');
  perform pg_temp.expect_error('no user', format('select public.media_extend_spend(%L, null, 600, 9, 9, 9, 9)', j), '22023');
  for i in 1..5 loop
    args := array[600, 9, 9, 9, 9]::bigint[];
    args[i] := null;
    perform pg_temp.expect_error(format('argument %s null', i + 2), format(
      'select public.media_extend_spend(%L, %L, %s, %s, %s, %s, %s)', j, alice,
      coalesce(args[1]::text, 'null'), coalesce(args[2]::text, 'null'), coalesce(args[3]::text, 'null'),
      coalesce(args[4]::text, 'null'), coalesce(args[5]::text, 'null')), '22023');
    foreach bad in array array[0, -1]::bigint[] loop
      args[i] := bad;
      perform pg_temp.expect_error(format('argument %s = %s', i + 2, bad), format(
        'select public.media_extend_spend(%L, %L, %s, %s, %s, %s, %s)', j, alice,
        args[1], args[2], args[3], args[4], args[5]), '22023');
    end loop;
  end loop;
  assert (select estimate_micros = 300 and actual_micros is null and released_at is null
            from public.media_spend_reservations where job_id = j), 'a refused call changes nothing';
  raise exception using errcode = 'ZZ999';
  exception when sqlstate 'ZZ999' then null;
  end;
  raise notice 'PASS media_extend_spend raises on any missing or non-positive argument';
end $$;

do $$
declare
  big constant bigint := 1000000000000;
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  bob constant uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
  today constant date := (now() at time zone 'utc')::date;
  this_month constant date := date_trunc('month', (now() at time zone 'utc'))::date;
  other_day constant date := case when today = this_month then today + 1 else today - 1 end;
  j uuid;
  k uuid;
  c text;
  reserved constant text := 'select estimate_micros || ''/'' || coalesce(actual_micros::text, ''-'') || ''/'' || (released_at is null)
                               from public.media_spend_reservations where job_id = %L';
  state text;
begin
  foreach c in array array['caps', 'idempotent', 'who and what', 'own day'] loop
    begin
      -- Only this case's spend counts (the suites above left reservations; rolled back with the case).
      delete from public.media_spend_reservations;
      -- Alice's queued image job reserved 300 today; Alice spent 200 more today, Bob 400.
      j := pg_temp.job_at('claimed');
      assert public.media_reserve_spend(j, alice, 300, big, big, big, big);
      update public.media_jobs set status = 'queued' where id = j;
      perform pg_temp.spent(alice, today, 200);
      perform pg_temp.spent(bob, today, 400);
      if c = 'caps' then
        -- To 600 (+300): Alice's day 500 → 800, everyone's 900 → 1200.
        assert not public.media_extend_spend(j, alice, 600, 799, big, big, big), 'over the user''s daily cap';
        assert not public.media_extend_spend(j, alice, 600, big, 799, big, big), 'over the user''s monthly cap';
        assert not public.media_extend_spend(j, alice, 600, big, big, 1199, big), 'over the global daily cap (Bob counts)';
        assert not public.media_extend_spend(j, alice, 600, big, big, big, 1199), 'over the global monthly cap';
        execute format(reserved, j) into state;
        assert state = '300/-/true', 'a refused extension changes nothing: ' || state;
        assert public.media_extend_spend(j, alice, 600, 800, 800, 1200, 1200), 'exactly at every cap';
        execute format(reserved, j) into state;
        assert state = '300/600/true', 'the reservation counts the new total: ' || state;
        -- The new total counts against everyone else's next reservation and extension.
        k := pg_temp.job_at('claimed');
        assert not public.media_reserve_spend(k, alice, 1, 800, big, big, big), 'the extension fills Alice''s day';
      elsif c = 'idempotent' then
        assert public.media_extend_spend(j, alice, 600, big, big, big, big);
        assert public.media_extend_spend(j, alice, 600, 1, 1, 1, 1), 'the same total again: true, not re-checked';
        assert public.media_extend_spend(j, alice, 300, 1, 1, 1, 1), 'a smaller total: true, nothing lowered';
        execute format(reserved, j) into state;
        assert state = '300/600/true', state;
        -- A running job (the worker's next call) too; the recorded cost replaces it later.
        update public.media_jobs set status = 'running', lease_owner = 'w', lease_expires_at = now() + interval '2 minutes'
         where id = j;
        assert public.media_extend_spend(j, alice, 900, big, big, big, big);
        perform public.media_finalize_spend(j, 650, false);
        execute format(reserved, j) into state;
        assert state = '300/650/true', state;
      elsif c = 'who and what' then
        assert not public.media_extend_spend(j, bob, 600, big, big, big, big), 'another user';
        assert not public.media_extend_spend(gen_random_uuid(), alice, 600, big, big, big, big), 'no reservation';
        -- A claimed job (not started) or a settled one: false.
        k := pg_temp.job_at('claimed');
        assert public.media_reserve_spend(k, alice, 100, big, big, big, big);
        assert not public.media_extend_spend(k, alice, 200, big, big, big, big), 'a claim';
        update public.media_jobs set status = 'failed', error_code = 'PROVIDER_UNAVAILABLE' where id = j;
        assert not public.media_extend_spend(j, alice, 600, big, big, big, big), 'a settled job';
        -- A released reservation (the job never reached a provider) isn't live again.
        k := pg_temp.job_at('claimed');
        assert public.media_reserve_spend(k, alice, 100, big, big, big, big);
        update public.media_jobs set status = 'queued' where id = k;
        perform public.media_finalize_spend(k, null, true);
        assert not public.media_extend_spend(k, alice, 200, big, big, big, big), 'a released reservation';
        execute format(reserved, k) into state;
        assert state = '100/-/false', state;
        execute format(reserved, j) into state;
        assert state = '300/-/true', state;
      elsif c = 'own day' then
        -- A reservation of another day of this month counts in that day: today's spend doesn't bind its day cap.
        update public.media_spend_reservations set day = other_day where job_id = j;
        assert public.media_extend_spend(j, alice, 600, 600, big, big, big), 'its own day: 300 + 300';
        perform pg_temp.spent(alice, other_day, 1);
        assert not public.media_extend_spend(j, alice, 900, 900, big, big, big), 'its own day: 601 + 300';
        -- …but the month is shared.
        assert not public.media_extend_spend(j, alice, 900, big, 1100, big, big), 'the month: 200 + 600 + 1 + 300';
        assert public.media_extend_spend(j, alice, 900, big, 1101, big, big);
      end if;
      raise exception using errcode = 'ZZ999';
    exception when sqlstate 'ZZ999' then null;
    end;
  end loop;
  raise notice 'PASS media_extend_spend raises a live reservation of a queued/running job only within the four caps of its own day and month; idempotent; nothing else';
end $$;


-- ---------------------------------------------------------------- deletion
do $$
declare
  v_job uuid := pg_temp.job_at('queued', 'keyframe');
  v_shot uuid := (select shot_id from public.media_jobs where id = v_job);
  v_char_job uuid := pg_temp.job_at('failed');
  v_char uuid := (select character_id from public.media_jobs where id = v_char_job);
  v_failed_job uuid := pg_temp.job_at('failed', 'video_clip');
  v_failed_shot uuid := (select shot_id from public.media_jobs where id = v_failed_job);
  v_shot2 uuid;
begin
  -- A shot or character that still has jobs can't go on its own (checked at commit).
  perform pg_temp.expect_error('delete a shot with a job', format(
    'delete from public.media_shots where id = %L; set constraints media_jobs_shot_owner_fk immediate', v_shot), '23503');
  -- Settled jobs count too (the ledger and the job history keep pointing at the shot).
  perform pg_temp.expect_error('delete a shot whose only job failed', format(
    'delete from public.media_shots where id = %L; set constraints media_jobs_shot_owner_fk immediate', v_failed_shot),
    '23503');
  perform pg_temp.expect_error('delete a character with a job', format(
    'delete from public.media_characters where id = %L; set constraints media_jobs_character_owner_fk immediate', v_char),
    '23503');
  set constraints all deferred;
  -- Without jobs, a shot goes with its links and files (tombstoned).
  insert into public.media_shots
    (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
          'a0000000-0000-4000-8000-0000000e0a11', 'a0000000-0000-4000-8000-0000000e5a01', 1, 'Gone', 5, 'off')
  returning id into v_shot2;
  insert into public.media_shot_characters (shot_id, character_id, user_id)
  values (v_shot2, 'a0000000-0000-4000-8000-0000000c0001', 'a1a1a1a1-0000-4000-8000-000000000001');
  insert into public.media_assets (user_id, story_id, kind, shot_id, bucket, path, mime, byte_size, width, height, sha256)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'keyframe', v_shot2, 'media',
          'alice/gone.png', 'image/png', 10, 768, 1376, repeat('d', 64));
  delete from public.media_shots where id = v_shot2;
  set constraints all immediate;
  set constraints all deferred;
  assert not exists (select 1 from public.media_shot_characters where shot_id = v_shot2);
  assert not exists (select 1 from public.media_assets where shot_id = v_shot2);
  assert exists (select 1 from public.media_storage_tombstones where path = 'alice/gone.png');
  raise notice 'PASS a shot or character with jobs can''t be deleted alone; without, it goes with its links and files';
end $$;

-- The media kill switch's operator refund (docs/PRODUCTION_CHECKLIST.md §10,
-- the SQL verbatim): while media stays off, never-sent queued jobs — the rule
-- cancelJob applies — are cancelled with plain SQL and their spend released;
-- jobs a worker holds or that may have reached the provider are left alone,
-- and the maintenance sweep then lists each cancelled, charged job for its
-- refund (ops_unsettled_users).
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  big constant bigint := 1000000000000;
  fresh uuid := pg_temp.job_at('claimed');
  tried uuid := pg_temp.job_at('queued');
  leased uuid := pg_temp.job_at('queued');
  clip uuid := pg_temp.job_at('queued', 'video_clip');
  sent uuid := pg_temp.job_at('provider_processing', 'video_clip');
  listed_before integer;
  j record;
begin
  -- A started job: reserved, charged, queued.
  assert public.media_reserve_spend(fresh, alice, 50000, big, big, big, big), 'reserved';
  perform public.grant_credits(alice, 100, 'admin_grant', 'media-test:operator-refund');
  perform public.deduct_credits(alice, 10, 'media_job:' || fresh::text);
  update public.media_jobs set status = 'queued' where id = fresh;
  -- An image job a worker called once, queued again (it may have been generated and billed).
  update public.media_jobs set status = 'running', attempts = 1, lease_owner = 'w', lease_expires_at = now() + interval '2 minutes'
   where id = tried;
  update public.media_jobs set status = 'queued', lease_owner = null where id = tried;
  -- A queued job a live worker lease holds.
  update public.media_jobs set lease_owner = 'w', lease_expires_at = now() + interval '2 minutes' where id = leased;
  -- A clip whose submits were refused before any task existed (nothing at the provider).
  update public.media_jobs set attempts = 2 where id = clip;
  select coalesce(sum(media), 0) into listed_before from public.ops_unsettled_users(now(), 50) where user_id = alice;

  execute $sql$
  with cancelled as (
    update public.media_jobs set status = 'cancelled'
     where status = 'queued' and submitted_at is null
       and (kind = 'video_clip' or attempts = 0)
       and (lease_owner is null or lease_expires_at < now())
    returning id
  )
  select public.media_finalize_spend(id, null, true) from cancelled;   -- releases their spend reservations
  $sql$;

  select * into j from public.media_jobs where id = fresh;
  assert j.status = 'cancelled' and j.error_code = 'CANCELLED' and j.completed_at is not null and not j.credits_refunded,
    'the never-sent job is cancelled, its refund pending';
  assert (select released_at is not null from public.media_spend_reservations where job_id = fresh), 'its spend released';
  assert (select status from public.media_jobs where id = clip) = 'cancelled', 'a clip never submitted is cancelled too';
  assert (select status from public.media_jobs where id = tried) = 'queued', 'an image job already called is left alone';
  assert (select status from public.media_jobs where id = leased) = 'queued', 'a job a worker holds is left alone';
  assert (select status from public.media_jobs where id = sent) = 'provider_processing', 'a job at the provider is left alone';
  -- The sweep now has the charged one to refund (the uncharged clip is final only after the charge deferral).
  assert (select coalesce(sum(media), 0) from public.ops_unsettled_users(now(), 50) where user_id = alice) = listed_before + 1,
    'the maintenance sweep lists the cancelled, charged job for its refund';
  raise notice 'PASS the media kill switch''s operator refund cancels exactly the never-sent jobs and releases their spend';
end $$;

-- ---------------------------------------------------------------- retention
-- media_retention_sweep (20261011152629_media_retention.sql): off unless a
-- cutoff is given, never younger than 7 days, oldest first within the limit;
-- the unapproved rule takes only files nothing points at, the approved rule
-- only pointed-at ones (their pointers clear); files an active job produced
-- or reads are skipped; marking tombstones the file; jobs, the ledger and
-- spend reservations never change; idempotent. Fixtures (all Alice's unless
-- noted, created N days ago; R2 on a story of its own, R1 and S9 on another —
-- the three jobs in progress below would be one more than a story may have,
-- 20261011174719_media_story_in_flight.sql):
--   r1 (character R1) unapproved 40 d   r2 (R1) unapproved 10 d (too young for 30 d)
--   r3 (R2) approved 100 d              r4 (R1) unapproved 100 d, a queued keyframe job's reference input
--   r5 (R2) unapproved 100 d, produced by R2's running job
--   k1 (shot S9) approved keyframe 100 d   k2 (S9) unapproved keyframe 100 d, a queued clip job's first frame
--   t1 (S9) selected take 100 d         t2 (S9) unapproved clip 100 d
--   d1 (R1) already deleted 100 d       b1 Bob's unapproved reference 40 d
do $$
declare
  alice constant uuid := 'a1a1a1a1-0000-4000-8000-000000000001';
  bob constant uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
  -- R2's story, and R1's and S9's (with an episode and its generated script version).
  ra constant uuid := 'a0000000-0000-4000-8000-0000000005e1';
  rb constant uuid := 'a0000000-0000-4000-8000-0000000005e2';
  rb_episode constant uuid := 'a0000000-0000-4000-8000-0000000e0e21';
  rb_version constant uuid := 'a0000000-0000-4000-8000-0000000e5e21';
  r1c constant uuid := 'a0000000-0000-4000-8000-0000000c0101';
  r2c constant uuid := 'a0000000-0000-4000-8000-0000000c0102';
  s9 constant uuid := 'a0000000-0000-4000-8000-0000000d0101';
  r2_job constant uuid := 'a0000000-0000-4000-8000-0000000b0101';
  kf_job constant uuid := 'a0000000-0000-4000-8000-0000000b0102';
  clip_job constant uuid := 'a0000000-0000-4000-8000-0000000b0103';
  ids uuid[];
  v_ledger text;
  v_jobs text;
  v_spend text;
  v_fresh bigint;
  r record;
begin
  insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
    (ra, alice, gen_random_uuid(), 'Retention Story A', repeat('r', 30), 5, 60),
    (rb, alice, gen_random_uuid(), 'Retention Story B', repeat('r', 30), 5, 60);
  insert into public.episodes (id, user_id, story_id, episode_number) values (rb_episode, alice, rb, 1);
  perform pg_temp.add_version(rb_version, rb_episode, alice, 'episode', 'completed',
    '{"title": "R", "scenes": [{"number": 1}]}');
  insert into public.media_characters (id, user_id, story_id, display_name) values
    (r1c, alice, rb, 'Retention One'), (r2c, alice, ra, 'Retention Two');
  insert into public.media_shots
    (id, user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
  values (s9, alice, rb, rb_episode, rb_version, 1, 'Retention shot', 8, 'native');

  insert into public.media_assets
    (id, user_id, story_id, kind, character_id, shot_id, bucket, path, mime, byte_size, width, height,
     duration_ms, video_codec, has_audio, sha256, created_at)
  select v.id::uuid, alice, case when v.character_id::uuid = r2c then ra else rb end, v.kind, v.character_id::uuid,
         v.shot_id::uuid, 'media', 'retention/' || v.name,
         case when v.kind = 'video_clip' then 'video/mp4' else 'image/png' end, 100, 720, 1280,
         case when v.kind = 'video_clip' then 8000 end, case when v.kind = 'video_clip' then 'avc1' end,
         case when v.kind = 'video_clip' then true end, repeat('e', 64), now() - make_interval(days => v.age)
    from (values
      ('a0000000-0000-4000-8000-0000000fe001', 'r1.png', 'character_reference', r1c::text, null, 40),
      ('a0000000-0000-4000-8000-0000000fe002', 'r2.png', 'character_reference', r1c::text, null, 10),
      ('a0000000-0000-4000-8000-0000000fe003', 'r3.png', 'character_reference', r2c::text, null, 100),
      ('a0000000-0000-4000-8000-0000000fe004', 'r4.png', 'character_reference', r1c::text, null, 100),
      ('a0000000-0000-4000-8000-0000000fe011', 'k1.png', 'keyframe', null, s9::text, 100),
      ('a0000000-0000-4000-8000-0000000fe012', 'k2.png', 'keyframe', null, s9::text, 100),
      ('a0000000-0000-4000-8000-0000000fe021', 't1.mp4', 'video_clip', null, s9::text, 100),
      ('a0000000-0000-4000-8000-0000000fe022', 't2.mp4', 'video_clip', null, s9::text, 100),
      ('a0000000-0000-4000-8000-0000000fe031', 'd1.png', 'character_reference', r1c::text, null, 100)
    ) v (id, name, kind, character_id, shot_id, age);
  insert into public.media_assets
    (id, user_id, story_id, kind, character_id, bucket, path, mime, byte_size, width, height, sha256, created_at)
  values ('b0000000-0000-4000-8000-0000000fe001', bob, 'b0000000-0000-4000-8000-0000000005b1', 'character_reference',
          'b0000000-0000-4000-8000-0000000c0001', 'media', 'retention/b1.png', 'image/png', 100, 768, 1376,
          repeat('e', 64), now() - interval '40 days');
  update public.media_assets set status = 'deleted' where id = 'a0000000-0000-4000-8000-0000000fe031';
  delete from public.media_storage_tombstones where path = 'retention/d1.png';
  update public.media_characters set approved_asset_id = 'a0000000-0000-4000-8000-0000000fe003' where id = r2c;
  update public.media_shots
     set keyframe_asset_id = 'a0000000-0000-4000-8000-0000000fe011',
         selected_take_asset_id = 'a0000000-0000-4000-8000-0000000fe021'
   where id = s9;

  -- R2's reference job is running and produced r5; a keyframe job of S9 is queued with r4 as a
  -- reference; a clip job of S9 is queued with k2 as its first frame.
  insert into public.media_jobs
    (id, user_id, request_id, kind, character_id, shot_id, credits_charged, estimate_usd_micros, provider, model,
     price_version, input) values
    (r2_job, alice, gen_random_uuid(), 'character_reference', r2c, null, 10, 50000, 'fake', 'fake-image', 'v1',
     '{"prompt": "r", "references": []}'),
    (kf_job, alice, gen_random_uuid(), 'keyframe', null, s9, 10, 50000, 'fake', 'fake-image', 'v1',
     '{"prompt": "k", "references": [{"assetId": "a0000000-0000-4000-8000-0000000fe004", "path": "retention/r4.png", "mime": "image/png"}]}'),
    (clip_job, alice, gen_random_uuid(), 'video_clip', null, s9, 160, 896000, 'fake', 'fake-video', 'v1',
     '{"prompt": "c", "durationSeconds": 8, "audio": "native", "keyframe": {"assetId": "a0000000-0000-4000-8000-0000000fe012", "path": "retention/k2.png", "mime": "image/png"}}');
  update public.media_jobs set status = 'queued' where id in (r2_job, kf_job, clip_job);
  update public.media_jobs set status = 'running', lease_owner = 'w', lease_expires_at = now() + interval '2 minutes'
   where id = r2_job;
  insert into public.media_assets
    (id, user_id, story_id, kind, character_id, job_id, bucket, path, mime, byte_size, width, height, sha256, created_at)
  values ('a0000000-0000-4000-8000-0000000fe005', alice, ra, 'character_reference', r2c, r2_job, 'media',
          'retention/r5.png', 'image/png', 100, 768, 1376, repeat('e', 64), now() - interval '100 days');
  set constraints all immediate;
  set constraints all deferred;

  -- The view's cost columns follow the frozen input (no prompt).
  select * into r from public.ops_media_job_costs where job_id = clip_job;
  assert r.clip_seconds = 8 and r.clip_audio = 'native' and r.reference_images is null and r.price_credits = 160
         and r.credits_charged = 0 and r.estimate_usd_micros = 896000, 'ops_media_job_costs reads the clip''s length and sound';
  select * into r from public.ops_media_job_costs where job_id = kf_job;
  assert r.reference_images = 1 and r.clip_seconds is null and r.clip_audio is null, 'and a keyframe''s reference count';

  select md5(coalesce(string_agg(t::text, ',' order by t.id), '')) into v_ledger from public.credit_transactions t;
  select md5(string_agg(j::text, ',' order by j.id)) into v_jobs from public.media_jobs j;
  select md5(coalesce(string_agg(s::text, ',' order by s.job_id), '')) into v_spend from public.media_spend_reservations s;

  -- Argument checks: fail closed.
  perform pg_temp.expect_error('no limit',
    'select * from public.media_retention_sweep(now() - interval ''30 days'', null, null)', '22023');
  perform pg_temp.expect_error('limit 0',
    'select * from public.media_retention_sweep(now() - interval ''30 days'', null, 0)', '22023');
  perform pg_temp.expect_error('limit 501',
    'select * from public.media_retention_sweep(now() - interval ''30 days'', null, 501)', '22023');
  perform pg_temp.expect_error('an unapproved cutoff younger than 7 days',
    'select * from public.media_retention_sweep(now() - interval ''6 days 23 hours'', null, 10)', '22023');
  perform pg_temp.expect_error('an approved cutoff younger than 7 days',
    'select * from public.media_retention_sweep(null, now() - interval ''1 day'', 10)', '22023');
  perform pg_temp.expect_error('a cutoff in the future',
    'select * from public.media_retention_sweep(''infinity'', null, 10)', '22023');
  -- Both rules off: nothing at all.
  select * into r from public.media_retention_sweep(null, null, 500);
  assert r.unapproved = 0 and r.approved = 0, 'both rules off: nothing marked';
  assert (select count(*) from public.media_assets where path like 'retention/%' and status = 'ready') = 10,
    'both rules off: every file stays';
  -- Exactly 7 days is allowed (nothing that young here).
  select * into r from public.media_retention_sweep(now() - interval '7 days', null, 1);
  assert r.unapproved = 1 and r.approved = 0, 'a 7-day cutoff is accepted; limit 1 marks one';
  assert (select status from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fe022') = 'deleted',
    'oldest first: the 100-day unapproved clip t2 went first';
  assert exists (select 1 from public.media_storage_tombstones where path = 'retention/t2.mp4'), 'its file is tombstoned';

  -- The unapproved rule (30 days).
  select * into r from public.media_retention_sweep(now() - interval '30 days', null, 500);
  assert r.unapproved = 2 and r.approved = 0, format('r1 and Bob''s b1, got %s/%s', r.unapproved, r.approved);
  select array_agg(id order by id) into ids from public.media_assets where path like 'retention/%' and status = 'deleted';
  assert ids = array['a0000000-0000-4000-8000-0000000fe001', 'a0000000-0000-4000-8000-0000000fe022',
                     'a0000000-0000-4000-8000-0000000fe031', 'b0000000-0000-4000-8000-0000000fe001']::uuid[],
    format('only the old unpointed files are deleted (and d1 from before), got %s', ids);
  assert (select count(*) from public.media_storage_tombstones
           where path in ('retention/r1.png', 'retention/b1.png', 'retention/t2.mp4')) = 3, 'their files are tombstoned';
  assert not exists (select 1 from public.media_storage_tombstones where path = 'retention/d1.png'),
    'an asset deleted before isn''t tombstoned again';
  assert (select approved_asset_id from public.media_characters where id = r2c) = 'a0000000-0000-4000-8000-0000000fe003'
     and (select keyframe_asset_id = 'a0000000-0000-4000-8000-0000000fe011'
                 and selected_take_asset_id = 'a0000000-0000-4000-8000-0000000fe021'
            from public.media_shots where id = s9),
    'approved files and their pointers stay without the approved rule';
  assert (select status from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fe002') = 'ready',
    'a 10-day-old file stays under a 30-day rule';
  assert (select count(*) from public.media_assets
           where id in ('a0000000-0000-4000-8000-0000000fe004', 'a0000000-0000-4000-8000-0000000fe005',
                        'a0000000-0000-4000-8000-0000000fe012') and status = 'ready') = 3,
    'files an active job produced or reads (reference input, first frame) stay';
  -- Idempotent.
  select * into r from public.media_retention_sweep(now() - interval '30 days', null, 500);
  assert r.unapproved = 0 and r.approved = 0, 'a second run marks nothing';

  -- The approved rule (90 days) on its own: the approved reference, keyframe and take; pointers clear.
  select * into r from public.media_retention_sweep(null, now() - interval '90 days', 500);
  assert r.unapproved = 0 and r.approved = 3, format('r3, k1 and t1, got %s/%s', r.unapproved, r.approved);
  assert (select count(*) from public.media_assets
           where id in ('a0000000-0000-4000-8000-0000000fe003', 'a0000000-0000-4000-8000-0000000fe011',
                        'a0000000-0000-4000-8000-0000000fe021') and status = 'deleted') = 3, 'deleted';
  assert (select approved_asset_id is null from public.media_characters where id = r2c), 'the approval is cleared';
  assert (select keyframe_asset_id is null and selected_take_asset_id is null from public.media_shots where id = s9),
    'the shot''s keyframe and take are cleared';
  assert (select count(*) from public.media_storage_tombstones
           where path in ('retention/r3.png', 'retention/k1.png', 'retention/t1.mp4')) = 3, 'their files are tombstoned';
  assert (select count(*) from public.media_assets
           where id in ('a0000000-0000-4000-8000-0000000fe004', 'a0000000-0000-4000-8000-0000000fe005',
                        'a0000000-0000-4000-8000-0000000fe012') and status = 'ready') = 3,
    'the active jobs'' files still stay (the approved rule doesn''t take unpointed files)';

  assert (select md5(string_agg(j::text, ',' order by j.id)) from public.media_jobs j) = v_jobs,
    'no retention run changed a job';

  -- Once the jobs are over, their files follow the rules like any other.
  update public.media_jobs set status = 'cancelled' where id in (kf_job, clip_job);
  update public.media_jobs set status = 'completed', output_asset_id = 'a0000000-0000-4000-8000-0000000fe005'
   where id = r2_job;
  select md5(string_agg(j::text, ',' order by j.id)) into v_jobs from public.media_jobs j;
  select * into r from public.media_retention_sweep(now() - interval '30 days', now() - interval '90 days', 500);
  assert r.unapproved = 3 and r.approved = 0, format('r4, r5 and k2, got %s/%s', r.unapproved, r.approved);
  assert (select output_asset_id from public.media_jobs where id = r2_job) = 'a0000000-0000-4000-8000-0000000fe005',
    'the job row isn''t touched (it still names its output)';
  assert (select count(*) from public.media_assets where path like 'retention/%' and status = 'ready') = 1
     and (select status from public.media_assets where id = 'a0000000-0000-4000-8000-0000000fe002') = 'ready',
    'only the young file is left';

  -- Never a job, a ledger entry or a spend reservation.
  assert (select md5(string_agg(j::text, ',' order by j.id)) from public.media_jobs j) = v_jobs, 'jobs unchanged';
  assert (select md5(coalesce(string_agg(t::text, ',' order by t.id), '')) from public.credit_transactions t) = v_ledger,
    'the ledger is unchanged';
  assert (select md5(coalesce(string_agg(s::text, ',' order by s.job_id), '')) from public.media_spend_reservations s)
         = v_spend, 'spend reservations unchanged';
  -- The shortest cutoffs (7 days) take the 10-day-old file too, and never the suite's fresh files.
  select count(*) into v_fresh from public.media_assets where path not like 'retention/%' and status = 'ready';
  assert v_fresh > 0, 'the suite''s other files exist (created now)';
  select * into r from public.media_retention_sweep(now() - interval '7 days', now() - interval '7 days', 500);
  assert r.unapproved = 1 and r.approved = 0, format('r2 at 7 days, got %s/%s', r.unapproved, r.approved);
  assert not exists (select 1 from public.media_assets where path like 'retention/%' and status = 'ready'), 'all old files gone';
  assert (select count(*) from public.media_assets where path not like 'retention/%' and status = 'ready') = v_fresh,
    'nothing younger than the cutoffs is ever marked';
  raise notice 'PASS media_retention_sweep: off without cutoffs, ≥ 7 days, oldest first, per rule, skips active jobs'' files, tombstones, never jobs or the ledger';
end $$;

-- The retention function is server-only and runs as its owner with an empty search_path.
reset role;
do $$
declare
  f constant text := 'public.media_retention_sweep(timestamptz, timestamptz, integer)';
  v text;
begin
  assert (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = f::regprocedure),
    'SECURITY DEFINER with an empty search_path';
  assert has_function_privilege('service_role', f, 'execute'), 'service_role can execute it';
  foreach v in array array['public', 'anon', 'authenticated'] loop
    assert not has_function_privilege(v, f, 'execute'), format('%s cannot execute it', v);
  end loop;
  foreach v in array array['anon', 'authenticated'] loop
    execute format('set local role %I', v);
    begin
      perform * from public.media_retention_sweep(now() - interval '30 days', null, 10);
      raise exception 'FAIL: % ran media retention', v;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise notice 'PASS API roles cannot run media retention';
end $$;
set local role service_role;

-- Deleting an account removes all of its media (whatever the jobs' states),
-- leaves tombstones for its files and keeps the spend history.
reset role;
do $$
declare
  bob constant uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
  t text;
  n bigint;
begin
  assert (select count(*) from public.media_jobs where user_id = bob and status <> 'claimed') >= 1,
    'Bob has a job that couldn''t be deleted on its own';
  insert into public.media_spend_reservations (job_id, user_id, day, month, estimate_micros)
  values (gen_random_uuid(), bob, current_date, date_trunc('month', current_date::timestamp)::date, 5);
  delete from auth.users where id = bob;
  set constraints all immediate;
  set constraints all deferred;
  foreach t in array array['media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets'] loop
    execute format('select count(*) from public.%I where user_id = %L', t, bob) into n;
    assert n = 0, format('Bob''s %s are gone', t);
  end loop;
  assert exists (select 1 from public.media_storage_tombstones where path = 'bob/kf1.png'), 'his file is tombstoned';
  assert exists (select 1 from public.media_spend_reservations where user_id = bob), 'spend history stays (global caps)';
  assert not exists (select 1 from public.media_access where user_id = bob), 'his media access is gone';
  assert exists (select 1 from public.media_access where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
    'Alice keeps hers';
  raise notice 'PASS deleting an account removes its media, tombstones its files and keeps the spend history';
end $$;

rollback;
