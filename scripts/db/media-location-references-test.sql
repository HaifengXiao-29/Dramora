-- Location reference image tests (supabase/migrations/20261102020757_media_location_references.sql,
-- review item R-15 phase 3) and a shot's location (20261102023722_media_shot_locations.sql, phase 4):
--   * the kind 'location_reference': its job and asset name a location and
--     nothing else (the subject checks), the job's location is its owner's
--     (deferred key), the asset's location is of its story, the asset's
--     location is its job's (media_asset_job)
--   * one active job per location (media_jobs_one_active_idx keys on
--     coalesce(character_id, shot_id, location_id)); a location job counts
--     toward its story's in-flight limit (media_jobs_story_in_flight) with
--     the story's characters' jobs
--   * the job's location never changes (media_job_immutable)
--   * the approved reference: only a ready location_reference image of this
--     location (hint media_asset_pointer); approving doesn't move the
--     revision; marking the image deleted clears it and leaves a tombstone
--   * a location with jobs can't be deleted (media_jobs_location_owner_fk);
--     one without can, its images (none) and mappings with it
--   * retention: an old unapproved location image is swept, an approved one
--     only by the approved rule (its approval cleared)
--   * a shot's location: one of the shot's story (media_shots_location_fk);
--     changing it moves the shot's revision; a location a shot uses can't
--     be deleted
--   * access: owners read the new columns of their own rows, nobody else's
-- Runs in a rolled-back transaction. Deferred keys are checked at once here
-- (SET CONSTRAINTS ALL IMMEDIATE), so a refusal shows at the statement.

\set ON_ERROR_STOP on
\set QUIET on

begin;

set constraints all immediate;

-- Runs `stmt`; fails unless it raises `state` (and, when given, `want_hint`
-- and the violated `want_constraint`).
create function pg_temp.expect_error(
  label text, stmt text, state text, want_hint text default null, want_constraint text default null
)
returns void
language plpgsql
as $$
declare
  v_state text;
  v_hint text;
  v_constraint text;
  v_message text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_message = message_text,
                            v_constraint = constraint_name;
    if v_state <> state
       or (want_hint is not null and v_hint is distinct from want_hint)
       or (want_constraint is not null and v_constraint is distinct from want_constraint) then
      raise exception 'FAIL %: expected % % %, got % % % (%)', label, state, coalesce(want_hint, ''),
        coalesce(want_constraint, ''), v_state, coalesce(v_hint, ''), coalesce(v_constraint, ''), v_message;
    end if;
    return;
  end;
  raise exception 'FAIL %: no error (expected % %)', label, state, coalesce(want_hint, want_constraint, '');
end;
$$;

