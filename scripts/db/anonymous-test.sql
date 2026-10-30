-- Anonymous-session guard tests (supabase/migrations/20261009150000_anonymous_guard.sql).
--
-- Supabase anonymous sign-ins mint JWTs with role `authenticated` and
-- `is_anonymous: true`. Such a session must not read or write anything
-- through the Data API, not even rows owned by its own user id, while the
-- same user with a normal session (is_anonymous false, or no claim at all)
-- keeps full access to their rows, and service_role is unaffected.
-- Runs in a rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- ------------------------------------------------------------------ fixtures
-- Ann's user id is used both by an anonymous session and, later, a normal
-- one (e.g. after she links an email). Every user table gets a row of hers.
insert into auth.users (id, email) values
  ('a7a7a7a7-0000-4000-8000-000000000001', null),
  ('d4d4d4d4-0000-4000-8000-000000000002', 'dan@example.test');

insert into public.projects (id, user_id, name) values
  ('a7000000-0000-4000-8000-0000000000a1', 'a7a7a7a7-0000-4000-8000-000000000001', 'Ann Project');
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('a7000000-0000-4000-8000-0000000005a1', 'a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(),
   'Ann Story', repeat('p', 30), 5, 60);
insert into public.episodes (id, user_id, story_id, episode_number) values
  ('a7000000-0000-4000-8000-0000000e0a01', 'a7a7a7a7-0000-4000-8000-000000000001',
   'a7000000-0000-4000-8000-0000000005a1', 1);
insert into public.stripe_customers (user_id, stripe_customer_id)
values ('a7a7a7a7-0000-4000-8000-000000000001', 'cus_AnnAnon');

-- Server-written rows (service_role).
set local role service_role;
select public.initialize_user_credits('a7a7a7a7-0000-4000-8000-000000000001', 100) \g /dev/null
select public.upsert_subscription(
  p_user_id => 'a7a7a7a7-0000-4000-8000-000000000001', p_stripe_customer_id => 'cus_AnnAnon',
  p_stripe_subscription_id => 'sub_AnnAnon', p_status => 'active', p_cancel_at_period_end => false,
  p_stripe_synced_at => now(), p_plan_key => 'pro') \g /dev/null
insert into public.drama_analyses
  (id, user_id, request_id, title, source_text, credits_charged, prompt_version, schema_version)
values ('a7000000-0000-4000-8000-00000000aa01', 'a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(),
        'Ann Analysis', 'S', 0, 'v1', 'v1');
insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
values ('a7000000-0000-4000-8000-0000000051a1', 'a7000000-0000-4000-8000-0000000005a1',
        'a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1');
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
 where id = 'a7000000-0000-4000-8000-0000000051a1';
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
values ('a7000000-0000-4000-8000-0000000e5a01', 'a7000000-0000-4000-8000-0000000e0a01',
        'a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 0, 'fake', 'm', 'v1', 'v1');
update public.episode_versions
   set status = 'completed', content = '{"title": "e1", "scenes": [{"number": 1, "location": "Lighthouse", "timeOfDay": "night"}]}',
       script_text = 'EPISODE 1'
 where id = 'a7000000-0000-4000-8000-0000000e5a01';
-- Media (20261010134700_media.sql): a character, a shot of scene 1 of that
-- version with the character, a keyframe job and the asset it produced.
insert into public.media_characters (id, user_id, story_id, display_name)
values ('a7000000-0000-4000-8000-0000000c0a01', 'a7a7a7a7-0000-4000-8000-000000000001',
        'a7000000-0000-4000-8000-0000000005a1', 'Mei');
insert into public.media_shots
  (id, user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
values ('a7000000-0000-4000-8000-0000000d0a01', 'a7a7a7a7-0000-4000-8000-000000000001',
        'a7000000-0000-4000-8000-0000000005a1', 'a7000000-0000-4000-8000-0000000e0a01',
        'a7000000-0000-4000-8000-0000000e5a01', 1, 'Mei at the window', 5, 'off');
insert into public.media_shot_characters (shot_id, character_id, user_id)
values ('a7000000-0000-4000-8000-0000000d0a01', 'a7000000-0000-4000-8000-0000000c0a01',
        'a7a7a7a7-0000-4000-8000-000000000001');
insert into public.media_jobs
  (id, user_id, request_id, kind, shot_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
values ('a7000000-0000-4000-8000-0000000b0a01', 'a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(),
        'keyframe', 'a7000000-0000-4000-8000-0000000d0a01', 10, 50000, 'fake', 'fake-image', 'v1', '{}');
insert into public.media_assets
  (id, user_id, story_id, kind, shot_id, job_id, bucket, path, mime, byte_size, width, height, sha256)
values ('a7000000-0000-4000-8000-0000000fa001', 'a7a7a7a7-0000-4000-8000-000000000001',
        'a7000000-0000-4000-8000-0000000005a1', 'keyframe', 'a7000000-0000-4000-8000-0000000d0a01',
        'a7000000-0000-4000-8000-0000000b0a01', 'media', 'ann/keyframe.png', 'image/png', 10, 768, 1376,
        repeat('a', 64));
-- A visual bible run (20261013183208_visual_bible_runs.sql) on that story's
-- completed version: a drafted look.
insert into public.visual_bible_runs
  (id, user_id, story_id, request_id, kind, story_version_id, credits_charged, provider, model, prompt_version,
   schema_version)
values ('a7000000-0000-4000-8000-0000000b1b01', 'a7a7a7a7-0000-4000-8000-000000000001',
        'a7000000-0000-4000-8000-0000000005a1', gen_random_uuid(), 'cast_looks', 'a7000000-0000-4000-8000-0000000051a1',
        10, 'fake', 'm', 'v1', 'v1');
update public.visual_bible_runs set status = 'completed', result = '{"characters": [], "skipped": []}'
 where id = 'a7000000-0000-4000-8000-0000000b1b01';
-- A location (20261018220708_media_locations.sql) and scene 1 of the
-- completed script version mapped to it by hand.
insert into public.media_locations (id, user_id, story_id, name, description)
values ('a7000000-0000-4000-8000-0000000c1c01', 'a7a7a7a7-0000-4000-8000-000000000001',
        'a7000000-0000-4000-8000-0000000005a1', 'Lighthouse', 'A white tower on a rock.');
insert into public.media_location_scenes
  (user_id, story_id, episode_id, episode_version_id, scene_number, source_location, source_time_of_day, location_id,
   assigned_by)
values ('a7a7a7a7-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-0000000005a1',
        'a7000000-0000-4000-8000-0000000e0a01', 'a7000000-0000-4000-8000-0000000e5a01', 1, 'Lighthouse', 'night',
        'a7000000-0000-4000-8000-0000000c1c01', 'user');
reset role;

-- Ann's row count per user table, as the superuser sees them.
create function pg_temp.ann_counts()
returns jsonb
language plpgsql
as $$
declare
  t text;
  n bigint;
  result jsonb := '{}';
begin
  foreach t in array array[
    'profiles', 'projects', 'credit_balances', 'credit_transactions', 'subscriptions',
    'drama_analyses', 'stories', 'story_versions', 'episodes', 'episode_versions',
    'media_characters', 'media_shots', 'media_shot_characters', 'media_jobs', 'media_assets',
    'visual_bible_runs', 'media_locations', 'media_location_scenes'
  ] loop
    execute format('select count(*) from public.%I where %I = $1', t,
                   case when t = 'profiles' then 'id' else 'user_id' end)
      into n using 'a7a7a7a7-0000-4000-8000-000000000001'::uuid;
    result := result || jsonb_build_object(t, n);
  end loop;
  return result;
end;
$$;
grant execute on function pg_temp.ann_counts() to authenticated, service_role;

do $$
declare
  counts jsonb := pg_temp.ann_counts();
  t text;
begin
  for t in select jsonb_object_keys(counts) loop
    assert (counts ->> t)::int >= 1, format('fixture: Ann has a row in %s', t);
  end loop;
  assert (select current_version_id from public.episodes where id = 'a7000000-0000-4000-8000-0000000e0a01')
         = 'a7000000-0000-4000-8000-0000000e5a01', 'fixture: the completed episode version is current';
  perform set_config('test.counts', counts::text, true);
  raise notice 'PASS fixtures: Ann has a row in each of the 18 user tables';
end $$;

-- The guard is a RESTRICTIVE policy for all commands on each of those tables.
do $$
begin
  assert (select count(*) from pg_policies
           where schemaname = 'public' and policyname = 'Anonymous sessions have no access'
             and permissive = 'RESTRICTIVE' and cmd = 'ALL' and roles = '{authenticated}') = 18,
    'one restrictive FOR ALL guard per user table';
  raise notice 'PASS the anonymous guard is a restrictive FOR ALL policy on all 18 user tables';
end $$;


-- ------------------------------------------------- anonymous session: reads --
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a7a7a7a7-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": true}', true) \g /dev/null

do $$
declare
  counts jsonb := pg_temp.ann_counts();
  t text;
begin
  for t in select jsonb_object_keys(counts) loop
    assert (counts ->> t)::int = 0, format('an anonymous session read its own %s', t);
  end loop;
  raise notice 'PASS an anonymous session reads none of its own rows in any user table';
end $$;


-- ------------------------------------------------ anonymous session: writes --
do $$
declare
  n integer;
begin
  -- INSERT fails the guard's WITH CHECK even for the session's own user id.
  begin
    insert into public.projects (user_id, name) values ('a7a7a7a7-0000-4000-8000-000000000001', 'Anon Project');
    raise exception 'FAIL: an anonymous session created a project';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
    values ('a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(), 'Anon Story', repeat('p', 30), 5, 60);
    raise exception 'FAIL: an anonymous session created a story';
  exception when insufficient_privilege then null;
  end;

  -- UPDATE and DELETE see no rows (the guard's USING hides them).
  update public.profiles set display_name = 'Anon' where id = 'a7a7a7a7-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  assert n = 0, 'an anonymous session updated its profile';

  update public.profiles set locale = 'zh-CN' where id = 'a7a7a7a7-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  assert n = 0, 'an anonymous session set its profile language';

  update public.projects set name = 'Anon rename' where id = 'a7000000-0000-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, 'an anonymous session renamed its project';

  delete from public.projects where id = 'a7000000-0000-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 0, 'an anonymous session deleted its project';

  update public.stories set title = 'Anon rename', current_version_id = null
   where id = 'a7000000-0000-4000-8000-0000000005a1';
  get diagnostics n = row_count;
  assert n = 0, 'an anonymous session edited its story';

  update public.episodes set current_version_id = 'a7000000-0000-4000-8000-0000000e5a01'
   where id = 'a7000000-0000-4000-8000-0000000e0a01';
  get diagnostics n = row_count;
  assert n = 0, 'an anonymous session chose an episode version';

  raise notice 'PASS an anonymous session cannot insert, update or delete its own rows';
end $$;

-- A truthy string claim counts as anonymous; an unreadable one fails closed.
select set_config('request.jwt.claims',
  '{"sub": "a7a7a7a7-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": "true"}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.projects) = 0, 'is_anonymous "true" (string) still counts as anonymous';
  begin
    insert into public.projects (user_id, name) values ('a7a7a7a7-0000-4000-8000-000000000001', 'Anon Project');
    raise exception 'FAIL: an anonymous session (string claim) created a project';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS a string "true" claim is treated as anonymous';
end $$;

select set_config('request.jwt.claims',
  '{"sub": "a7a7a7a7-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": "maybe"}', true) \g /dev/null
do $$
declare
  n bigint;
begin
  -- Either the cast error aborts the statement or no row passes: never access.
  begin
    select count(*) into n from public.projects;
    assert n = 0, 'an unreadable is_anonymous claim read rows';
  exception when invalid_text_representation then null;
  end;
  begin
    insert into public.projects (user_id, name) values ('a7a7a7a7-0000-4000-8000-000000000001', 'Anon Project');
    raise exception 'FAIL: an unreadable is_anonymous claim was accepted';
  exception when invalid_text_representation or insufficient_privilege then null;
  end;
  raise notice 'PASS an unreadable is_anonymous claim fails closed';
end $$;

reset role;
do $$
begin
  assert pg_temp.ann_counts() = current_setting('test.counts')::jsonb, 'anonymous writes changed nothing';
  assert (select display_name from public.profiles where id = 'a7a7a7a7-0000-4000-8000-000000000001') is distinct from 'Anon';
  assert (select locale from public.profiles where id = 'a7a7a7a7-0000-4000-8000-000000000001') is null;
  assert (select name from public.projects where id = 'a7000000-0000-4000-8000-0000000000a1') = 'Ann Project';
  assert (select title from public.stories where id = 'a7000000-0000-4000-8000-0000000005a1') = 'Ann Story';
  assert (select current_version_id from public.stories where id = 'a7000000-0000-4000-8000-0000000005a1')
         = 'a7000000-0000-4000-8000-0000000051a1';
  raise notice 'PASS the rows are unchanged after the anonymous attempts';
end $$;


-- -------------------------------------- service_role: unaffected by the claim --
set local role service_role;
select set_config('request.jwt.claims',
  '{"sub": "a7a7a7a7-0000-4000-8000-000000000001", "role": "service_role", "is_anonymous": true}', true) \g /dev/null
do $$
begin
  assert pg_temp.ann_counts() = current_setting('test.counts')::jsonb, 'service_role reads every row whatever the claims';
  raise notice 'PASS service_role is not affected by the anonymous guard';
end $$;
reset role;


-- -------------------------- the same user with a normal session: unaffected --
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a7a7a7a7-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": false}', true) \g /dev/null

do $$
declare
  counts jsonb := pg_temp.ann_counts();
  t text;
  n integer;
begin
  assert counts = current_setting('test.counts')::jsonb,
    format('a normal session reads all its rows: %s', counts);

  insert into public.projects (user_id, name) values ('a7a7a7a7-0000-4000-8000-000000000001', 'Second Project');
  insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
  values ('a7a7a7a7-0000-4000-8000-000000000001', gen_random_uuid(), 'Second Story', repeat('p', 30), 5, 60);

  update public.profiles set display_name = 'Ann' where id = 'a7a7a7a7-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  assert n = 1, 'a normal session updates its profile';

  update public.projects set name = 'Ann Renamed' where id = 'a7000000-0000-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 1, 'a normal session renames its project';

  update public.stories set title = 'Ann Story Renamed' where id = 'a7000000-0000-4000-8000-0000000005a1';
  get diagnostics n = row_count;
  assert n = 1, 'a normal session edits its story';

  update public.episodes set current_version_id = 'a7000000-0000-4000-8000-0000000e5a01'
   where id = 'a7000000-0000-4000-8000-0000000e0a01';
  get diagnostics n = row_count;
  assert n = 1, 'a normal session chooses its episode version';

  delete from public.projects where name = 'Second Project';
  get diagnostics n = row_count;
  assert n = 1, 'a normal session deletes its project';

  raise notice 'PASS the same user with is_anonymous false reads and writes their rows';
end $$;

-- Tokens without the claim (the shape the other suites use) are not anonymous.
select set_config('request.jwt.claims',
  '{"sub": "a7a7a7a7-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null
do $$
declare
  n integer;
begin
  assert (select count(*) from public.stories) = 2, 'a session without the claim reads its stories';
  update public.projects set name = 'Ann Project' where id = 'a7000000-0000-4000-8000-0000000000a1';
  get diagnostics n = row_count;
  assert n = 1, 'a session without the claim writes its project';
  raise notice 'PASS a session without an is_anonymous claim is unaffected';
end $$;

-- A normal session still sees only its own rows (the guard adds no access).
select set_config('request.jwt.claims',
  '{"sub": "d4d4d4d4-0000-4000-8000-000000000002", "role": "authenticated", "is_anonymous": false}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.projects) = 0, 'Dan sees none of Ann''s projects';
  assert (select count(*) from public.stories) = 0, 'Dan sees none of Ann''s stories';
  assert (select count(*) from public.profiles) = 1, 'Dan sees only his profile';
  raise notice 'PASS other users still see none of the rows';
end $$;
reset role;

rollback;
