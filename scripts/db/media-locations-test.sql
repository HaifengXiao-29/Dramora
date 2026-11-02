-- Location schema tests (supabase/migrations/20261018220708_media_locations.sql,
-- review item R-15 phase 2: locations and scene mappings):
--   * locations: the guard computes name_key (lower(btrim(name))) and owns
--     the revision (starts at 1, goes up exactly when the name, description
--     or notes change; a writer's value is ignored); id, owner, story,
--     origin and created_at never change and the run only goes; an extracted
--     location names a locations run of its own story, a user's names none;
--     names are unique per story by key (case, surrounding spaces); content
--     bounds
--   * the per-story cap: 40 locations, counted under the story's advisory
--     lock (hint media_location_limit); scripts/db/media-concurrency.sh races it
--   * scene mappings: pinned to a completed, generated (never an edit)
--     version of the user's own episode of this story, for a scene it has,
--     with a snapshot equal to that scene's location and time of day; a null
--     location only for the user's own rows; an 'ai' row names its run; on
--     update only the location, who assigned it (only to 'user') and the run
--     (only to null) change; the location is one of the row's story; content
--     bounds
--   * access: owners read their own rows (every column), nobody else's; no
--     user writes or RPC calls; anon has nothing; an anonymous session reads
--     nothing; the byte-identical anonymous guard; service_role reads and writes
--   * media_apply_location_extraction: refusals (no such run of this user,
--     another kind, a settled run, malformed input, a version the run didn't
--     pin, a location of another story), atomic on every error, inserts the
--     new locations and the 'ai' mappings, never changes a saved location's
--     text (a name the story has is reused), a row written meanwhile wins
--     (kept), a location removed meanwhile leaves its scenes unmapped
--     (dropped), completes the run with its result and telemetry, idempotent
--     by run id, respects the cap, takes at most 240 mapped and unplaced
--     scenes together (the stored counts fit the service's result schema);
--     its lock order and the merge's are raced in scripts/db/media-concurrency.sh
--     (tests 9 and 10)
--   * media_merge_locations: repoints the source's rows in every version,
--     keeping who assigned them, deletes the source, leaves the target
--     alone; refuses a stale revision, another story's or user's location, a
--     missing one, the same one twice
--   * cascades: removing a location removes its rows in every version;
--     deleting a run keeps its locations and rows (pointers cleared);
--     deleting a script version, an episode, a story or the account removes
--     its rows
--   * the ops objects (ops_unsettled_users, ops_unsettled_runs,
--     ops_ai_failures_daily) list a locations run like the other kinds
-- Runs in a rolled-back transaction.

\set ON_ERROR_STOP on
\set QUIET on

begin;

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

-- The test's named ids (transaction-local settings test.<name>).
create function pg_temp.v(p_name text)
returns uuid
language sql
stable
as $$ select current_setting('test.' || p_name)::uuid $$;

create function pg_temp.setv(p_name text, p_id uuid)
returns uuid
language sql
as $$ select set_config('test.' || p_name, p_id::text, true)::uuid $$;

-- A script version (as scripts/db/media-test.sql): created processing, then
-- completed with p_content, failed, or left processing.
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

-- One scene of a script's content, and a script with the given scenes.
create function pg_temp.scene(p_number integer, p_location text, p_time text)
returns jsonb
language sql
as $$
  select jsonb_build_object('number', p_number, 'location', p_location, 'timeOfDay', p_time,
                            'summary', 'Something happens.', 'characters', jsonb_build_array('Mei'))
$$;

create function pg_temp.script(variadic p_scenes jsonb[])
returns jsonb
language sql
as $$ select jsonb_build_object('title', 'Episode', 'scenes', to_jsonb(p_scenes)) $$;

-- A processing visual-bible run (a locations run unless p_kind says
-- otherwise) of p_user on p_story, reading the script versions p_pins.
create function pg_temp.new_run(
  p_story uuid, p_version uuid, p_pins jsonb default '[]', p_kind text default 'locations',
  p_user uuid default 'a1a1a1a1-0000-4000-8000-000000000001'
)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into public.visual_bible_runs
    (user_id, story_id, request_id, kind, target_name_key, story_version_id, episode_versions, credits_charged,
     provider, model, prompt_version, schema_version)
  values (p_user, p_story, gen_random_uuid(), p_kind, case when p_kind = 'character_look' then 'mei' end, p_version,
          p_pins, 10, 'fake', 'fake-model', 'locations-v1', 'locations-v1')
  returning id into v_id;
  return v_id;
end;
$$;

-- Settles a run as a refunded failure (frees its story for the next run).
create function pg_temp.fail_run(p_run uuid)
returns void
language sql
as $$
  update public.visual_bible_runs set status = 'failed', error_code = 'TEST', credits_refunded = true where id = p_run
$$;

-- One entry of a run's script-version pin.
create function pg_temp.pin(p_number integer, p_episode uuid, p_version uuid)
returns jsonb
language sql
as $$ select jsonb_build_object('episodeNumber', p_number, 'episodeId', p_episode, 'episodeVersionId', p_version) $$;

-- Maps scene p_number of p_version (its snapshot read from the content) to p_location.
create function pg_temp.map(p_version uuid, p_number integer, p_location uuid, p_by text default 'user',
                            p_run uuid default null)
returns void
language plpgsql
as $$
declare
  v record;
begin
  select ev.user_id, ev.episode_id, e.story_id, s ->> 'location' as loc, s ->> 'timeOfDay' as tod
    into v
    from public.episode_versions ev
    join public.episodes e on e.id = ev.episode_id
   cross join lateral jsonb_array_elements(ev.content -> 'scenes') s
   where ev.id = p_version and s ->> 'number' = p_number::text;
  insert into public.media_location_scenes
    (user_id, story_id, episode_id, episode_version_id, scene_number, source_location, source_time_of_day,
     location_id, assigned_by, run_id)
  values (v.user_id, v.story_id, v.episode_id, p_version, p_number, v.loc, v.tod, p_location, p_by, p_run);
end;
$$;

-- A mapping row with explicit values (the guard's checks).
create function pg_temp.row_with(
  p_user uuid, p_story uuid, p_episode uuid, p_version uuid, p_number integer, p_location_text text, p_time text,
  p_location uuid, p_by text, p_run uuid default null
)
returns void
language sql
as $$
  insert into public.media_location_scenes
    (user_id, story_id, episode_id, episode_version_id, scene_number, source_location, source_time_of_day,
     location_id, assigned_by, run_id)
  values (p_user, p_story, p_episode, p_version, p_number, p_location_text, p_time, p_location, p_by, p_run)
$$;

-- Inserts one of Alice's locations on story 1 with the given columns and SQL values; returns its id.
create function pg_temp.loc_with(p_cols text, p_vals text)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  execute format('insert into public.media_locations (user_id, story_id, %s) values (%L, %L, %s) returning id',
                 p_cols, 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', p_vals)
    into v_id;
  return v_id;
end;
$$;

-- An extraction's answer, as the service passes it.
create function pg_temp.new_loc(p_name text, p_description text default 'A place.', p_day text default '',
                                p_night text default '')
returns jsonb
language sql
as $$ select jsonb_build_object('name', p_name, 'description', p_description, 'dayNotes', p_day, 'nightNotes', p_night) $$;

create function pg_temp.to_saved(p_version uuid, p_number integer, p_location uuid)
returns jsonb
language sql
as $$ select jsonb_build_object('episodeVersionId', p_version, 'sceneNumber', p_number, 'locationId', p_location) $$;

create function pg_temp.to_new(p_version uuid, p_number integer, p_index integer)
returns jsonb
language sql
as $$ select jsonb_build_object('episodeVersionId', p_version, 'sceneNumber', p_number, 'newLocationIndex', p_index) $$;

-- media_apply_location_extraction with fixed telemetry.
create function pg_temp.apply(p_run uuid, p_new jsonb, p_scenes jsonb, p_unplaced integer default 0,
                              p_user uuid default 'a1a1a1a1-0000-4000-8000-000000000001')
returns jsonb
language sql
as $$ select public.media_apply_location_extraction(p_user, p_run, p_new, p_scenes, p_unplaced, 'fake-model-2', 100, 200, 1234) $$;

-- Rows of a story.
create function pg_temp.rows_of(p_story uuid)
returns bigint
language sql
stable
as $$ select count(*) from public.media_location_scenes where story_id = p_story $$;

create function pg_temp.locations_of(p_story uuid)
returns bigint
language sql
stable
as $$ select count(*) from public.media_locations where story_id = p_story $$;

grant execute on function pg_temp.expect_error(text, text, text, text, text) to authenticated, anon, service_role;
grant execute on function pg_temp.v(text) to authenticated, anon, service_role;
grant execute on function pg_temp.setv(text, uuid) to service_role;
grant execute on function pg_temp.add_version(uuid, uuid, uuid, text, text, jsonb) to service_role;
grant execute on function pg_temp.scene(integer, text, text) to service_role;
grant execute on function pg_temp.script(jsonb[]) to service_role;
grant execute on function pg_temp.new_run(uuid, uuid, jsonb, text, uuid) to service_role;
grant execute on function pg_temp.fail_run(uuid) to service_role;
grant execute on function pg_temp.pin(integer, uuid, uuid) to service_role;
grant execute on function pg_temp.map(uuid, integer, uuid, text, uuid) to service_role;
grant execute on function pg_temp.row_with(uuid, uuid, uuid, uuid, integer, text, text, uuid, text, uuid) to service_role;
grant execute on function pg_temp.loc_with(text, text) to service_role;
grant execute on function pg_temp.new_loc(text, text, text, text) to service_role;
grant execute on function pg_temp.to_saved(uuid, integer, uuid) to service_role;
grant execute on function pg_temp.to_new(uuid, integer, integer) to service_role;
grant execute on function pg_temp.apply(uuid, jsonb, jsonb, integer, uuid) to service_role;
grant execute on function pg_temp.rows_of(uuid) to service_role;
grant execute on function pg_temp.locations_of(uuid) to service_role;


-- ------------------------------------------------------------------ fixtures
-- Alice: stories 1–6 (story 4 for the cap, 5 for extractions, 6 for merges,
-- 3 for deletion); Bob and Carol one story each. Episode 1 of story 1 has a
-- generated script (ev11), a regenerated scene (ev12), a free edit (ev13), a
-- failure (ev14), a script without scenes (ev16), one whose content breaks
-- the column bounds (ev17) and one still processing (ev15).
do $$
begin
  perform pg_temp.setv('alice', 'a1a1a1a1-0000-4000-8000-000000000001');
  perform pg_temp.setv('bob', 'b2b2b2b2-0000-4000-8000-000000000002');
  perform pg_temp.setv('carol', 'c3c3c3c3-0000-4000-8000-000000000003');
  perform pg_temp.setv('s1', 'a0000000-0000-4000-8000-0000000005a1');
  perform pg_temp.setv('s2', 'a0000000-0000-4000-8000-0000000005a2');
  perform pg_temp.setv('s3', 'a0000000-0000-4000-8000-0000000005a3');
  perform pg_temp.setv('s4', 'a0000000-0000-4000-8000-0000000005a4');
  perform pg_temp.setv('s5', 'a0000000-0000-4000-8000-0000000005a5');
  perform pg_temp.setv('s6', 'a0000000-0000-4000-8000-0000000005a6');
  perform pg_temp.setv('sb', 'b0000000-0000-4000-8000-0000000005b1');
  perform pg_temp.setv('sc', 'c0000000-0000-4000-8000-0000000005c1');
  perform pg_temp.setv('sv1', 'a0000000-0000-4000-8000-0000000051a1');
  perform pg_temp.setv('sv2', 'a0000000-0000-4000-8000-0000000051a2');
  perform pg_temp.setv('sv3', 'a0000000-0000-4000-8000-0000000051a3');
  perform pg_temp.setv('sv4', 'a0000000-0000-4000-8000-0000000051a4');
  perform pg_temp.setv('sv5', 'a0000000-0000-4000-8000-0000000051a5');
  perform pg_temp.setv('sv6', 'a0000000-0000-4000-8000-0000000051a6');
  perform pg_temp.setv('svb', 'b0000000-0000-4000-8000-0000000051b1');
  perform pg_temp.setv('svc', 'c0000000-0000-4000-8000-0000000051c1');
  perform pg_temp.setv('e11', 'a0000000-0000-4000-8000-0000000e0a11');
  perform pg_temp.setv('e12', 'a0000000-0000-4000-8000-0000000e0a12');
  perform pg_temp.setv('e21', 'a0000000-0000-4000-8000-0000000e0a21');
  perform pg_temp.setv('e31', 'a0000000-0000-4000-8000-0000000e0a31');
  perform pg_temp.setv('e51', 'a0000000-0000-4000-8000-0000000e0a51');
  perform pg_temp.setv('e52', 'a0000000-0000-4000-8000-0000000e0a52');
  perform pg_temp.setv('e61', 'a0000000-0000-4000-8000-0000000e0a61');
  perform pg_temp.setv('eb1', 'b0000000-0000-4000-8000-0000000e0b11');
  perform pg_temp.setv('ec1', 'c0000000-0000-4000-8000-0000000e0c11');
  perform pg_temp.setv('ev11', 'a0000000-0000-4000-8000-0000000e5a11');
  perform pg_temp.setv('ev12', 'a0000000-0000-4000-8000-0000000e5a12');
  perform pg_temp.setv('ev13', 'a0000000-0000-4000-8000-0000000e5a13');
  perform pg_temp.setv('ev14', 'a0000000-0000-4000-8000-0000000e5a14');
  perform pg_temp.setv('ev15', 'a0000000-0000-4000-8000-0000000e5a15');
  perform pg_temp.setv('ev16', 'a0000000-0000-4000-8000-0000000e5a16');
  perform pg_temp.setv('ev17', 'a0000000-0000-4000-8000-0000000e5a17');
  perform pg_temp.setv('ev21', 'a0000000-0000-4000-8000-0000000e5a21');
  perform pg_temp.setv('ev31', 'a0000000-0000-4000-8000-0000000e5a31');
  perform pg_temp.setv('ev41', 'a0000000-0000-4000-8000-0000000e5a41');
  perform pg_temp.setv('ev51', 'a0000000-0000-4000-8000-0000000e5a51');
  perform pg_temp.setv('ev52', 'a0000000-0000-4000-8000-0000000e5a52');
  perform pg_temp.setv('ev53', 'a0000000-0000-4000-8000-0000000e5a53');
  perform pg_temp.setv('ev61', 'a0000000-0000-4000-8000-0000000e5a61');
  perform pg_temp.setv('ev62', 'a0000000-0000-4000-8000-0000000e5a62');
  perform pg_temp.setv('evb1', 'b0000000-0000-4000-8000-0000000e5b11');
  perform pg_temp.setv('evc1', 'c0000000-0000-4000-8000-0000000e5c11');
end $$;

insert into auth.users (id, email) values
  (pg_temp.v('alice'), 'alice@example.test'),
  (pg_temp.v('bob'), 'bob@example.test'),
  (pg_temp.v('carol'), 'carol@example.test');

insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds)
select pg_temp.v(s), pg_temp.v(u), gen_random_uuid(), 'Story ' || s, repeat('p', 30), 5, 60
  from (values ('s1', 'alice'), ('s2', 'alice'), ('s3', 'alice'), ('s4', 'alice'), ('s5', 'alice'), ('s6', 'alice'),
               ('sb', 'bob'), ('sc', 'carol')) t (s, u);

insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
select pg_temp.v(sv), pg_temp.v(s), pg_temp.v(u), gen_random_uuid(), 'story', '{}', 'v1', 'v1'
  from (values ('sv1', 's1', 'alice'), ('sv2', 's2', 'alice'), ('sv3', 's3', 'alice'), ('sv4', 's4', 'alice'),
               ('sv5', 's5', 'alice'), ('sv6', 's6', 'alice'), ('svb', 'sb', 'bob'), ('svc', 'sc', 'carol')) t (sv, s, u);
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
 where status = 'processing';

insert into public.episodes (id, user_id, story_id, episode_number)
select pg_temp.v(e), pg_temp.v(u), pg_temp.v(s), n
  from (values ('e11', 'alice', 's1', 1), ('e12', 'alice', 's1', 2), ('e21', 'alice', 's2', 1),
               ('e31', 'alice', 's3', 1), ('e51', 'alice', 's5', 1), ('e52', 'alice', 's5', 2),
               ('e61', 'alice', 's6', 1), ('eb1', 'bob', 'sb', 1), ('ec1', 'carol', 'sc', 1)) t (e, u, s, n);

do $$
declare
  alice uuid := pg_temp.v('alice');
begin
  perform pg_temp.add_version(pg_temp.v('ev11'), pg_temp.v('e11'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night'), pg_temp.scene(2, 'Su Villa · Study', 'day'), pg_temp.scene(3, 'Rooftop', 'dusk')));
  perform pg_temp.add_version(pg_temp.v('ev12'), pg_temp.v('e11'), alice, 'scene', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night'), pg_temp.scene(2, 'Su Villa · Study', 'night'), pg_temp.scene(3, 'Rooftop', 'dusk')));
  perform pg_temp.add_version(pg_temp.v('ev13'), pg_temp.v('e11'), alice, 'edit', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night'), pg_temp.scene(2, 'Su Villa · Study', 'night'), pg_temp.scene(3, 'Rooftop', 'dusk')));
  perform pg_temp.add_version(pg_temp.v('ev14'), pg_temp.v('e11'), alice, 'episode', 'failed', null);
  perform pg_temp.add_version(pg_temp.v('ev16'), pg_temp.v('e11'), alice, 'episode', 'completed', '{"title": "No scenes"}');
  -- Content the database itself never validates (the AI schema does): a
  -- 13th scene, a 121-character location, an unknown time of day.
  perform pg_temp.add_version(pg_temp.v('ev17'), pg_temp.v('e11'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(13, 'X', 'day'), pg_temp.scene(1, repeat('l', 121), 'day'), pg_temp.scene(2, 'Y', 'noon')));
  perform pg_temp.add_version(pg_temp.v('ev15'), pg_temp.v('e11'), alice, 'episode', 'processing', null);
  perform pg_temp.add_version(pg_temp.v('ev21'), pg_temp.v('e12'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night'), pg_temp.scene(2, 'Harbor', 'dawn')));
  perform pg_temp.add_version(pg_temp.v('ev31'), pg_temp.v('e21'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night')));
  perform pg_temp.add_version(pg_temp.v('ev41'), pg_temp.v('e31'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Garden', 'day')));
  perform pg_temp.add_version(pg_temp.v('ev51'), pg_temp.v('e51'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night'), pg_temp.scene(2, 'Su Villa · Study', 'day'),
    pg_temp.scene(3, 'Su Villa · Living Room', 'day'), pg_temp.scene(4, 'Rooftop', 'dusk')));
  perform pg_temp.add_version(pg_temp.v('ev52'), pg_temp.v('e52'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Banquet Hall', 'night'), pg_temp.scene(2, 'Harbor', 'dawn'), pg_temp.scene(3, 'Pier', 'night'),
    pg_temp.scene(4, 'Market', 'day')));
  -- A newer script of story 5's first episode (no run pins it).
  perform pg_temp.add_version(pg_temp.v('ev53'), pg_temp.v('e51'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Ballroom', 'night'), pg_temp.scene(2, 'Su Villa · Study', 'day'),
    pg_temp.scene(3, 'Su Villa · Living Room', 'night'), pg_temp.scene(4, 'Rooftop', 'dusk')));
  perform pg_temp.add_version(pg_temp.v('ev61'), pg_temp.v('e61'), alice, 'episode', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Hall A', 'night'), pg_temp.scene(2, 'Hall B', 'day'), pg_temp.scene(3, 'Hall A', 'day')));
  perform pg_temp.add_version(pg_temp.v('ev62'), pg_temp.v('e61'), alice, 'scene', 'completed', pg_temp.script(
    pg_temp.scene(1, 'Hall A', 'night'), pg_temp.scene(2, 'Hall B', 'day'), pg_temp.scene(3, 'Hall A', 'day')));
  perform pg_temp.add_version(pg_temp.v('evb1'), pg_temp.v('eb1'), pg_temp.v('bob'), 'episode', 'completed',
    pg_temp.script(pg_temp.scene(1, 'Dock', 'night')));
  perform pg_temp.add_version(pg_temp.v('evc1'), pg_temp.v('ec1'), pg_temp.v('carol'), 'episode', 'completed',
    pg_temp.script(pg_temp.scene(1, 'Hall', 'day')));

  assert (select status from public.episode_versions where id = pg_temp.v('ev15')) = 'processing', 'fixture: ev15 processing';
  assert (select status from public.episode_versions where id = pg_temp.v('ev14')) = 'failed', 'fixture: ev14 failed';
  assert (select count(*) from public.episode_versions where status = 'completed') = 15, 'fixture: 15 completed scripts';
  raise notice 'PASS fixtures: stories, episodes and script versions (generated, regenerated, edited, failed, processing)';
end $$;

-- Trusted server code runs as service_role.
set local role service_role;


-- ------------------------------------------------------- locations: insert
do $$
declare
  alice uuid := pg_temp.v('alice');
  s1 uuid := pg_temp.v('s1');
  v uuid;
  r record;
  c record;
  k text;
  run_s1 uuid;
  run_s2 uuid;
  run_bob uuid;
  run_cast uuid;
begin
  -- The guard keys the name and owns the revision, whatever a writer passes.
  insert into public.media_locations (user_id, story_id, name, name_key, revision, description, day_notes, night_notes)
  values (alice, s1, '  Grand Ballroom ', 'not the key', 7, 'A gilded hall.', 'Sun on the parquet.', 'Chandeliers lit.')
  returning id into v;
  select * into r from public.media_locations where id = v;
  assert r.name_key = 'grand ballroom', format('name_key is lower(btrim(name)), got %s', r.name_key);
  assert r.revision = 1, 'a new location starts at revision 1';
  assert r.name = '  Grand Ballroom ' and r.description = 'A gilded hall.' and r.day_notes = 'Sun on the parquet.'
         and r.night_notes = 'Chandeliers lit.', 'the text is stored as given (the service trims it)';
  assert r.origin = 'user' and r.extracted_by_run_id is null and r.created_at = r.updated_at,
    'defaults: the user''s own, no run';
  perform pg_temp.setv('loc_grand', v);

  v := pg_temp.loc_with('name', $v$'Rooftop'$v$);
  select * into r from public.media_locations where id = v;
  assert r.description = '' and r.day_notes = '' and r.night_notes = '', 'no text by default';
  delete from public.media_locations where id = v;

  -- Names are unique per story by key: case and surrounding spaces make no new one.
  foreach k in array array['grand ballroom', 'GRAND BALLROOM', 'Grand Ballroom', ' grand ballroom  '] loop
    perform pg_temp.expect_error('the name ' || k, format('select pg_temp.loc_with(%L, %L)', 'name', quote_literal(k)),
      '23505', null, 'media_locations_story_name_unique');
  end loop;
  -- Another story may use it.
  insert into public.media_locations (user_id, story_id, name) values (alice, pg_temp.v('s2'), 'Grand Ballroom')
  returning id into v;
  delete from public.media_locations where id = v;

  -- Only the story's owner.
  perform pg_temp.expect_error('Alice''s location on Bob''s story', format(
    'insert into public.media_locations (user_id, story_id, name) values (%L, %L, %L)', alice, pg_temp.v('sb'), 'Dock'),
    '23503', null, 'media_locations_story_owner_fk');
  perform pg_temp.expect_error('a location of a missing user', format(
    'insert into public.media_locations (user_id, story_id, name) values (%L, %L, %L)', gen_random_uuid(), s1, 'Dock'),
    '23503');

  -- An extracted location names a locations run of its own story; a user's names none.
  run_s1 := pg_temp.new_run(s1, pg_temp.v('sv1'));
  run_s2 := pg_temp.new_run(pg_temp.v('s2'), pg_temp.v('sv2'));
  run_bob := pg_temp.new_run(pg_temp.v('sb'), pg_temp.v('svb'), '[]', 'locations', pg_temp.v('bob'));
  perform pg_temp.expect_error('extracted without a run', format(
    'insert into public.media_locations (user_id, story_id, name, origin) values (%L, %L, %L, %L)',
    alice, s1, 'Atrium', 'extracted'), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('the user''s, with a run', format(
    'insert into public.media_locations (user_id, story_id, name, extracted_by_run_id) values (%L, %L, %L, %L)',
    alice, s1, 'Atrium', run_s1), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('extracted by another story''s run', format(
    'insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id) values (%L, %L, %L, %L, %L)',
    alice, s1, 'Atrium', 'extracted', run_s2), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('extracted by another user''s run', format(
    'insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id) values (%L, %L, %L, %L, %L)',
    alice, s1, 'Atrium', 'extracted', run_bob), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('extracted by a missing run', format(
    'insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id) values (%L, %L, %L, %L, %L)',
    alice, s1, 'Atrium', 'extracted', gen_random_uuid()), 'P0001', 'media_location_run');
  insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id)
  values (alice, s1, 'Atrium', 'extracted', run_s1)
  returning id into v;
  assert (select origin = 'extracted' and extracted_by_run_id = run_s1 from public.media_locations where id = v),
    'an extracted location names its run';
  delete from public.media_locations where id = v;
  perform pg_temp.fail_run(run_s1);
  perform pg_temp.fail_run(run_s2);
  perform pg_temp.fail_run(run_bob);
  run_cast := pg_temp.new_run(s1, pg_temp.v('sv1'), '[]', 'cast_looks');
  perform pg_temp.expect_error('extracted by a look run', format(
    'insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id) values (%L, %L, %L, %L, %L)',
    alice, s1, 'Atrium', 'extracted', run_cast), 'P0001', 'media_location_run');
  perform pg_temp.fail_run(run_cast);

  -- Content bounds (content rejections).
  for c in
    select * from (values
      ('name', $v$''$v$, 'media_locations_name_check'),
      ('name', $v$'   '$v$, 'media_locations_name_check'),
      ('name', $v$repeat('n', 81)$v$, 'media_locations_name_check'),
      ('name, description', $v$'A', repeat('d', 801)$v$, 'media_locations_description_check'),
      ('name, day_notes', $v$'A', repeat('d', 301)$v$, 'media_locations_day_notes_check'),
      ('name, night_notes', $v$'A', repeat('n', 301)$v$, 'media_locations_night_notes_check'),
      ('name, origin', $v$'A', 'ai'$v$, 'media_locations_origin_check')
    ) t (cols, vals, want)
  loop
    perform pg_temp.expect_error(format('%s = %s', c.cols, c.vals),
      format('select pg_temp.loc_with(%L, %L)', c.cols, c.vals), '23514', null, c.want);
  end loop;
  perform pg_temp.expect_error('no name', $s$select pg_temp.loc_with('name', 'null')$s$, '23502');
  perform pg_temp.expect_error('no description', $s$select pg_temp.loc_with('name, description', $v$'A', null$v$)$s$, '23502');

  -- The longest text allowed (4-byte characters too).
  v := pg_temp.loc_with('name, description, day_notes, night_notes',
                        $v$repeat('名', 80), repeat('𠀀', 800), repeat('日', 300), repeat('夜', 300)$v$);
  assert (select revision = 1 and char_length(name_key) = 80 from public.media_locations where id = v), 'the longest text fits';
  delete from public.media_locations where id = v;
  raise notice 'PASS a location''s key is computed, its revision starts at 1, names are unique per story by key, runs and bounds are checked';
end $$;


-- ------------------------------------------------------- locations: update
do $$
declare
  alice uuid := pg_temp.v('alice');
  s1 uuid := pg_temp.v('s1');
  v uuid;
  w uuid;
  r record;
  col text;
  run_a uuid;
  run_b uuid;
begin
  v := pg_temp.loc_with('name', $v$'Atrium'$v$);
  update public.media_locations set description = 'A glass roof.' where id = v;
  assert (select revision from public.media_locations where id = v) = 2, 'a description change bumps the revision';
  update public.media_locations set day_notes = 'Bright.' where id = v;
  assert (select revision from public.media_locations where id = v) = 3, 'a day-notes change bumps it';
  update public.media_locations set night_notes = 'Dark.' where id = v;
  assert (select revision from public.media_locations where id = v) = 4, 'a night-notes change bumps it';
  update public.media_locations set name = 'Atrium Hall' where id = v;
  select * into r from public.media_locations where id = v;
  assert r.revision = 5 and r.name_key = 'atrium hall', 'a rename bumps it, and the key follows';
  update public.media_locations set name = ' ATRIUM HALL ' where id = v;
  select * into r from public.media_locations where id = v;
  assert r.revision = 6 and r.name_key = 'atrium hall', 'another spelling of the same key is a change too';

  -- Nothing changed: the revision stays (updated_at is the server's).
  update public.media_locations set description = description, updated_at = now() - interval '1 day' where id = v;
  select * into r from public.media_locations where id = v;
  assert r.revision = 6 and r.updated_at = now(), 'a no-op keeps the revision; updated_at is stamped';
  -- A writer can't set or rewind it, nor the key.
  update public.media_locations set revision = 99 where id = v;
  assert (select revision from public.media_locations where id = v) = 6, 'a writer''s revision is ignored';
  update public.media_locations set revision = 1, description = 'A glass roof on iron beams.' where id = v;
  assert (select revision from public.media_locations where id = v) = 7, 'an edit counts on from the stored revision';
  update public.media_locations set name_key = 'something else' where id = v;
  assert (select name_key from public.media_locations where id = v) = 'atrium hall', 'the key is always the name''s';

  -- Identity never changes.
  foreach col in array array[
    format('user_id = %L', pg_temp.v('bob')),
    format('story_id = %L', pg_temp.v('s2')),
    $s$origin = 'extracted'$s$,
    $s$created_at = now() - interval '1 day'$s$,
    'id = gen_random_uuid()'
  ] loop
    perform pg_temp.expect_error('location: ' || col,
      format('update public.media_locations set %s where id = %L', col, v), 'P0001', 'media_location_immutable');
  end loop;

  -- Renames collide like inserts.
  perform pg_temp.expect_error('a rename onto another name', format(
    $s$update public.media_locations set name = 'grand ballroom ' where id = %L$s$, v),
    '23505', null, 'media_locations_story_name_unique');

  -- The run: only goes (set null when the run is deleted).
  run_a := pg_temp.new_run(s1, pg_temp.v('sv1'));
  insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id)
  values (alice, s1, 'Cellar', 'extracted', run_a)
  returning id into w;
  perform pg_temp.fail_run(run_a);
  run_b := pg_temp.new_run(s1, pg_temp.v('sv1'));
  perform pg_temp.expect_error('another run', format(
    'update public.media_locations set extracted_by_run_id = %L where id = %L', run_b, w), 'P0001', 'media_location_immutable');
  perform pg_temp.expect_error('a run for the user''s own', format(
    'update public.media_locations set extracted_by_run_id = %L where id = %L', run_b, v), 'P0001', 'media_location_immutable');
  update public.media_locations set extracted_by_run_id = null where id = w;
  select * into r from public.media_locations where id = w;
  assert r.extracted_by_run_id is null and r.origin = 'extracted' and r.revision = 1, 'the run pointer goes; nothing else';
  perform pg_temp.fail_run(run_b);
  delete from public.media_locations where id = w;
  perform pg_temp.setv('loc_atrium', v);
  raise notice 'PASS the revision goes up exactly when the name, description or notes change; identity never changes; the run only goes';
end $$;


-- ----------------------------------------------------------- the 40 per story
do $$
declare
  alice uuid := pg_temp.v('alice');
  s4 uuid := pg_temp.v('s4');
  v uuid;
begin
  insert into public.media_locations (user_id, story_id, name)
  select alice, s4, 'Place ' || g from generate_series(1, 38) g;
  -- A statement that would cross the cap is refused as a whole.
  perform pg_temp.expect_error('three more at 38', format(
    $s$insert into public.media_locations (user_id, story_id, name) select %L, %L, 'More ' || g from generate_series(1, 3) g$s$,
    alice, s4), 'P0001', 'media_location_limit');
  assert pg_temp.locations_of(s4) = 38, 'nothing of it was added';
  insert into public.media_locations (user_id, story_id, name) values (alice, s4, 'Place 39'), (alice, s4, 'Place 40');
  assert pg_temp.locations_of(s4) = 40;
  perform pg_temp.expect_error('the 41st', format(
    $s$insert into public.media_locations (user_id, story_id, name) values (%L, %L, 'Place 41')$s$, alice, s4),
    'P0001', 'media_location_limit');
  -- Extracted or not, the same cap.
  perform pg_temp.expect_error('the 41st, extracted', format(
    $s$insert into public.media_locations (user_id, story_id, name, origin, extracted_by_run_id)
       values (%L, %L, 'Place 41', 'extracted', %L)$s$, alice, s4, gen_random_uuid()), 'P0001', 'media_location_limit');
  -- Other stories aren't affected.
  insert into public.media_locations (user_id, story_id, name) values (alice, pg_temp.v('s2'), 'Place 41') returning id into v;
  delete from public.media_locations where id = v;
  -- One removed: exactly one more fits.
  delete from public.media_locations where story_id = s4 and name = 'Place 7';
  insert into public.media_locations (user_id, story_id, name) values (alice, s4, 'Place 41');
  perform pg_temp.expect_error('the 41st again', format(
    $s$insert into public.media_locations (user_id, story_id, name) values (%L, %L, 'Place 42')$s$, alice, s4),
    'P0001', 'media_location_limit');
  assert pg_temp.locations_of(s4) = 40, 'never more than 40';
  raise notice 'PASS a story holds at most 40 locations (a crossing statement is refused whole); other stories don''t count';
end $$;


-- -------------------------------------------------- scene mappings: insert
-- Rows kept for the next blocks: (ev11, 1) the user's → Ballroom; (ev12, 2)
-- carried → Study; (ev11, 2) the user's "No location"; (ev11, 3) an
-- extraction's → Rooftop. Bob, Carol and story 3 get one location and row each.
do $$
declare
  alice uuid := pg_temp.v('alice');
  s1 uuid := pg_temp.v('s1');
  e11 uuid := pg_temp.v('e11');
  ev11 uuid := pg_temp.v('ev11');
  ev12 uuid := pg_temp.v('ev12');
  ball uuid;
  study uuid;
  roof uuid;
  s2loc uuid;
  run_ok uuid;
  run_s2 uuid;
  run_cast uuid;
  run_bob uuid;
  r record;
  n integer;
  v uuid;
begin
  insert into public.media_locations (user_id, story_id, name) values (alice, s1, 'Ballroom') returning id into ball;
  insert into public.media_locations (user_id, story_id, name) values (alice, s1, 'Su Villa · Study') returning id into study;
  insert into public.media_locations (user_id, story_id, name) values (alice, s1, 'Rooftop') returning id into roof;
  insert into public.media_locations (user_id, story_id, name) values (alice, pg_temp.v('s2'), 'Ballroom')
  returning id into s2loc;
  perform pg_temp.setv('loc_ball', ball);
  perform pg_temp.setv('loc_study', study);
  perform pg_temp.setv('loc_roof', roof);
  perform pg_temp.setv('loc_s2', s2loc);

  -- A hand-made mapping of scene 1 of the generated script.
  perform pg_temp.row_with(alice, s1, e11, ev11, 1, 'Ballroom', 'night', ball, 'user');
  select * into r from public.media_location_scenes where episode_version_id = ev11 and scene_number = 1;
  assert r.location_id = ball and r.assigned_by = 'user' and r.run_id is null and r.created_at = r.updated_at,
    'a mapping is stored';
  -- One row per scene of a version.
  perform pg_temp.expect_error('the same scene again', format(
    'select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)', alice, s1, e11, ev11, 'Ballroom', 'night', study, 'user'),
    '23505', null, 'media_location_scenes_pkey');
  insert into public.media_location_scenes
    (user_id, story_id, episode_id, episode_version_id, scene_number, source_location, source_time_of_day, location_id,
     assigned_by)
  values (alice, s1, e11, ev11, 1, 'Ballroom', 'night', study, 'carried')
  on conflict (episode_version_id, scene_number) do nothing;
  get diagnostics n = row_count;
  assert n = 0, 'a carry-over (ON CONFLICT DO NOTHING) leaves an existing row alone';
  assert (select location_id = ball and assigned_by = 'user' from public.media_location_scenes
           where episode_version_id = ev11 and scene_number = 1), 'the hand-made mapping is unchanged';
  -- A regenerated scene's version is a generated one too.
  perform pg_temp.row_with(alice, s1, e11, ev12, 2, 'Su Villa · Study', 'night', study, 'carried');

  -- Only a completed, generated script version of the user's own episode of this story.
  perform pg_temp.expect_error('an edit', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, pg_temp.v('ev13'), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('a failed version', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, pg_temp.v('ev14'), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('a version still processing', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, pg_temp.v('ev15'), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('another episode''s version', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, pg_temp.v('ev21'), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('another story''s episode', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, pg_temp.v('e21'), pg_temp.v('ev31'), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('Bob''s version for Alice', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, null, %L)',
    alice, pg_temp.v('sb'), pg_temp.v('eb1'), pg_temp.v('evb1'), 'Dock', 'night', 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('Alice''s version for Bob', format('select pg_temp.row_with(%L, %L, %L, %L, 3, %L, %L, null, %L)',
    pg_temp.v('bob'), s1, e11, ev11, 'Rooftop', 'dusk', 'user'), 'P0001', 'media_location_scene_version');
  perform pg_temp.expect_error('a missing version', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, gen_random_uuid(), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_version');

  -- For a scene that version has.
  perform pg_temp.expect_error('a version without scenes', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, pg_temp.v('ev16'), 'Ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_scene');
  perform pg_temp.expect_error('a scene the version lacks', format('select pg_temp.row_with(%L, %L, %L, %L, 4, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Rooftop', 'dusk', roof, 'user'), 'P0001', 'media_location_scene_scene');

  -- With exactly that scene's location and time of day.
  perform pg_temp.expect_error('another case', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'ballroom', 'night', ball, 'user'), 'P0001', 'media_location_scene_snapshot');
  perform pg_temp.expect_error('a trailing space', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Ballroom ', 'night', ball, 'user'), 'P0001', 'media_location_scene_snapshot');
  perform pg_temp.expect_error('another time of day', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Ballroom', 'day', ball, 'user'), 'P0001', 'media_location_scene_snapshot');
  perform pg_temp.expect_error('another scene''s location', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Rooftop', 'dusk', roof, 'user'), 'P0001', 'media_location_scene_snapshot');
  perform pg_temp.expect_error('the time of day of the older script', format('select pg_temp.row_with(%L, %L, %L, %L, 2, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Su Villa · Study', 'day', study, 'user'), 'P0001', 'media_location_scene_snapshot');

  -- A null location is the user's own "No location".
  run_cast := pg_temp.new_run(s1, pg_temp.v('sv1'), '[]', 'cast_looks');
  perform pg_temp.fail_run(run_cast);
  run_s2 := pg_temp.new_run(pg_temp.v('s2'), pg_temp.v('sv2'));
  perform pg_temp.fail_run(run_s2);
  run_bob := pg_temp.new_run(pg_temp.v('sb'), pg_temp.v('svb'), '[]', 'locations', pg_temp.v('bob'));
  perform pg_temp.fail_run(run_bob);
  run_ok := pg_temp.new_run(s1, pg_temp.v('sv1'), jsonb_build_array(pg_temp.pin(1, e11, ev11)));
  perform pg_temp.setv('run_ok', run_ok);
  perform pg_temp.expect_error('no location, carried', format('select pg_temp.row_with(%L, %L, %L, %L, 2, %L, %L, null, %L)',
    alice, s1, e11, ev11, 'Su Villa · Study', 'day', 'carried'), 'P0001', 'media_location_scene_no_location');
  perform pg_temp.expect_error('no location, by an extraction', format(
    'select pg_temp.row_with(%L, %L, %L, %L, 2, %L, %L, null, %L, %L)',
    alice, s1, e11, ev11, 'Su Villa · Study', 'day', 'ai', run_ok), 'P0001', 'media_location_scene_no_location');
  perform pg_temp.row_with(alice, s1, e11, ev11, 2, 'Su Villa · Study', 'day', null, 'user');

  -- An extraction's mapping names a locations run of its own story.
  perform pg_temp.expect_error('an extraction''s row without its run', format(
    'select pg_temp.row_with(%L, %L, %L, %L, 3, %L, %L, %L, %L)',
    alice, s1, e11, ev11, 'Rooftop', 'dusk', roof, 'ai'), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('a look run', format('select pg_temp.row_with(%L, %L, %L, %L, 3, %L, %L, %L, %L, %L)',
    alice, s1, e11, ev11, 'Rooftop', 'dusk', roof, 'ai', run_cast), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('another story''s run', format('select pg_temp.row_with(%L, %L, %L, %L, 3, %L, %L, %L, %L, %L)',
    alice, s1, e11, ev11, 'Rooftop', 'dusk', roof, 'ai', run_s2), 'P0001', 'media_location_run');
  perform pg_temp.expect_error('another user''s run, carried', format(
    'select pg_temp.row_with(%L, %L, %L, %L, 3, %L, %L, %L, %L, %L)',
    alice, s1, e11, ev11, 'Rooftop', 'dusk', roof, 'carried', run_bob), 'P0001', 'media_location_run');
  perform pg_temp.row_with(alice, s1, e11, ev11, 3, 'Rooftop', 'dusk', roof, 'ai', run_ok);

  -- The location is one of the row's story (the composite key).
  perform pg_temp.expect_error('another story''s location', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Ballroom', 'night', s2loc, 'user'), '23503', null, 'media_location_scenes_location_fk');
  perform pg_temp.expect_error('a missing location', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Ballroom', 'night', gen_random_uuid(), 'user'), '23503', null, 'media_location_scenes_location_fk');

  -- Content bounds (content rejections), on a version whose content breaks them.
  perform pg_temp.expect_error('scene 13', format('select pg_temp.row_with(%L, %L, %L, %L, 13, %L, %L, null, %L)',
    alice, s1, e11, pg_temp.v('ev17'), 'X', 'day', 'user'), '23514', null, 'media_location_scenes_scene_number_check');
  perform pg_temp.expect_error('a 121-character location', format('select pg_temp.row_with(%L, %L, %L, %L, 1, %L, %L, null, %L)',
    alice, s1, e11, pg_temp.v('ev17'), repeat('l', 121), 'day', 'user'), '23514', null, 'media_location_scenes_source_location_check');
  perform pg_temp.expect_error('an unknown time of day', format('select pg_temp.row_with(%L, %L, %L, %L, 2, %L, %L, null, %L)',
    alice, s1, e11, pg_temp.v('ev17'), 'Y', 'noon', 'user'), '23514', null, 'media_location_scenes_source_time_of_day_check');
  perform pg_temp.expect_error('an unknown assigner', format('select pg_temp.row_with(%L, %L, %L, %L, 3, %L, %L, %L, %L)',
    alice, s1, e11, ev12, 'Rooftop', 'dusk', roof, 'robot'), '23514', null, 'media_location_scenes_assigned_by_check');

  -- Bob, Carol and story 3: a location and a mapped scene each.
  insert into public.media_locations (user_id, story_id, name) values (pg_temp.v('bob'), pg_temp.v('sb'), 'Dock')
  returning id into v;
  perform pg_temp.setv('loc_bob', v);
  perform pg_temp.map(pg_temp.v('evb1'), 1, v);
  insert into public.media_locations (user_id, story_id, name) values (pg_temp.v('carol'), pg_temp.v('sc'), 'Hall')
  returning id into v;
  perform pg_temp.map(pg_temp.v('evc1'), 1, v);
  insert into public.media_locations (user_id, story_id, name) values (alice, pg_temp.v('s3'), 'Garden')
  returning id into v;
  perform pg_temp.map(pg_temp.v('ev41'), 1, v);
  raise notice 'PASS a mapping pins a completed, generated version''s scene with its exact snapshot; null only for the user; an extraction''s names its run; bounds';
end $$;


-- -------------------------------------------------- scene mappings: update
do $$
declare
  ev11 uuid := pg_temp.v('ev11');
  ev12 uuid := pg_temp.v('ev12');
  ball uuid := pg_temp.v('loc_ball');
  study uuid := pg_temp.v('loc_study');
  roof uuid := pg_temp.v('loc_roof');
  r record;
  col text;
  other_run uuid;
begin
  -- The user moves a scene.
  update public.media_location_scenes set location_id = study, updated_at = now() - interval '1 day'
   where episode_version_id = ev11 and scene_number = 1;
  select * into r from public.media_location_scenes where episode_version_id = ev11 and scene_number = 1;
  assert r.location_id = study and r.assigned_by = 'user' and r.updated_at = now(), 'a move; updated_at stamped';

  -- An extraction's row moves too (a merge keeps who assigned it).
  update public.media_location_scenes set location_id = ball where episode_version_id = ev11 and scene_number = 3;
  assert (select location_id = ball and assigned_by = 'ai' from public.media_location_scenes
           where episode_version_id = ev11 and scene_number = 3), 'an extraction''s row keeps its assigner on a merge';
  -- …but only the user takes a location away.
  perform pg_temp.expect_error('an extraction''s row without a location', format(
    'update public.media_location_scenes set location_id = null where episode_version_id = %L and scene_number = 3', ev11),
    'P0001', 'media_location_scene_no_location');
  -- Its run only goes.
  other_run := gen_random_uuid();
  perform pg_temp.expect_error('another run', format(
    'update public.media_location_scenes set run_id = %L where episode_version_id = %L and scene_number = 3', other_run, ev11),
    'P0001', 'media_location_scene_immutable');
  -- Moved by hand: the user's, and without a location if they say so.
  update public.media_location_scenes set location_id = null, assigned_by = 'user', run_id = null
   where episode_version_id = ev11 and scene_number = 3;
  select * into r from public.media_location_scenes where episode_version_id = ev11 and scene_number = 3;
  assert r.location_id is null and r.assigned_by = 'user' and r.run_id is null, 'the user''s "No location"';
  update public.media_location_scenes set location_id = roof where episode_version_id = ev11 and scene_number = 3;

  -- Who assigned it only becomes the user.
  perform pg_temp.expect_error('carried → ai', format(
    $s$update public.media_location_scenes set assigned_by = 'ai' where episode_version_id = %L and scene_number = 2$s$, ev12),
    'P0001', 'media_location_scene_immutable');
  perform pg_temp.expect_error('user → carried', format(
    $s$update public.media_location_scenes set assigned_by = 'carried' where episode_version_id = %L and scene_number = 1$s$, ev11),
    'P0001', 'media_location_scene_immutable');
  perform pg_temp.expect_error('user → ai', format(
    $s$update public.media_location_scenes set assigned_by = 'ai', run_id = %L where episode_version_id = %L and scene_number = 1$s$,
    pg_temp.v('run_ok'), ev11), 'P0001', 'media_location_scene_immutable');
  update public.media_location_scenes set assigned_by = 'user' where episode_version_id = ev12 and scene_number = 2;
  assert (select assigned_by from public.media_location_scenes where episode_version_id = ev12 and scene_number = 2) = 'user',
    'a carried row becomes the user''s when moved';

  -- What the row pins never changes.
  foreach col in array array[
    format('user_id = %L', pg_temp.v('bob')),
    format('story_id = %L', pg_temp.v('s2')),
    format('episode_id = %L', pg_temp.v('e12')),
    format('episode_version_id = %L', ev12),
    'scene_number = 3',
    $s$source_location = 'Elsewhere'$s$,
    $s$source_time_of_day = 'day'$s$,
    $s$created_at = now() - interval '1 day'$s$
  ] loop
    perform pg_temp.expect_error('mapping: ' || col, format(
      'update public.media_location_scenes set %s where episode_version_id = %L and scene_number = 1', col, ev11),
      'P0001', 'media_location_scene_immutable');
  end loop;

  -- Never to another story's location.
  perform pg_temp.expect_error('a move to another story''s location', format(
    'update public.media_location_scenes set location_id = %L where episode_version_id = %L and scene_number = 1',
    pg_temp.v('loc_s2'), ev11), '23503', null, 'media_location_scenes_location_fk');
  raise notice 'PASS on update only the location changes, the assigner only becomes the user, the run only goes; never another story''s location';
end $$;
reset role;


-- ------------------------------------------------------------------- access
do $$
declare
  t text;
  f text;
begin
  assert (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = 'public.media_locations'::regclass and a.attnum > 0 and not a.attisdropped
             and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
         = array['approved_asset_id', 'created_at', 'day_notes', 'description', 'extracted_by_run_id', 'id', 'name', 'name_key',
                 'night_notes', 'origin', 'revision', 'story_id', 'updated_at', 'user_id'],
    'every location column is readable';
  assert (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = 'public.media_location_scenes'::regclass and a.attnum > 0 and not a.attisdropped
             and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
         = array['assigned_by', 'created_at', 'episode_id', 'episode_version_id', 'location_id', 'run_id', 'scene_number',
                 'source_location', 'source_time_of_day', 'story_id', 'updated_at', 'user_id'],
    'every mapping column is readable';

  foreach t in array array['public.media_locations', 'public.media_location_scenes'] loop
    assert not has_table_privilege('authenticated', t, 'SELECT'), t || ': no table-level select';
    assert not has_table_privilege('authenticated', t, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
      t || ': authenticated writes nothing';
    assert not has_any_column_privilege('authenticated', t, 'INSERT,UPDATE,REFERENCES'), t || ': no column writes';
    assert not has_any_column_privilege('anon', t, 'SELECT,INSERT,UPDATE,REFERENCES')
       and not has_table_privilege('anon', t, 'DELETE,TRUNCATE,TRIGGER'), t || ': anon has nothing';
    assert has_table_privilege('service_role', t, 'SELECT') and has_table_privilege('service_role', t, 'INSERT')
       and has_table_privilege('service_role', t, 'UPDATE') and has_table_privilege('service_role', t, 'DELETE'),
      t || ': service_role reads and writes';
    assert (select relrowsecurity from pg_class where oid = t::regclass), t || ': RLS on';
    assert (select count(*) from pg_policy p
             where p.polrelid = t::regclass and p.polname = 'Anonymous sessions have no access'
               and not p.polpermissive and p.polcmd = '*' and p.polroles = array['authenticated'::regrole::oid]
               and pg_get_expr(p.polqual, p.polrelid) = pg_get_expr(p.polwithcheck, p.polrelid)
               and pg_get_expr(p.polqual, p.polrelid) = (
                 select pg_get_expr(g.polqual, g.polrelid) from pg_policy g
                  where g.polrelid = 'public.profiles'::regclass and g.polname = 'Anonymous sessions have no access')) = 1,
      t || ': the identical anonymous guard';
    assert (select count(*) from pg_policy p
             where p.polrelid = t::regclass and p.polpermissive and p.polcmd = 'r'
               and p.polroles = array['authenticated'::regrole::oid]
               and pg_get_expr(p.polqual, p.polrelid) = (
                 select pg_get_expr(g.polqual, g.polrelid) from pg_policy g
                  where g.polrelid = 'public.visual_bible_runs'::regclass
                    and g.polname = 'Users can read their own visual bible runs')) = 1
       and (select count(*) from pg_policy p where p.polrelid = t::regclass) = 2,
      t || ': one owner read policy and the guard, nothing else';
  end loop;

  foreach f in array array['public.media_locations_guard()', 'public.media_location_scenes_guard()'] loop
    assert not has_function_privilege('authenticated', f, 'EXECUTE') and not has_function_privilege('anon', f, 'EXECUTE'),
      f || ' isn''t callable through the API';
  end loop;
  foreach f in array array[
    'public.media_apply_location_extraction(uuid, uuid, jsonb, jsonb, integer, text, integer, integer, integer)',
    'public.media_merge_locations(uuid, uuid, uuid, integer)'
  ] loop
    assert (select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = f::regprocedure),
      f || ' is SECURITY DEFINER with an empty search_path';
    assert has_function_privilege('service_role', f, 'EXECUTE'), f || ': service_role executes it';
    assert not has_function_privilege('authenticated', f, 'EXECUTE') and not has_function_privilege('anon', f, 'EXECUTE'),
      f || ': no API role executes it';
  end loop;
  raise notice 'PASS users may read their rows'' columns, write nothing; anon has nothing; the guards are identical; the RPCs are server-only';
end $$;

-- Alice as a signed-in user.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
declare
  alice uuid := pg_temp.v('alice');
  ball uuid := pg_temp.v('loc_ball');
  r record;
begin
  assert (select count(*) from public.media_locations) >= 6, 'Alice reads her locations';
  assert not exists (select 1 from public.media_locations where user_id <> alice), 'and nobody else''s';
  assert not exists (select 1 from public.media_locations where id = pg_temp.v('loc_bob')), 'not Bob''s';
  assert (select count(*) from public.media_location_scenes) >= 5, 'Alice reads her mappings';
  assert not exists (select 1 from public.media_location_scenes where user_id <> alice), 'and nobody else''s';
  select * into r from public.media_locations where id = ball;
  assert r.name = 'Ballroom' and r.revision = 1 and r.origin = 'user', 'the page reads a location (every column)';
  select * into r from public.media_location_scenes
   where episode_version_id = pg_temp.v('ev11') and scene_number = 3;
  assert r.location_id = pg_temp.v('loc_roof') and r.source_location = 'Rooftop' and r.source_time_of_day = 'dusk',
    'and a mapping with its snapshot';

  -- No writes at all, not even on her own rows.
  perform pg_temp.expect_error('Alice adds a location', format(
    'insert into public.media_locations (user_id, story_id, name) values (%L, %L, %L)', alice, pg_temp.v('s1'), 'Attic'),
    '42501');
  perform pg_temp.expect_error('Alice edits her location', format(
    $s$update public.media_locations set description = 'Mine' where id = %L$s$, ball), '42501');
  perform pg_temp.expect_error('Alice removes her location', format(
    'delete from public.media_locations where id = %L', ball), '42501');
  perform pg_temp.expect_error('Alice maps a scene', format(
    'insert into public.media_location_scenes (user_id, story_id, episode_id, episode_version_id, scene_number,
       source_location, source_time_of_day, location_id, assigned_by)
     values (%L, %L, %L, %L, 1, %L, %L, %L, %L)',
    alice, pg_temp.v('s1'), pg_temp.v('e12'), pg_temp.v('ev21'), 'Ballroom', 'night', ball, 'user'), '42501');
  perform pg_temp.expect_error('Alice moves a scene', format(
    'update public.media_location_scenes set location_id = %L where episode_version_id = %L',
    ball, pg_temp.v('ev11')), '42501');
  perform pg_temp.expect_error('Alice unmaps a scene', format(
    'delete from public.media_location_scenes where episode_version_id = %L', pg_temp.v('ev11')), '42501');
  perform pg_temp.expect_error('Alice applies an extraction', format(
    $s$select public.media_apply_location_extraction(%L, %L, '[]', '[]', 0, 'm', 0, 0, 0)$s$,
    alice, pg_temp.v('run_ok')), '42501');
  perform pg_temp.expect_error('Alice merges locations', format(
    'select public.media_merge_locations(%L, %L, %L, 1)', alice, pg_temp.v('loc_study'), ball), '42501');
  raise notice 'PASS owners read their own locations and mappings, write nothing and call no RPC';
end $$;

-- Bob reads only his own.
select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.media_locations) = 1, 'Bob reads one location';
  assert (select id from public.media_locations) = pg_temp.v('loc_bob'), 'his own';
  assert (select count(*) from public.media_location_scenes) = 1, 'and one mapping';
  assert (select location_id from public.media_location_scenes) = pg_temp.v('loc_bob'), 'his own';
  raise notice 'PASS other users see none of the locations or mappings';
end $$;

-- An anonymous session of Alice's user id reads nothing.
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": true}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.media_locations) = 0, 'an anonymous session reads none of its locations';
  assert (select count(*) from public.media_location_scenes) = 0, 'nor its mappings';
  raise notice 'PASS an anonymous session reads no locations or mappings';
end $$;
reset role;

set local role anon;
do $$
begin
  perform pg_temp.expect_error('anon reads locations', 'select id from public.media_locations', '42501');
  perform pg_temp.expect_error('anon reads mappings', 'select scene_number from public.media_location_scenes', '42501');
  raise notice 'PASS anon can''t read locations or mappings';
end $$;
reset role;


-- ------------------------------------------------- applying an extraction
-- Story 5: a saved "Ballroom", a hand-made "No location" for scene 2 of
-- episode 1, and a locations run that read both episodes' scripts.
set local role service_role;
do $$
declare
  ball uuid;
begin
  insert into public.media_locations (user_id, story_id, name, description, day_notes, night_notes)
  values (pg_temp.v('alice'), pg_temp.v('s5'), 'Ballroom', 'A gilded hall.', 'Sun on the parquet.', 'Chandeliers.')
  returning id into ball;
  perform pg_temp.setv('s5_ball', ball);
  perform pg_temp.map(pg_temp.v('ev51'), 2, null, 'user');
  perform pg_temp.setv('run5a', pg_temp.new_run(pg_temp.v('s5'), pg_temp.v('sv5'), jsonb_build_array(
    pg_temp.pin(1, pg_temp.v('e51'), pg_temp.v('ev51')), pg_temp.pin(2, pg_temp.v('e52'), pg_temp.v('ev52')))));
end $$;

-- Refusals: nothing is written, the run stays processing.
do $$
declare
  run uuid := pg_temp.v('run5a');
  ev51 uuid := pg_temp.v('ev51');
  ev52 uuid := pg_temp.v('ev52');
  ball uuid := pg_temp.v('s5_ball');
  good_new jsonb := jsonb_build_array(pg_temp.new_loc('Harbor'));
  good_scenes jsonb := jsonb_build_array(pg_temp.to_new(ev52, 2, 0));
  cast_run uuid;
  c record;
begin
  perform pg_temp.expect_error('a missing run', format('select pg_temp.apply(%L, %L, %L)', gen_random_uuid(), good_new,
    good_scenes), 'P0001', 'media_location_apply_run');
  perform pg_temp.expect_error('another user''s run', format('select pg_temp.apply(%L, %L, %L, 0, %L)', run, good_new,
    good_scenes, pg_temp.v('bob')), 'P0001', 'media_location_apply_run');
  cast_run := pg_temp.new_run(pg_temp.v('s2'), pg_temp.v('sv2'), '[]', 'cast_looks');
  perform pg_temp.expect_error('a look run', format($s$select pg_temp.apply(%L, '[]', '[]')$s$, cast_run),
    'P0001', 'media_location_apply_run');
  perform pg_temp.fail_run(cast_run);

  for c in
    select * from (values
      ('new locations: an object', '{}'::jsonb, good_scenes, 0),
      ('new locations: SQL null', null::jsonb, good_scenes, 0),
      ('scenes: JSON null', good_new, 'null'::jsonb, 0),
      ('scenes: an object', good_new, '{}'::jsonb, 0),
      ('21 new locations', (select jsonb_agg(pg_temp.new_loc('Place ' || g)) from generate_series(1, 21) g), good_scenes, 0),
      ('241 scenes', good_new, (select jsonb_agg(pg_temp.to_new(ev52, 2, 0)) from generate_series(1, 241) g), 0),
      ('negative unplaced', good_new, good_scenes, -1),
      ('unplaced above 240', good_new, good_scenes, 241),
      -- Mapped and unplaced scenes together are at most a story's 240 (the
      -- stored result's counts must fit the service's result schema).
      ('unplaced and scenes above 240 together', good_new, good_scenes, 240),
      ('a new location not an object', '["Harbor"]'::jsonb, good_scenes, 0),
      ('a new location without a description', jsonb_build_array(pg_temp.new_loc('Harbor') - 'description'), good_scenes, 0),
      ('a new location''s name a number', jsonb_build_array(jsonb_set(pg_temp.new_loc('Harbor'), '{name}', '5')),
       good_scenes, 0),
      ('a new location''s night notes null', jsonb_build_array(jsonb_set(pg_temp.new_loc('Harbor'), '{nightNotes}', 'null')),
       good_scenes, 0),
      ('a scene not an object', good_new, '[1]'::jsonb, 0),
      ('a scene with both targets', good_new,
       jsonb_build_array(pg_temp.to_new(ev52, 2, 0) || jsonb_build_object('locationId', ball)), 0),
      ('a scene without a target', good_new, jsonb_build_array(pg_temp.to_new(ev52, 2, 0) - 'newLocationIndex'), 0),
      ('a scene number as a string', good_new,
       jsonb_build_array(jsonb_set(pg_temp.to_new(ev52, 2, 0), '{sceneNumber}', '"2"')), 0),
      ('scene number 0', good_new, jsonb_build_array(pg_temp.to_new(ev52, 0, 0)), 0),
      ('scene number 13', good_new, jsonb_build_array(pg_temp.to_new(ev52, 13, 0)), 0),
      ('scene number 1.5', good_new, jsonb_build_array(jsonb_set(pg_temp.to_new(ev52, 2, 0), '{sceneNumber}', '1.5')), 0),
      ('an index past the new locations', good_new, jsonb_build_array(pg_temp.to_new(ev52, 2, 1)), 0),
      ('a negative index', good_new, jsonb_build_array(pg_temp.to_new(ev52, 2, -1)), 0),
      ('a fractional index', good_new,
       jsonb_build_array(jsonb_set(pg_temp.to_new(ev52, 2, 0), '{newLocationIndex}', '0.5')), 0),
      ('an index as a string', good_new,
       jsonb_build_array(jsonb_set(pg_temp.to_new(ev52, 2, 0), '{newLocationIndex}', '"0"')), 0),
      ('a location id that is no uuid', good_new,
       jsonb_build_array(jsonb_set(pg_temp.to_saved(ev52, 2, ball), '{locationId}', '"x"')), 0),
      ('a version id that is no uuid', good_new,
       jsonb_build_array(jsonb_set(pg_temp.to_new(ev52, 2, 0), '{episodeVersionId}', '"x"')), 0),
      ('a version the run didn''t read', good_new, jsonb_build_array(pg_temp.to_new(pg_temp.v('ev53'), 2, 0)), 0),
      ('another story''s version', good_new, jsonb_build_array(pg_temp.to_new(pg_temp.v('ev31'), 1, 0)), 0),
      ('the same scene twice', good_new,
       jsonb_build_array(pg_temp.to_new(ev52, 2, 0), pg_temp.to_saved(ev52, 2, ball)), 0),
      ('another story''s location', good_new, jsonb_build_array(pg_temp.to_saved(ev52, 2, pg_temp.v('loc_s2'))), 0),
      ('another user''s location', good_new, jsonb_build_array(pg_temp.to_saved(ev52, 2, pg_temp.v('loc_bob'))), 0)
    ) t (label, new_locations, scenes, unplaced)
  loop
    perform pg_temp.expect_error(c.label, format('select pg_temp.apply(%L, %L, %L, %s)', run, c.new_locations, c.scenes,
      c.unplaced), 'P0001', 'media_location_apply_input');
  end loop;

  -- Any error rolls the whole call back: a scene its version lacks (the guard)…
  perform pg_temp.expect_error('a scene the version lacks', format('select pg_temp.apply(%L, %L, %L)', run, good_new,
    jsonb_build_array(pg_temp.to_new(ev52, 2, 0), pg_temp.to_new(ev51, 9, 0))), 'P0001', 'media_location_scene_scene');
  -- …or text the table refuses (a content rejection).
  perform pg_temp.expect_error('an 81-character name', format('select pg_temp.apply(%L, %L, %L)', run,
    jsonb_build_array(pg_temp.new_loc('Harbor'), pg_temp.new_loc(repeat('n', 81))),
    jsonb_build_array(pg_temp.to_new(ev52, 2, 0), pg_temp.to_new(ev52, 3, 1))), '23514', null, 'media_locations_name_check');
  perform pg_temp.expect_error('an 801-character description', format('select pg_temp.apply(%L, %L, %L)', run,
    jsonb_build_array(pg_temp.new_loc('Harbor', repeat('d', 801))), good_scenes), '23514', null,
    'media_locations_description_check');

  assert pg_temp.locations_of(pg_temp.v('s5')) = 1, 'no location was added';
  assert pg_temp.rows_of(pg_temp.v('s5')) = 1, 'no scene was mapped';
  assert (select status from public.visual_bible_runs where id = run) = 'processing', 'the run is still processing';
  raise notice 'PASS an extraction is refused for another user''s or kind''s run and for malformed input; any error writes nothing';
end $$;

-- Applying: new locations, an existing name reused unchanged, a row written
-- meanwhile kept, the run completed — and a retry only replays.
do $$
declare
  run uuid := pg_temp.v('run5a');
  s5 uuid := pg_temp.v('s5');
  ev51 uuid := pg_temp.v('ev51');
  ev52 uuid := pg_temp.v('ev52');
  ball uuid := pg_temp.v('s5_ball');
  study uuid;
  living uuid;
  harbor uuid;
  expected jsonb;
  outcome jsonb;
  replay jsonb;
  r record;
begin
  outcome := pg_temp.apply(run,
    jsonb_build_array(
      pg_temp.new_loc('Su Villa · Study', 'A dark wood study.', 'Sun through the blinds.', 'A desk lamp.'),
      pg_temp.new_loc('Su Villa · Living Room', 'A wide sofa.'),
      pg_temp.new_loc(' BALLROOM ', 'Never stored.', 'x', 'y'),
      pg_temp.new_loc('Harbor', 'Fishing boats.', 'Mist.', 'Lanterns.')),
    jsonb_build_array(
      pg_temp.to_saved(ev51, 1, ball),
      pg_temp.to_new(ev51, 2, 0),
      pg_temp.to_new(ev51, 3, 1),
      pg_temp.to_new(ev52, 1, 2),
      pg_temp.to_new(ev52, 2, 3)),
    3);
  select id into study from public.media_locations where story_id = s5 and name = 'Su Villa · Study';
  select id into living from public.media_locations where story_id = s5 and name = 'Su Villa · Living Room';
  select id into harbor from public.media_locations where story_id = s5 and name = 'Harbor';
  assert study is not null and living is not null and harbor is not null, 'the three new locations exist';
  expected := jsonb_build_object(
    'newLocations', jsonb_build_array(
      jsonb_build_object('id', study, 'name', 'Su Villa · Study'),
      jsonb_build_object('id', living, 'name', 'Su Villa · Living Room'),
      jsonb_build_object('id', harbor, 'name', 'Harbor')),
    'mappedScenes', 4, 'unplacedScenes', 3, 'keptScenes', 1);
  assert outcome = jsonb_build_object('replayed', false, 'result', expected,
                                      'locationIds', jsonb_build_array(study, living, ball, harbor),
                                      'createdLocations', 3, 'rowsInserted', 4, 'rowsKept', 1, 'rowsDropped', 0),
    format('the summary, got %s', outcome);

  -- The new locations: extracted by this run, as drafted.
  select * into r from public.media_locations where id = study;
  assert r.origin = 'extracted' and r.extracted_by_run_id = run and r.revision = 1 and r.name_key = 'su villa · study'
         and r.description = 'A dark wood study.' and r.day_notes = 'Sun through the blinds.' and r.night_notes = 'A desk lamp.',
    'a new location as drafted';
  assert pg_temp.locations_of(s5) = 4, 'three created, none for the name the story had';
  -- The saved location's text is never changed.
  select * into r from public.media_locations where id = ball;
  assert r.name = 'Ballroom' and r.description = 'A gilded hall.' and r.day_notes = 'Sun on the parquet.'
         and r.night_notes = 'Chandeliers.' and r.revision = 1 and r.origin = 'user' and r.extracted_by_run_id is null,
    'the saved Ballroom is untouched';

  -- The mappings: the extraction's, with the version's snapshot; the hand-made one kept.
  select * into r from public.media_location_scenes where episode_version_id = ev51 and scene_number = 1;
  assert r.location_id = ball and r.assigned_by = 'ai' and r.run_id = run and r.source_location = 'Ballroom'
         and r.source_time_of_day = 'night' and r.episode_id = pg_temp.v('e51') and r.story_id = s5,
    'scene 1 → the saved Ballroom';
  select * into r from public.media_location_scenes where episode_version_id = ev51 and scene_number = 2;
  assert r.location_id is null and r.assigned_by = 'user' and r.run_id is null, 'the hand-made "No location" wins';
  assert (select location_id = living and assigned_by = 'ai' from public.media_location_scenes
           where episode_version_id = ev51 and scene_number = 3), 'scene 3 → the new living room';
  select * into r from public.media_location_scenes where episode_version_id = ev52 and scene_number = 1;
  assert r.location_id = ball and r.source_location = 'Banquet Hall' and r.source_time_of_day = 'night'
         and r.episode_id = pg_temp.v('e52'), 'the banquet hall → the Ballroom (the reused name)';
  assert (select location_id = harbor from public.media_location_scenes where episode_version_id = ev52 and scene_number = 2),
    'the harbor → the new Harbor';
  assert not exists (select 1 from public.media_location_scenes where episode_version_id = ev51 and scene_number = 4),
    'an unplaced scene stays unmapped';
  assert pg_temp.rows_of(s5) = 5, 'four inserted, one kept';

  -- The run is completed with the result and its telemetry.
  select * into r from public.visual_bible_runs where id = run;
  assert r.status = 'completed' and r.result = expected and r.model = 'fake-model-2' and r.input_tokens = 100
         and r.output_tokens = 200 and r.latency_ms = 1234 and r.completed_at is not null and r.error_code is null
         and not r.credits_refunded, 'the run is completed with its result';

  -- Idempotent by run id: a retry (whatever it carries) replays the stored result.
  replay := pg_temp.apply(run, jsonb_build_array(pg_temp.new_loc('Elsewhere')),
                          jsonb_build_array(pg_temp.to_new(ev51, 4, 0)), 0);
  assert replay = jsonb_build_object('replayed', true, 'result', expected), format('a replay, got %s', replay);
  assert pg_temp.locations_of(s5) = 4 and pg_temp.rows_of(s5) = 5, 'a replay writes nothing';
  -- Never to another user.
  perform pg_temp.expect_error('another user''s replay', format($s$select pg_temp.apply(%L, '[]', '[]', 0, %L)$s$,
    run, pg_temp.v('bob')), 'P0001', 'media_location_apply_run');
  perform pg_temp.setv('s5_study', study);
  perform pg_temp.setv('s5_harbor', harbor);
  raise notice 'PASS an extraction adds its locations and mappings, never changes saved text, keeps rows written meanwhile, completes the run and replays';
end $$;

-- A failed run, a location removed meanwhile, and the cap.
do $$
declare
  alice uuid := pg_temp.v('alice');
  s5 uuid := pg_temp.v('s5');
  sv5 uuid := pg_temp.v('sv5');
  ev51 uuid := pg_temp.v('ev51');
  ev52 uuid := pg_temp.v('ev52');
  pins jsonb := jsonb_build_array(pg_temp.pin(1, pg_temp.v('e51'), ev51), pg_temp.pin(2, pg_temp.v('e52'), ev52));
  run uuid;
  gone uuid;
  outcome jsonb;
begin
  -- A run settled meanwhile (e.g. by the sweep) is refused.
  run := pg_temp.new_run(s5, sv5, pins);
  update public.visual_bible_runs set status = 'failed', error_code = 'INTERRUPTED' where id = run;
  perform pg_temp.expect_error('a failed run', format('select pg_temp.apply(%L, %L, %L)', run,
    jsonb_build_array(pg_temp.new_loc('Pier')), jsonb_build_array(pg_temp.to_new(ev52, 3, 0))),
    'P0001', 'media_location_apply_settled');
  update public.visual_bible_runs set credits_refunded = true where id = run;
  perform pg_temp.expect_error('a refunded run', format($s$select pg_temp.apply(%L, '[]', '[]')$s$, run),
    'P0001', 'media_location_apply_settled');

  -- A saved location removed meanwhile: its scenes stay unmapped (dropped, and unplaced in the result).
  run := pg_temp.new_run(s5, sv5, pins);
  insert into public.media_locations (user_id, story_id, name) values (alice, s5, 'Temp') returning id into gone;
  delete from public.media_locations where id = gone;
  outcome := pg_temp.apply(run, '[]', jsonb_build_array(pg_temp.to_saved(ev51, 4, gone)), 0);
  assert outcome = jsonb_build_object('replayed', false,
                                      'result', jsonb_build_object('newLocations', '[]'::jsonb, 'mappedScenes', 0,
                                                                   'unplacedScenes', 1, 'keptScenes', 0),
                                      'locationIds', '[]'::jsonb, 'createdLocations', 0, 'rowsInserted', 0,
                                      'rowsKept', 0, 'rowsDropped', 1), format('dropped, got %s', outcome);
  assert not exists (select 1 from public.media_location_scenes where episode_version_id = ev51 and scene_number = 4),
    'its scene stays unmapped';
  assert (select status from public.visual_bible_runs where id = run) = 'completed', 'the run completes';

  -- The cap: new locations that don't fit refuse the whole call (the run stays processing, a retry may fit).
  insert into public.media_locations (user_id, story_id, name)
  select alice, s5, 'Filler ' || g from generate_series(1, 35) g;
  assert pg_temp.locations_of(s5) = 39;
  run := pg_temp.new_run(s5, sv5, pins);
  perform pg_temp.expect_error('two new at 39', format('select pg_temp.apply(%L, %L, %L)', run,
    jsonb_build_array(pg_temp.new_loc('Pier'), pg_temp.new_loc('Market')),
    jsonb_build_array(pg_temp.to_new(ev52, 3, 0), pg_temp.to_new(ev52, 4, 1))), 'P0001', 'media_location_limit');
  assert pg_temp.locations_of(s5) = 39 and pg_temp.rows_of(s5) = 5, 'nothing was written';
  assert (select status from public.visual_bible_runs where id = run) = 'processing', 'the run is still processing';
  outcome := pg_temp.apply(run, jsonb_build_array(pg_temp.new_loc('Pier')), jsonb_build_array(pg_temp.to_new(ev52, 3, 0)), 1);
  assert (outcome ->> 'createdLocations')::int = 1 and (outcome ->> 'rowsInserted')::int = 1, 'one new fits';
  assert pg_temp.locations_of(s5) = 40;

  -- At 40, a name the story has is still reused (nothing is created).
  run := pg_temp.new_run(s5, sv5, pins);
  outcome := pg_temp.apply(run, jsonb_build_array(pg_temp.new_loc('harbor', 'Ignored.')),
                           jsonb_build_array(pg_temp.to_new(ev52, 4, 0)), 0);
  assert outcome = jsonb_build_object('replayed', false,
                                      'result', jsonb_build_object('newLocations', '[]'::jsonb, 'mappedScenes', 1,
                                                                   'unplacedScenes', 0, 'keptScenes', 0),
                                      'locationIds', jsonb_build_array(pg_temp.v('s5_harbor')), 'createdLocations', 0,
                                      'rowsInserted', 1, 'rowsKept', 0, 'rowsDropped', 0), format('at 40, got %s', outcome);
  assert (select description from public.media_locations where id = pg_temp.v('s5_harbor')) = 'Fishing boats.',
    'its text is unchanged';
  assert pg_temp.locations_of(s5) = 40, 'still 40';

  -- Mapped and unplaced scenes together may reach a story's 240 exactly.
  run := pg_temp.new_run(s5, sv5, pins);
  outcome := pg_temp.apply(run, '[]', jsonb_build_array(pg_temp.to_saved(ev51, 4, pg_temp.v('s5_harbor'))), 239);
  assert outcome -> 'result' = jsonb_build_object('newLocations', '[]'::jsonb, 'mappedScenes', 1, 'unplacedScenes', 239,
                                                  'keptScenes', 0), format('240 together, got %s', outcome);
  raise notice 'PASS a settled run is refused; a location removed meanwhile leaves its scenes unmapped; new locations past 40 refuse the call whole';
end $$;


-- ----------------------------------------------------------------- merging
-- Story 6: A (revision 2) with rows in two versions (an extraction's, the
-- user's, a carry-over's), B with one, and a "No location" row.
do $$
declare
  alice uuid := pg_temp.v('alice');
  s6 uuid := pg_temp.v('s6');
  ev61 uuid := pg_temp.v('ev61');
  ev62 uuid := pg_temp.v('ev62');
  a uuid;
  b uuid;
  c uuid;
  lo uuid;
  hi uuid;
  run uuid;
  outcome jsonb;
  r record;
begin
  insert into public.media_locations (user_id, story_id, name) values (alice, s6, 'Hall A') returning id into a;
  update public.media_locations set description = 'Marble.' where id = a;
  insert into public.media_locations (user_id, story_id, name, description) values (alice, s6, 'Hall B', 'Oak.')
  returning id into b;
  run := pg_temp.new_run(s6, pg_temp.v('sv6'), jsonb_build_array(pg_temp.pin(1, pg_temp.v('e61'), ev61)));
  perform pg_temp.map(ev61, 1, a, 'ai', run);
  perform pg_temp.map(ev61, 3, a, 'user');
  perform pg_temp.map(ev62, 1, a, 'carried');
  perform pg_temp.map(ev61, 2, b, 'user');
  perform pg_temp.map(ev62, 3, null, 'user');
  update public.visual_bible_runs
     set status = 'completed', result = '{"newLocations": [], "mappedScenes": 1, "unplacedScenes": 0, "keptScenes": 0}'
   where id = run;
  perform pg_temp.setv('s6_b', b);
  perform pg_temp.setv('run6', run);

  -- Refusals change nothing.
  perform pg_temp.expect_error('a stale revision', format('select public.media_merge_locations(%L, %L, %L, 1)', alice, a, b),
    'P0001', 'media_location_changed');
  perform pg_temp.expect_error('a newer revision', format('select public.media_merge_locations(%L, %L, %L, 3)', alice, a, b),
    'P0001', 'media_location_changed');
  perform pg_temp.expect_error('as another user', format('select public.media_merge_locations(%L, %L, %L, 2)',
    pg_temp.v('bob'), a, b), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('into another story''s location', format('select public.media_merge_locations(%L, %L, %L, 2)',
    alice, a, pg_temp.v('loc_s2')), 'P0001', 'media_location_merge_story');
  perform pg_temp.expect_error('into another user''s location', format('select public.media_merge_locations(%L, %L, %L, 2)',
    alice, a, pg_temp.v('loc_bob')), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('another user''s location into hers', format(
    'select public.media_merge_locations(%L, %L, %L, 1)', alice, pg_temp.v('loc_bob'), b), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('into a missing location', format('select public.media_merge_locations(%L, %L, %L, 2)',
    alice, a, gen_random_uuid()), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('a missing location', format('select public.media_merge_locations(%L, %L, %L, 1)',
    alice, gen_random_uuid(), b), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('into itself', format('select public.media_merge_locations(%L, %L, %L, 2)', alice, a, a),
    'P0001', 'media_location_merge_input');
  perform pg_temp.expect_error('no revision', format('select public.media_merge_locations(%L, %L, %L, null)', alice, a, b),
    'P0001', 'media_location_merge_input');
  assert (select count(*) from public.media_location_scenes where location_id = a) = 3
     and (select count(*) from public.media_location_scenes where location_id = b) = 1
     and exists (select 1 from public.media_locations where id = a), 'nothing changed';

  outcome := public.media_merge_locations(alice, a, b, 2);
  assert outcome = jsonb_build_object('sourceId', a, 'targetId', b, 'movedScenes', 3), format('merged, got %s', outcome);
  assert not exists (select 1 from public.media_locations where id = a), 'A is gone';
  select * into r from public.media_location_scenes where episode_version_id = ev61 and scene_number = 1;
  assert r.location_id = b and r.assigned_by = 'ai' and r.run_id = run, 'an extraction''s row moves, still the extraction''s';
  assert (select location_id = b and assigned_by = 'user' from public.media_location_scenes
           where episode_version_id = ev61 and scene_number = 3), 'the user''s row moves, still the user''s';
  assert (select location_id = b and assigned_by = 'carried' from public.media_location_scenes
           where episode_version_id = ev62 and scene_number = 1), 'an older version''s carried row moves too';
  assert (select location_id = b from public.media_location_scenes where episode_version_id = ev61 and scene_number = 2),
    'B''s own row stays';
  assert (select location_id is null from public.media_location_scenes where episode_version_id = ev62 and scene_number = 3),
    '"No location" stays';
  select * into r from public.media_locations where id = b;
  assert r.name = 'Hall B' and r.description = 'Oak.' and r.revision = 1, 'B''s name, text and revision don''t change';

  -- A location without rows merges too.
  insert into public.media_locations (user_id, story_id, name) values (alice, s6, 'Hall C') returning id into c;
  outcome := public.media_merge_locations(alice, c, b, 1);
  assert outcome ->> 'movedScenes' = '0' and not exists (select 1 from public.media_locations where id = c),
    'an empty location merges';

  -- Both lock orders (the two rows are locked in id order): a source below its target, and above it.
  insert into public.media_locations (id, user_id, story_id, name)
  values ('00000000-0000-4000-8000-0000000d0001', alice, s6, 'Hall Low') returning id into lo;
  insert into public.media_locations (id, user_id, story_id, name)
  values ('ffffffff-ffff-4fff-bfff-fffffffd0002', alice, s6, 'Hall High') returning id into hi;
  perform pg_temp.map(ev62, 2, lo, 'user');
  outcome := public.media_merge_locations(alice, lo, hi, 1);
  assert outcome = jsonb_build_object('sourceId', lo, 'targetId', hi, 'movedScenes', 1), format('low into high, got %s', outcome);
  assert (select location_id = hi and assigned_by = 'user' from public.media_location_scenes
           where episode_version_id = ev62 and scene_number = 2), 'the row moved up';
  perform pg_temp.expect_error('a missing target above', format('select public.media_merge_locations(%L, %L, %L, 1)',
    alice, hi, 'ffffffff-ffff-4fff-bfff-ffffffffffff'), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('a missing target below', format('select public.media_merge_locations(%L, %L, %L, 1)',
    alice, hi, '00000000-0000-4000-8000-000000000000'), 'P0001', 'media_location_not_found');
  perform pg_temp.expect_error('a missing source below', format('select public.media_merge_locations(%L, %L, %L, 1)',
    alice, '00000000-0000-4000-8000-000000000000', hi), 'P0001', 'media_location_not_found');
  insert into public.media_locations (id, user_id, story_id, name)
  values ('00000000-0000-4000-8000-0000000d0003', alice, s6, 'Hall Low 2') returning id into lo;
  perform pg_temp.expect_error('a stale source above its target', format('select public.media_merge_locations(%L, %L, %L, 2)',
    alice, hi, lo), 'P0001', 'media_location_changed');
  perform pg_temp.expect_error('above, into another story''s location', format(
    'select public.media_merge_locations(%L, %L, %L, 1)', alice, hi, pg_temp.v('loc_s2')), 'P0001', 'media_location_merge_story');
  outcome := public.media_merge_locations(alice, hi, lo, 1);
  assert outcome = jsonb_build_object('sourceId', hi, 'targetId', lo, 'movedScenes', 1), format('high into low, got %s', outcome);
  assert (select location_id = lo from public.media_location_scenes where episode_version_id = ev62 and scene_number = 2),
    'the row moved down';
  assert not exists (select 1 from public.media_locations where id = hi), 'the high source is gone';
  delete from public.media_locations where id = lo;
  assert not exists (select 1 from public.media_location_scenes where episode_version_id = ev62 and scene_number = 2),
    'its row went with it';
  raise notice 'PASS a merge repoints every version''s rows (keeping who assigned them) and deletes the source; refusals change nothing';
end $$;
reset role;


-- ---------------------------------------------------------- ops coverage
do $$
declare
  v uuid;
  r record;
begin
  set local role service_role;
  v := pg_temp.new_run(pg_temp.v('s2'), pg_temp.v('sv2'));
  update public.visual_bible_runs set status = 'failed', error_code = 'GENERATION_FAILED' where id = v;
  reset role;
  select * into r from public.ops_unsettled_runs where run_id = v;
  assert r.tool = 'visual_bible' and r.kind = 'locations' and r.problem = 'refund_pending'
         and r.credit_reference = 'visual_bible:' || v::text and r.credits_charged = 10,
    'ops_unsettled_runs lists a locations run';
  select * into r from public.ops_unsettled_users(now()) where user_id = pg_temp.v('alice');
  assert r.visual_bible >= 1, 'ops_unsettled_users counts it for the sweep';
  assert exists (select 1 from public.ops_ai_failures_daily
                  where tool = 'visual_bible' and error_code = 'GENERATION_FAILED'
                    and day = (now() at time zone 'utc')::date and failures >= 1),
    'ops_ai_failures_daily counts it';
  raise notice 'PASS the ops objects list a locations run like the other kinds';
end $$;


-- ----------------------------------------------------------------- cascades
do $$
declare
  alice uuid := pg_temp.v('alice');
  n bigint;
  r record;
begin
  -- Removing a location removes its rows in every version (its scenes are unmapped again).
  delete from public.media_locations where id = pg_temp.v('s6_b');
  assert not exists (select 1 from public.media_location_scenes where location_id = pg_temp.v('s6_b')),
    'its rows go, in every version';
  assert pg_temp.rows_of(pg_temp.v('s6')) = 1, 'the "No location" row stays';

  -- Deleting a run keeps what it made; the pointers are cleared.
  delete from public.visual_bible_runs where id = pg_temp.v('run5a');
  select * into r from public.media_locations where id = pg_temp.v('s5_study');
  assert r.extracted_by_run_id is null and r.origin = 'extracted' and r.revision = 1, 'its locations stay';
  select * into r from public.media_location_scenes where episode_version_id = pg_temp.v('ev51') and scene_number = 1;
  assert r.run_id is null and r.assigned_by = 'ai' and r.location_id = pg_temp.v('s5_ball'), 'its mappings stay';

  -- Deleting a script version removes its rows, not the episode's others.
  select count(*) into n from public.media_location_scenes where episode_version_id = pg_temp.v('ev51');
  assert n >= 3;
  delete from public.episode_versions where id = pg_temp.v('ev52');
  assert not exists (select 1 from public.media_location_scenes where episode_version_id = pg_temp.v('ev52')),
    'a deleted version''s rows go';
  assert (select count(*) from public.media_location_scenes where episode_version_id = pg_temp.v('ev51')) = n,
    'other versions'' rows stay';
  assert pg_temp.locations_of(pg_temp.v('s5')) = 40, 'the locations stay';

  -- Deleting an episode removes its rows.
  delete from public.episodes where id = pg_temp.v('e11');
  assert not exists (select 1 from public.media_location_scenes where episode_id = pg_temp.v('e11')),
    'a deleted episode''s rows go';
  assert exists (select 1 from public.media_locations where id = pg_temp.v('loc_ball')), 'the story''s locations stay';

  -- Deleting a story removes its locations and rows (only its own).
  select count(*) into n from public.media_locations where story_id <> pg_temp.v('s3');
  delete from public.stories where id = pg_temp.v('s3');
  assert pg_temp.locations_of(pg_temp.v('s3')) = 0 and pg_temp.rows_of(pg_temp.v('s3')) = 0,
    'a deleted story''s locations and rows go';
  assert (select count(*) from public.media_locations) = n, 'other locations stay';

  -- Deleting an account removes everything of it.
  delete from auth.users where id = pg_temp.v('carol');
  assert not exists (select 1 from public.media_locations where user_id = pg_temp.v('carol'))
     and not exists (select 1 from public.media_location_scenes where user_id = pg_temp.v('carol')),
    'a deleted account''s locations and rows go';
  delete from auth.users where id = alice;
  assert not exists (select 1 from public.media_locations where user_id = alice)
     and not exists (select 1 from public.media_location_scenes where user_id = alice),
    'all of Alice''s go with her account';
  assert (select count(*) from public.media_locations) = 1 and (select count(*) from public.media_location_scenes) = 1,
    'Bob''s stay';
  raise notice 'PASS removing a location, a script version, an episode, a story or the account removes its rows; deleting a run keeps them';
end $$;

rollback;