-- A claimed location_reference job of p_user for p_location.
create function pg_temp.location_job(p_user uuid, p_location uuid)
returns uuid
language sql
as $$
  insert into public.media_jobs
    (user_id, request_id, kind, location_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
  values (p_user, gen_random_uuid(), 'location_reference', p_location, 10, 50000, 'fake', 'fake-image', 'v1', '{"prompt": "p"}')
  returning id
$$;

-- A ready image produced by the (active) job p_job, created at p_created.
create function pg_temp.location_asset(p_job uuid, p_created timestamptz default now())
returns uuid
language sql
as $$
  insert into public.media_assets
    (user_id, story_id, kind, location_id, job_id, bucket, path, mime, byte_size, width, height, sha256, provider, model,
     created_at)
  select j.user_id, l.story_id, 'location_reference', j.location_id, j.id, 'media', 'test/' || gen_random_uuid() || '.png',
         'image/png', 1000, 768, 1376, repeat('ab', 32), 'fake', 'fake-image', p_created
    from public.media_jobs j
    join public.media_locations l on l.id = j.location_id
   where j.id = p_job
  returning id
$$;

-- p_job (claimed) → completed with a new image of its location; returns the image.
create function pg_temp.complete(p_job uuid, p_created timestamptz default now())
returns uuid
language plpgsql
as $$
declare
  v_asset uuid;
begin
  update public.media_jobs set status = 'queued' where id = p_job;
  update public.media_jobs set status = 'running', lease_owner = 'fixture', lease_expires_at = now() + interval '2 minutes'
   where id = p_job;
  v_asset := pg_temp.location_asset(p_job, p_created);
  update public.media_jobs set status = 'completed', output_asset_id = v_asset where id = p_job;
  return v_asset;
end;
$$;

grant execute on function pg_temp.expect_error(text, text, text, text, text) to authenticated, anon, service_role;


-- ------------------------------------------------------------------ fixtures
insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'Alice 1', repeat('p', 30), 5, 60),
  ('a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'Alice 2', repeat('p', 30), 5, 60),
  ('a0000000-0000-4000-8000-0000000005a3', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'Alice 3', repeat('p', 30), 5, 60),
  ('b0000000-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'Bob', repeat('p', 30), 5, 60);

-- Alice: hall and office on story 1, lighthouse on story 2, a spare on story 3; Bob: his own.
insert into public.media_locations (id, user_id, story_id, name, description) values
  ('a0000000-0000-4000-8000-00000000a0a1', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'Hall', 'A hall.'),
  ('a0000000-0000-4000-8000-00000000a0a2', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'Office', 'An office.'),
  ('a0000000-0000-4000-8000-00000000a0a3', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', 'Lighthouse', 'A lamp room.'),
  ('a0000000-0000-4000-8000-00000000a0a4', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a3', 'Spare', 'Spare.'),
  ('b0000000-0000-4000-8000-00000000b0b1', 'b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000005b1', 'Bob''s', 'His.');

insert into public.media_characters (id, user_id, story_id, display_name) values
  ('a0000000-0000-4000-8000-00000000c0c1', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', 'Mara');


-- ------------------------------------------------------------------ the kind and its subject
do $$
begin
  perform pg_temp.expect_error('a location job names a location only',
    $q$insert into public.media_jobs (user_id, request_id, kind, location_id, character_id, credits_charged, estimate_usd_micros,
         provider, model, price_version, input)
       values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'location_reference',
               'a0000000-0000-4000-8000-00000000a0a1', 'a0000000-0000-4000-8000-00000000c0c1', 10, 1, 'f', 'm', 'v', '{}')$q$,
    '23514', null, 'media_jobs_subject_matches_kind');
  perform pg_temp.expect_error('a character job names no location',
    $q$insert into public.media_jobs (user_id, request_id, kind, location_id, character_id, credits_charged, estimate_usd_micros,
         provider, model, price_version, input)
       values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'character_reference',
               'a0000000-0000-4000-8000-00000000a0a1', 'a0000000-0000-4000-8000-00000000c0c1', 10, 1, 'f', 'm', 'v', '{}')$q$,
    '23514', null, 'media_jobs_subject_matches_kind');
  perform pg_temp.expect_error('a location job needs its location',
    $q$insert into public.media_jobs (user_id, request_id, kind, credits_charged, estimate_usd_micros, provider, model, price_version, input)
       values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'location_reference', 10, 1, 'f', 'm', 'v', '{}')$q$,
    '23514', null, 'media_jobs_subject_matches_kind');
  perform pg_temp.expect_error('a job of another user''s location',
    $q$select pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-00000000b0b1')$q$,
    '23503', null, 'media_jobs_location_owner_fk');
  raise notice 'PASS a location job names its owner''s location and nothing else';
end $$;


-- ------------------------------------------------------------------ one active job per location; the story's limit
do $$
declare
  v_hall uuid;
  v_office uuid;
begin
  v_hall := pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a1');
  perform pg_temp.expect_error('a second active job of the hall',
    $q$select pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a1')$q$,
    '23505', null, 'media_jobs_one_active_idx');
  v_office := pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a2');
  -- Two jobs of story 1 in progress: a character of the same story is refused, a location of another story isn't.
  perform pg_temp.expect_error('a third job in progress in story 1 (a character)',
    $q$insert into public.media_jobs (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros,
         provider, model, price_version, input)
       values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'character_reference',
               'a0000000-0000-4000-8000-00000000c0c1', 10, 1, 'f', 'm', 'v', '{}')$q$,
    'P0001', 'media_story_in_flight');
  perform pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a3');

  perform pg_temp.expect_error('a job''s location never changes',
    format($q$update public.media_jobs set location_id = 'a0000000-0000-4000-8000-00000000a0a4' where id = %L$q$, v_office),
    'P0001', 'media_job_immutable');

  -- Settled, they free the story and the hall again.
  update public.media_jobs set status = 'failed', error_code = 'PROVIDER_FAILED', credits_refunded = true where id in (v_hall, v_office);
  perform pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a1');
  raise notice 'PASS one active job per location; location jobs count toward their story''s in-flight limit; the location never changes';
end $$;

-- Clear the story's jobs in progress for what follows.
update public.media_jobs set status = 'failed', error_code = 'PROVIDER_FAILED', credits_refunded = true
 where status = 'claimed' and kind = 'location_reference';


-- ------------------------------------------------------------------ assets and the approved reference
do $$
declare
  v_job uuid;
  v_image uuid;
  v_other uuid;
  v_revision integer;
begin
  v_job := pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a1');
  perform pg_temp.expect_error('an asset of another location than its job''s',
    format($q$insert into public.media_assets (user_id, story_id, kind, location_id, job_id, bucket, path, mime, byte_size,
         width, height, sha256) values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
         'location_reference', 'a0000000-0000-4000-8000-00000000a0a2', %L, 'media', 'test/x1.png', 'image/png', 1, 768, 1376,
         repeat('ab', 32))$q$, v_job),
    'P0001', 'media_asset_job');
  -- Without a job (the guard checks a job's subject before the constraint does).
  perform pg_temp.expect_error('a location asset names a location only',
    $q$insert into public.media_assets (user_id, story_id, kind, location_id, character_id, bucket, path, mime,
         byte_size, width, height, sha256) values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
         'location_reference', 'a0000000-0000-4000-8000-00000000a0a1', 'a0000000-0000-4000-8000-00000000c0c1', 'media',
         'test/x2.png', 'image/png', 1, 768, 1376, repeat('ab', 32))$q$,
    '23514', null, 'media_assets_subject_matches_kind');
  perform pg_temp.expect_error('a location asset of another story',
    $q$insert into public.media_assets (user_id, story_id, kind, location_id, bucket, path, mime, byte_size, width, height, sha256)
       values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', 'location_reference',
               'a0000000-0000-4000-8000-00000000a0a1', 'media', 'test/x3.png', 'image/png', 1, 768, 1376, repeat('ab', 32))$q$,
    '23503', null, 'media_assets_location_fk');

  v_image := pg_temp.complete(v_job);
  v_other := pg_temp.complete(pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a2'));

  perform pg_temp.expect_error('approving another location''s image',
    format($q$update public.media_locations set approved_asset_id = %L where id = 'a0000000-0000-4000-8000-00000000a0a1'$q$, v_other),
    'P0001', 'media_asset_pointer');
  select revision into v_revision from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a1';
  update public.media_locations set approved_asset_id = v_image where id = 'a0000000-0000-4000-8000-00000000a0a1';
  if (select revision from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a1') <> v_revision then
    raise exception 'FAIL approving moved the location''s revision';
  end if;

  -- Marking it deleted clears the approval and tombstones the file.
  update public.media_assets set status = 'deleted' where id = v_image;
  if (select approved_asset_id from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a1') is not null then
    raise exception 'FAIL a deleted image is still the approved reference';
  end if;
  if not exists (select 1 from public.media_storage_tombstones t join public.media_assets a on a.path = t.path where a.id = v_image) then
    raise exception 'FAIL no tombstone for the deleted image';
  end if;
  perform pg_temp.expect_error('approving a deleted image',
    format($q$update public.media_locations set approved_asset_id = %L where id = 'a0000000-0000-4000-8000-00000000a0a1'$q$, v_image),
    'P0001', 'media_asset_pointer');
  raise notice 'PASS a location''s image is its job''s and story''s; only its own ready image is approved (revision unchanged); deleting it clears the approval';
end $$;


-- ------------------------------------------------------------------ deleting a location
do $$
begin
  -- The hall has jobs: it stays (the service answers LOCATION_IN_USE first).
  perform pg_temp.expect_error('deleting a location that has jobs',
    $q$delete from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a1'$q$,
    '23503', null, 'media_jobs_location_owner_fk');
  -- A location without jobs goes.
  delete from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a4';
  if exists (select 1 from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a4') then
    raise exception 'FAIL the spare location wasn''t deleted';
  end if;
  raise notice 'PASS a location with jobs can''t be deleted; one without can';
end $$;


-- ------------------------------------------------------------------ retention
do $$
declare
  v_old uuid;
  v_approved uuid;
  v_counts record;
begin
  v_old := pg_temp.complete(pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a3'),
                            now() - interval '40 days');
  v_approved := pg_temp.complete(pg_temp.location_job('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000a0a3'),
                                 now() - interval '40 days');
  update public.media_locations set approved_asset_id = v_approved where id = 'a0000000-0000-4000-8000-00000000a0a3';

  -- The unapproved rule takes the unapproved image only.
  select * into v_counts from public.media_retention_sweep(now() - interval '30 days', null, 500);
  if (select status from public.media_assets where id = v_old) <> 'deleted'
     or (select status from public.media_assets where id = v_approved) <> 'ready' then
    raise exception 'FAIL the unapproved rule: old % approved %', (select status from public.media_assets where id = v_old),
      (select status from public.media_assets where id = v_approved);
  end if;
  -- The approved rule takes the approved one and clears its approval.
  select * into v_counts from public.media_retention_sweep(null, now() - interval '30 days', 500);
  if (select status from public.media_assets where id = v_approved) <> 'deleted'
     or (select approved_asset_id from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a3') is not null then
    raise exception 'FAIL the approved rule left the approved location image';
  end if;
  raise notice 'PASS retention sweeps an old unapproved location image, and an approved one only by the approved rule';
end $$;


-- ------------------------------------------------------------------ a shot's location (phase 4)
do $$
declare
  v_episode uuid;
  v_version uuid;
  v_shot uuid;
  v_revision integer;
begin
  insert into public.episodes (user_id, story_id, episode_number)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', 1)
  returning id into v_episode;
  insert into public.episode_versions
    (episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
  values (v_episode, 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 0, 'fake', 'm', 'v1', 'v1')
  returning id into v_version;
  update public.episode_versions
     set status = 'completed', content = '{"title": "J", "scenes": [{"number": 1, "timeOfDay": "night"}]}', script_text = 'J'
   where id = v_version;

  perform pg_temp.expect_error('a shot in a location of another story',
    format($q$insert into public.media_shots (user_id, story_id, episode_id, episode_version_id, scene_number, prompt,
         duration_seconds, audio_mode, location_id) values ('a1a1a1a1-0000-4000-8000-000000000001',
         'a0000000-0000-4000-8000-0000000005a2', %L, %L, 1, 'Shot', 5, 'native', 'a0000000-0000-4000-8000-00000000a0a1')$q$,
         v_episode, v_version),
    '23503', null, 'media_shots_location_fk');
  insert into public.media_shots (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds,
    audio_mode, location_id)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', v_episode, v_version, 1, 'Shot', 5,
          'native', 'a0000000-0000-4000-8000-00000000a0a3')
  returning id, revision into v_shot, v_revision;

  -- Changing the location moves the revision; an unrelated pointer doesn't.
  update public.media_shots set location_id = null where id = v_shot;
  if (select revision from public.media_shots where id = v_shot) <> v_revision + 1 then
    raise exception 'FAIL changing the location didn''t move the revision';
  end if;
  update public.media_shots set location_id = 'a0000000-0000-4000-8000-00000000a0a3' where id = v_shot;
  if (select revision from public.media_shots where id = v_shot) <> v_revision + 2 then
    raise exception 'FAIL setting the location didn''t move the revision';
  end if;

  -- A location a shot takes place in stays (a fresh one, without jobs, to test the shot's key alone).
  insert into public.media_locations (id, user_id, story_id, name, description) values
    ('a0000000-0000-4000-8000-00000000a0a5', 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', 'Pier', 'A pier.');
  update public.media_shots set location_id = 'a0000000-0000-4000-8000-00000000a0a5' where id = v_shot;
  perform pg_temp.expect_error('deleting a location a shot uses',
    $q$delete from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a5'$q$,
    '23503', null, 'media_shots_location_fk');
  -- Once the shot leaves it, it can go.
  update public.media_shots set location_id = null where id = v_shot;
  delete from public.media_locations where id = 'a0000000-0000-4000-8000-00000000a0a5';
  raise notice 'PASS a shot takes place in a location of its story; changing it moves the revision; a used location stays';
end $$;


-- ------------------------------------------------------------------ access
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  if (select count(*) from public.media_jobs where location_id is not null) = 0 then
    raise exception 'FAIL Alice can''t read her location jobs';
  end if;
  if (select count(*) from public.media_locations where approved_asset_id is null) = 0 then
    raise exception 'FAIL Alice can''t read her locations'' approvals';
  end if;
  perform 1 from public.media_assets where location_id is not null;
  if exists (select 1 from public.media_locations where user_id <> 'a1a1a1a1-0000-4000-8000-000000000001') then
    raise exception 'FAIL Alice reads another user''s locations';
  end if;
  perform pg_temp.expect_error('a user approves a location reference',
    $q$update public.media_locations set approved_asset_id = null where id = 'a0000000-0000-4000-8000-00000000a0a1'$q$,
    '42501');
  raise notice 'PASS owners read the new columns of their own rows, nobody else''s, and write none';
end $$;

-- Bob, signed in: none of Alice's location jobs, images, approvals or shot locations, and no writes to them.
select set_config('request.jwt.claims', '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  if exists (select 1 from public.media_jobs where location_id is not null)
     or exists (select 1 from public.media_assets where location_id is not null)
     or exists (select 1 from public.media_locations where user_id = 'a1a1a1a1-0000-4000-8000-000000000001')
     or exists (select 1 from public.media_shots where location_id is not null) then
    raise exception 'FAIL Bob reads Alice''s location jobs, images, locations or shot locations';
  end if;
  if (select count(*) from public.media_locations) <> 1 then
    raise exception 'FAIL Bob should read exactly his own location';
  end if;
  perform pg_temp.expect_error('Bob points Alice''s shot at a location',
    $q$update public.media_shots set location_id = null where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$q$, '42501');
  perform pg_temp.expect_error('Bob claims a job of Alice''s location',
    $q$insert into public.media_jobs (user_id, request_id, kind, location_id, credits_charged, estimate_usd_micros, provider,
         model, price_version, input) values ('b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'location_reference',
         'a0000000-0000-4000-8000-00000000a0a1', 10, 1, 'f', 'm', 'v', '{}')$q$, '42501');
  raise notice 'PASS another user reads none of the location jobs, images, approvals or shot locations, and writes none';
end $$;

reset role;

rollback;
