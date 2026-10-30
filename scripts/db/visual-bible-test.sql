-- Visual bible schema tests (supabase/migrations/20261013183208_visual_bible_runs.sql,
-- review item R-15 phase 1: character looks):
--   * insert: a run starts processing (no result, error, refund or completion
--     a writer passes), pins a completed version of its own story (hint
--     visual_bible_run_story_version), belongs to the story's owner
--   * integrity checks: kinds (cast_looks, character_look and, since phase 2
--     (20261018220708_media_locations.sql), locations), target ⇔
--     character_look and its bounds, direction, the episode-versions pin
--     (shape, ≤ 20 entries, size), versions, telemetry bounds
--   * the request id is unique per user, and a retried claim (ON CONFLICT on
--     the request key) inserts nothing — even while that run is processing
--   * one processing run per story, all kinds together
--     (visual_bible_runs_one_processing_idx); other stories and settled runs
--     don't count
--   * lifecycle (the guard; P0001 hints, never check_violation): processing →
--     completed | failed only; completing needs a result and an unrefunded
--     run, clears the error and stamps completed_at; failing clears the
--     result and stamps completed_at; a completed run never changes; a failed
--     run changes only its refund flag, false → true; owner, story, request,
--     kind, target, the pinned versions, direction and created_at never change
--   * result size: the largest result the profile limits allow fits; above
--     64 KB is refused
--   * access: owners read their own runs — only the listed columns — nobody
--     else's; no user writes; anon has nothing; an anonymous session reads
--     nothing; the byte-identical anonymous guard; service_role reads and
--     writes
--   * deletion: an unstarted run can be deleted (the services' deleteUnstarted);
--     deleting the story, the pinned story version or the account removes runs
-- The ops objects that list these runs (ops_unsettled_users, ops_unsettled_runs,
-- ops_ai_failures_daily) are tested in scripts/db/ops-test.sql. Runs in a
-- rolled-back transaction.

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

-- A new processing run (as the caller), returning its id.
create function pg_temp.new_run(
  p_story uuid, p_version uuid, p_kind text default 'cast_looks', p_target text default null,
  p_user uuid default 'a1a1a1a1-0000-4000-8000-000000000001'
)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into public.visual_bible_runs
    (user_id, story_id, request_id, kind, target_name_key, story_version_id, credits_charged, provider, model,
     prompt_version, schema_version)
  values (p_user, p_story, gen_random_uuid(), p_kind, p_target, p_version,
          case when p_kind = 'cast_looks' then 10 else 3 end, 'fake', 'fake-model',
          case when p_kind = 'cast_looks' then 'cast-looks-v1' else 'character-look-v1' end,
          case when p_kind = 'cast_looks' then 'cast-looks-v1' else 'character-look-v1' end)
  returning id into v_id;
  return v_id;
end;
$$;

-- Inserts one of Alice's runs on story 1 (pinned to its current version) with
-- the given extra columns and SQL values; returns its id.
create function pg_temp.insert_with(p_cols text, p_vals text)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  execute format(
    'insert into public.visual_bible_runs (user_id, story_id, request_id, story_version_id, prompt_version, '
    || 'schema_version, %s) values (%L, %L, gen_random_uuid(), %L, %L, %L, %s) returning id',
    p_cols, 'a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1',
    'a0000000-0000-4000-8000-0000000051a2', 'cast-looks-v1', 'cast-looks-v1', p_vals)
  into v_id;
  return v_id;
end;
$$;

-- A stored result of the service's shape for `n` characters (name keys
-- "character 1"…), each field filled with `len` copies of `ch`.
create function pg_temp.look_result(n integer, len integer default 20, ch text default 'x', name_len integer default 11)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'characters', coalesce((
      select jsonb_agg(jsonb_build_object(
        'nameKey', left(repeat(ch, name_len - 2) || ' ' || g, name_len),
        'name', left(repeat(ch, name_len - 2) || ' ' || g, name_len),
        'appearance', repeat(ch, len),
        'wardrobe', repeat(ch, least(len, 400)),
        'consistentTraits', repeat(ch, least(len, 400))
      ) order by g)
      from generate_series(1, n) g
    ), '[]'::jsonb),
    'skipped', '[]'::jsonb
  );
$$;

-- The episode-versions pin with `n` valid entries.
create function pg_temp.episode_pin(n integer)
returns jsonb
language sql
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'episodeNumber', g,
           'episodeId', gen_random_uuid(),
           'episodeVersionId', gen_random_uuid()
         ) order by g), '[]'::jsonb)
    from generate_series(1, n) g;
$$;

grant execute on function pg_temp.expect_error(text, text, text, text, text) to authenticated, anon, service_role;
grant execute on function pg_temp.new_run(uuid, uuid, text, text, uuid) to service_role;
grant execute on function pg_temp.insert_with(text, text) to service_role;
grant execute on function pg_temp.look_result(integer, integer, text, integer) to service_role;
grant execute on function pg_temp.episode_pin(integer) to service_role;


-- ------------------------------------------------------------------ fixtures
-- Alice: story 1 (versions 1 and 2 completed; 2 is current), story 2 (version
-- 3 completed, version 4 still processing), story 3 (for deletion). Bob and
-- Carol: one story each with a completed version.
insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test'),
  ('c3c3c3c3-0000-4000-8000-000000000003', 'carol@example.test');

insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story', repeat('p', 30), 5, 60),
  ('a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story Two', repeat('p', 30), 5, 60),
  ('a0000000-0000-4000-8000-0000000005a3', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Alice Story Three', repeat('p', 30), 5, 60),
  ('b0000000-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(),
   'Bob Story', repeat('b', 30), 5, 60),
  ('c0000000-0000-4000-8000-0000000005c1', 'c3c3c3c3-0000-4000-8000-000000000003', gen_random_uuid(),
   'Carol Story', repeat('c', 30), 5, 60);

insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
values
  ('a0000000-0000-4000-8000-0000000051a1', 'a0000000-0000-4000-8000-0000000005a1',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('a0000000-0000-4000-8000-0000000051a3', 'a0000000-0000-4000-8000-0000000005a2',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('a0000000-0000-4000-8000-0000000051a5', 'a0000000-0000-4000-8000-0000000005a3',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('b0000000-0000-4000-8000-0000000051b1', 'b0000000-0000-4000-8000-0000000005b1',
   'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('c0000000-0000-4000-8000-0000000051c1', 'c0000000-0000-4000-8000-0000000005c1',
   'c3c3c3c3-0000-4000-8000-000000000003', gen_random_uuid(), 'story', '{}', 'v1', 'v1');
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
 where status = 'processing';
-- Story 1's second version (current), and story 2's version still processing.
insert into public.story_versions (id, story_id, user_id, request_id, kind, base_version_id, brief, prompt_version,
                                   schema_version)
values
  ('a0000000-0000-4000-8000-0000000051a2', 'a0000000-0000-4000-8000-0000000005a1',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', 'a0000000-0000-4000-8000-0000000051a1',
   '{}', 'v1', 'v1');
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
 where id = 'a0000000-0000-4000-8000-0000000051a2';
insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
values ('a0000000-0000-4000-8000-0000000051a4', 'a0000000-0000-4000-8000-0000000005a2',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'outline', '{}', 'v1', 'v1');

do $$
begin
  assert (select current_version_id from public.stories where id = 'a0000000-0000-4000-8000-0000000005a1')
         = 'a0000000-0000-4000-8000-0000000051a2', 'fixture: story 1''s current version is its second';
  assert (select status from public.story_versions where id = 'a0000000-0000-4000-8000-0000000051a4') = 'processing',
    'fixture: story 2 has a version still processing';
  raise notice 'PASS fixtures: stories with completed and processing versions';
end $$;

-- Trusted server code runs as service_role.
set local role service_role;


-- ---------------------------------------------------------------- insert
do $$
declare
  v uuid;
  r record;
begin
  -- Whatever a writer passes, a run starts processing with nothing settled.
  insert into public.visual_bible_runs
    (user_id, story_id, request_id, kind, story_version_id, status, result, error_code, credits_refunded,
     completed_at, prompt_version, schema_version)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', gen_random_uuid(),
          'cast_looks', 'a0000000-0000-4000-8000-0000000051a2', 'completed', '{"characters": []}', 'X', true, now(),
          'cast-looks-v1', 'cast-looks-v1')
  returning id into v;
  select * into r from public.visual_bible_runs where id = v;
  assert r.status = 'processing' and r.result is null and r.error_code is null and not r.credits_refunded
         and r.completed_at is null, 'a run starts processing, without a result, error, refund or completion';
  assert r.episode_versions = '[]'::jsonb and r.credits_charged = 0 and r.direction is null and r.target_name_key is null,
    'defaults: no script versions, nothing charged yet, no direction, no target';
  assert r.created_at = r.updated_at, 'timestamps';
  -- An unstarted run (refused after its claim, before any charge) is deleted (the services' deleteUnstarted).
  delete from public.visual_bible_runs where id = v and status = 'processing';
  assert not exists (select 1 from public.visual_bible_runs where id = v), 'an unstarted run can be deleted';

  -- It pins a completed version of its own story.
  perform pg_temp.expect_error('a processing story version',
    $s$select pg_temp.new_run('a0000000-0000-4000-8000-0000000005a2', 'a0000000-0000-4000-8000-0000000051a4')$s$,
    'P0001', 'visual_bible_run_story_version');
  perform pg_temp.expect_error('another story''s version',
    $s$select pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a3')$s$,
    'P0001', 'visual_bible_run_story_version');
  perform pg_temp.expect_error('another user''s story version',
    $s$select pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'b0000000-0000-4000-8000-0000000051b1')$s$,
    'P0001', 'visual_bible_run_story_version');
  perform pg_temp.expect_error('a missing story version',
    format('select pg_temp.new_run(%L, %L)', 'a0000000-0000-4000-8000-0000000005a1', gen_random_uuid()),
    'P0001', 'visual_bible_run_story_version');
  perform pg_temp.expect_error('no story version',
    $s$select pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', null)$s$,
    'P0001', 'visual_bible_run_story_version');
  -- An earlier completed version is a valid pin (the page may show it while a newer one lands).
  v := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a1');
  delete from public.visual_bible_runs where id = v;

  -- Only the story's owner runs on it (the composite owner key).
  perform pg_temp.expect_error('Alice''s run on Bob''s story', $s$select pg_temp.new_run(
      'b0000000-0000-4000-8000-0000000005b1', 'b0000000-0000-4000-8000-0000000051b1')$s$,
    '23503', null, 'visual_bible_runs_story_owner_fk');
  perform pg_temp.expect_error('a run for a missing user', format($s$select pg_temp.new_run(
      'a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2', 'cast_looks', null, %L)$s$,
      gen_random_uuid()), '23503');
  raise notice 'PASS a run starts processing, pins a completed version of its own story and belongs to its owner';
end $$;


-- ------------------------------------------------------- integrity checks
do $$
declare
  c record;
  v uuid;
begin
  for c in
    select * from (values
      ('kind', $v$'other'$v$, 'visual_bible_runs_kind_check'),
      ('kind', $v$'location'$v$, 'visual_bible_runs_kind_check'),
      ('kind', $v$''$v$, 'visual_bible_runs_kind_check'),
      ('kind, target_name_key', $v$'cast_looks', 'mei'$v$, 'visual_bible_runs_target_matches_kind'),
      ('kind, target_name_key', $v$'character_look', null$v$, 'visual_bible_runs_target_matches_kind'),
      ('kind, target_name_key', $v$'locations', 'mei'$v$, 'visual_bible_runs_target_matches_kind'),
      ('kind, target_name_key', $v$'character_look', ''$v$, 'visual_bible_runs_target_name_key_check'),
      ('kind, target_name_key', $v$'character_look', '   '$v$, 'visual_bible_runs_target_name_key_check'),
      ('kind, target_name_key', $v$'character_look', repeat('k', 161)$v$, 'visual_bible_runs_target_name_key_check'),
      ('kind, direction', $v$'cast_looks', repeat('d', 501)$v$, 'visual_bible_runs_direction_check'),
      ('kind, episode_versions', $v$'cast_looks', '{}'$v$, 'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', '"x"'$v$, 'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', 'null'$v$, 'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', '[1]'$v$, 'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', pg_temp.episode_pin(21)$v$, 'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_build_array(pg_temp.episode_pin(1))$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', pg_temp.episode_pin(1) #- '{0,episodeId}'$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', pg_temp.episode_pin(1) #- '{0,episodeNumber}'$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', pg_temp.episode_pin(1) #- '{0,episodeVersionId}'$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeNumber}', '"1"')$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeNumber}', '0')$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeNumber}', '21')$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeNumber}', '1.5')$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeId}', '"e1"')$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions', $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeVersionId}', 'null')$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions',
       $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeVersionId}', to_jsonb(gen_random_uuid()::text || 'x'))$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, episode_versions',
       $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeId}', jsonb_build_array(gen_random_uuid()))$v$,
       'visual_bible_runs_episode_versions_shape'),
      -- Within 20 entries, but far beyond what 20 entries need.
      ('kind, episode_versions',
       $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,padding}', to_jsonb(repeat('p', 9000)))$v$,
       'visual_bible_runs_episode_versions_shape'),
      ('kind, credits_charged', $v$'cast_looks', -1$v$, 'visual_bible_runs_credits_charged_check'),
      ('kind, provider', $v$'cast_looks', repeat('p', 41)$v$, 'visual_bible_runs_provider_check'),
      ('kind, model', $v$'cast_looks', repeat('m', 101)$v$, 'visual_bible_runs_model_check'),
      ('kind, input_tokens', $v$'cast_looks', -1$v$, 'visual_bible_runs_input_tokens_check'),
      ('kind, output_tokens', $v$'cast_looks', -1$v$, 'visual_bible_runs_output_tokens_check'),
      ('kind, latency_ms', $v$'cast_looks', -1$v$, 'visual_bible_runs_latency_ms_check')
    ) t (cols, vals, want)
  loop
    perform pg_temp.expect_error(format('%s = %s', c.cols, c.vals),
      format('select pg_temp.insert_with(%L, %L)', c.cols, c.vals), '23514', null, c.want);
  end loop;

  -- Versions are required and bounded (story_versions' rule).
  perform pg_temp.expect_error('no kind', $s$select pg_temp.insert_with('kind', 'null')$s$, '23502');
  perform pg_temp.expect_error('no request id', $s$insert into public.visual_bible_runs
      (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', null, 'cast_looks',
            'a0000000-0000-4000-8000-0000000051a2', 'v', 'v')$s$, '23502');
  perform pg_temp.expect_error('empty prompt version', $s$insert into public.visual_bible_runs
      (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', gen_random_uuid(),
            'cast_looks', 'a0000000-0000-4000-8000-0000000051a2', '', 'v')$s$, '23514', null,
    'visual_bible_runs_prompt_version_check');
  perform pg_temp.expect_error('long schema version', $s$insert into public.visual_bible_runs
      (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', gen_random_uuid(),
            'cast_looks', 'a0000000-0000-4000-8000-0000000051a2', 'v', repeat('s', 41))$s$, '23514', null,
    'visual_bible_runs_schema_version_check');

  -- The boundaries that are allowed (each run removed again: one processing run per story).
  for c in
    select * from (values
      ('kind, target_name_key', $v$'character_look', repeat('k', 160)$v$),
      ('kind, target_name_key', $v$'character_look', '林美'$v$),
      ('kind, target_name_key, direction', $v$'character_look', 'mei', repeat('方', 500)$v$),
      ('kind, direction', $v$'cast_looks', null$v$),
      ('kind', $v$'locations'$v$),
      ('kind, target_name_key, episode_versions', $v$'locations', null, pg_temp.episode_pin(20)$v$),
      ('kind, episode_versions', $v$'cast_looks', '[]'$v$),
      ('kind, episode_versions', $v$'cast_looks', pg_temp.episode_pin(20)$v$),
      ('kind, episode_versions',
       $v$'cast_looks', jsonb_set(pg_temp.episode_pin(1), '{0,episodeId}', to_jsonb(upper(gen_random_uuid()::text)))$v$),
      ('kind, credits_charged, provider, model, input_tokens, output_tokens, latency_ms',
       $v$'cast_looks', 0, repeat('p', 40), repeat('m', 100), 0, 0, 0$v$)
    ) t (cols, vals)
  loop
    v := pg_temp.insert_with(c.cols, c.vals);
    assert (select status from public.visual_bible_runs where id = v) = 'processing', format('%s = %s', c.cols, c.vals);
    delete from public.visual_bible_runs where id = v;
  end loop;
  assert (select pg_column_size(pg_temp.episode_pin(20))) <= 8192, 'twenty entries fit the pin''s size bound';
  raise notice 'PASS kind (locations included), target, direction, script-version pin, version and telemetry checks';
end $$;


-- ------------------------------------------------------- request idempotency
do $$
declare
  req uuid := 'a0000000-0000-4000-8000-0000000ee001';
  v uuid;
  n integer;
begin
  insert into public.visual_bible_runs
    (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', req, 'cast_looks',
          'a0000000-0000-4000-8000-0000000051a2', 'cast-looks-v1', 'cast-looks-v1')
  returning id into v;

  -- A retried claim (the repository's upsert, ignoreDuplicates) reaches the
  -- request key and inserts nothing, although its story has a run in progress.
  insert into public.visual_bible_runs
    (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a1', req, 'cast_looks',
          'a0000000-0000-4000-8000-0000000051a2', 'cast-looks-v1', 'cast-looks-v1')
  on conflict (user_id, request_id) do nothing;
  get diagnostics n = row_count;
  assert n = 0, 'a retried claim inserts nothing';
  assert (select count(*) from public.visual_bible_runs where request_id = req) = 1;

  -- A plain second insert of the request id (on another story) is a unique violation of the request key.
  perform pg_temp.expect_error('one request id, two runs', format($s$insert into public.visual_bible_runs
      (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', %L, 'cast_looks',
            'a0000000-0000-4000-8000-0000000051a3', 'v', 'v')$s$, req), '23505', null, 'visual_bible_runs_request_unique');

  -- Request ids are unique per user: Bob may use the same one.
  insert into public.visual_bible_runs
    (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
  values ('b2b2b2b2-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-0000000005b1', req, 'cast_looks',
          'b0000000-0000-4000-8000-0000000051b1', 'cast-looks-v1', 'cast-looks-v1');
  assert (select count(*) from public.visual_bible_runs where request_id = req) = 2;

  delete from public.visual_bible_runs where request_id = req;
  raise notice 'PASS the request id is unique per user, and a retried claim inserts nothing';
end $$;


-- ----------------------------------------------- one processing run per story
do $$
declare
  first_run uuid;
  other_story uuid;
  next_run uuid;
begin
  first_run := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2');
  -- Any kind counts: a redraft can't start while the whole cast is drafted.
  perform pg_temp.expect_error('a redraft while a cast draft runs', $s$select pg_temp.new_run(
      'a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2', 'character_look', 'mei')$s$,
    '23505', null, 'visual_bible_runs_one_processing_idx');
  perform pg_temp.expect_error('a second cast draft', $s$select pg_temp.new_run(
      'a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a1')$s$,
    '23505', null, 'visual_bible_runs_one_processing_idx');
  -- Phase 2's location extraction too (20261018220708_media_locations.sql).
  perform pg_temp.expect_error('a location extraction while a cast draft runs', $s$select pg_temp.new_run(
      'a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2', 'locations')$s$,
    '23505', null, 'visual_bible_runs_one_processing_idx');
  -- Another story isn't affected (whatever its own story generation does).
  other_story := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a2', 'a0000000-0000-4000-8000-0000000051a3',
                                 'character_look', 'mei');

  -- Once the run settles, the next one may start: after a completion…
  update public.visual_bible_runs set status = 'completed', result = pg_temp.look_result(1) where id = first_run;
  next_run := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2',
                              'character_look', 'character 1');
  -- …and after a failure.
  update public.visual_bible_runs set status = 'failed', error_code = 'GENERATION_FAILED' where id = next_run;
  next_run := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2');
  assert (select count(*) from public.visual_bible_runs
           where story_id = 'a0000000-0000-4000-8000-0000000005a1' and status = 'processing') = 1;

  delete from public.visual_bible_runs where id in (next_run, other_story);
  raise notice 'PASS one run in progress per story (all kinds); other stories and settled runs don''t count';
end $$;


-- ----------------------------------------------------------------- lifecycle
-- Settled rows used below: test.completed, test.failed.
do $$
declare
  v uuid;
  r record;
  done_at timestamptz;
  col text;
begin
  v := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2');

  -- A processing run's identity and inputs never change.
  foreach col in array array[
    $s$user_id = 'b2b2b2b2-0000-4000-8000-000000000002'$s$,
    $s$story_id = 'a0000000-0000-4000-8000-0000000005a2'$s$,
    $s$request_id = gen_random_uuid()$s$,
    $s$kind = 'character_look', target_name_key = 'mei'$s$,
    $s$story_version_id = 'a0000000-0000-4000-8000-0000000051a1'$s$,
    $s$episode_versions = pg_temp.episode_pin(1)$s$,
    $s$direction = 'Make her older'$s$,
    $s$created_at = now() - interval '1 day'$s$
  ] loop
    perform pg_temp.expect_error('processing: ' || col,
      format('update public.visual_bible_runs set %s where id = %L', col, v), 'P0001', 'visual_bible_run_immutable');
  end loop;

  -- While processing, the server records telemetry and the charge.
  update public.visual_bible_runs
     set credits_charged = 10, provider = 'anthropic', model = 'claude-x', input_tokens = 100, output_tokens = 50,
         latency_ms = 1200
   where id = v;
  assert (select model from public.visual_bible_runs where id = v) = 'claude-x', 'a processing run records telemetry';

  -- Completing needs a result (an object) and an unrefunded run.
  perform pg_temp.expect_error('completed without a result', format(
    $s$update public.visual_bible_runs set status = 'completed' where id = %L$s$, v),
    '23514', null, 'visual_bible_runs_completed_has_result');
  perform pg_temp.expect_error('completed with an array result', format(
    $s$update public.visual_bible_runs set status = 'completed', result = '[]' where id = %L$s$, v),
    '23514', null, 'visual_bible_runs_completed_has_result');
  perform pg_temp.expect_error('completed and refunded', format(
    $s$update public.visual_bible_runs set status = 'completed', result = '{}', credits_refunded = true where id = %L$s$, v),
    'P0001', 'visual_bible_run_transition');

  -- processing → completed: the error is cleared and completed_at stamped.
  update public.visual_bible_runs
     set status = 'completed', result = pg_temp.look_result(3), error_code = 'LEFTOVER', output_tokens = 900
   where id = v;
  select * into r from public.visual_bible_runs where id = v;
  assert r.status = 'completed' and r.error_code is null and r.completed_at is not null and r.output_tokens = 900
         and jsonb_array_length(r.result -> 'characters') = 3 and not r.credits_refunded,
    'a completed run keeps its result, no error, and is stamped';
  assert r.updated_at >= r.created_at;
  done_at := r.completed_at;
  perform set_config('test.completed', v::text, true);

  -- A completed run never changes again — not even its refund flag.
  foreach col in array array[
    $s$status = 'processing'$s$,
    $s$status = 'failed', error_code = 'INTERRUPTED'$s$,
    $s$result = '{"characters": [], "skipped": []}'$s$,
    $s$error_code = 'X'$s$,
    $s$credits_refunded = true$s$,
    $s$credits_charged = 0$s$,
    $s$model = 'other'$s$,
    $s$provider = 'other'$s$,
    $s$prompt_version = 'other'$s$,
    $s$input_tokens = 1$s$,
    $s$latency_ms = 1$s$,
    $s$completed_at = now() + interval '1 hour'$s$
  ] loop
    perform pg_temp.expect_error('completed: ' || col,
      format('update public.visual_bible_runs set %s where id = %L', col, v), 'P0001', 'visual_bible_run_settled');
  end loop;
  -- Identity stays frozen after settling too (that rule speaks first).
  perform pg_temp.expect_error('completed: owner', format(
    $s$update public.visual_bible_runs set user_id = 'b2b2b2b2-0000-4000-8000-000000000002' where id = %L$s$, v),
    'P0001', 'visual_bible_run_immutable');
  -- An update that changes nothing is harmless.
  update public.visual_bible_runs set status = status where id = v;
  assert (select completed_at from public.visual_bible_runs where id = v) = done_at, 'completion time unchanged';
  raise notice 'PASS processing → completed needs a result and no refund; a completed run never changes';
end $$;

do $$
declare
  v uuid;
  w uuid;
  r record;
  col text;
begin
  v := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2',
                       'character_look', 'mei');
  -- Failing needs an error code (bounded).
  perform pg_temp.expect_error('failed without an error', format(
    $s$update public.visual_bible_runs set status = 'failed' where id = %L$s$, v),
    '23514', null, 'visual_bible_runs_failed_has_error');
  perform pg_temp.expect_error('failed with a long error code', format(
    $s$update public.visual_bible_runs set status = 'failed', error_code = repeat('E', 65) where id = %L$s$, v),
    '23514', null, 'visual_bible_runs_error_code_check');
  -- processing → failed: any result is dropped and completed_at stamped.
  update public.visual_bible_runs set status = 'failed', error_code = 'GENERATION_FAILED', result = '{"x": 1}'
   where id = v;
  select * into r from public.visual_bible_runs where id = v;
  assert r.status = 'failed' and r.result is null and r.completed_at is not null and not r.credits_refunded,
    'a failed run keeps no result and is stamped';

  -- A failed run changes only its refund flag, false → true.
  foreach col in array array[
    $s$status = 'processing'$s$,
    $s$status = 'completed', result = '{}'$s$,
    $s$error_code = 'OTHER'$s$,
    $s$credits_charged = 0$s$,
    $s$result = '{}'$s$,
    $s$output_tokens = 5$s$,
    $s$completed_at = null$s$
  ] loop
    perform pg_temp.expect_error('failed: ' || col,
      format('update public.visual_bible_runs set %s where id = %L', col, v), 'P0001', 'visual_bible_run_settled');
  end loop;
  perform pg_temp.expect_error('failed: target', format(
    $s$update public.visual_bible_runs set target_name_key = 'lin' where id = %L$s$, v),
    'P0001', 'visual_bible_run_immutable');
  update public.visual_bible_runs set credits_refunded = true where id = v;
  assert (select credits_refunded from public.visual_bible_runs where id = v), 'the refund is recorded';
  perform pg_temp.expect_error('refund flag back', format(
    $s$update public.visual_bible_runs set credits_refunded = false where id = %L$s$, v),
    'P0001', 'visual_bible_run_settled');
  -- Recording it again is harmless (refunds are idempotent).
  update public.visual_bible_runs set credits_refunded = true where id = v;
  perform set_config('test.failed', v::text, true);

  -- A run that charged nothing fails already settled (refunded = true at once).
  w := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2');
  update public.visual_bible_runs set status = 'failed', error_code = 'INSUFFICIENT_CREDITS', credits_refunded = true
   where id = w;
  assert (select status = 'failed' and credits_refunded from public.visual_bible_runs where id = w);
  perform pg_temp.expect_error('settled failure, flag back', format(
    $s$update public.visual_bible_runs set credits_refunded = false where id = %L$s$, w),
    'P0001', 'visual_bible_run_settled');
  raise notice 'PASS processing → failed drops the result; a failed run changes only its refund flag, false → true';
end $$;

-- updated_at is the server's (set_updated_at) on every update, and the
-- guard's only other free column on a settled run.
do $$
declare
  v uuid := current_setting('test.failed')::uuid;
begin
  update public.visual_bible_runs set updated_at = now() - interval '1 hour' where id = v;
  assert (select updated_at from public.visual_bible_runs where id = v) = now(), 'set_updated_at stamps every update';
  raise notice 'PASS updated_at is stamped on every update';
end $$;


-- --------------------------------------------------------------- result size
do $$
declare
  v uuid;
  biggest jsonb := pg_temp.look_result(8, 600, '𠀀', 80);
begin
  -- The largest result the profile limits allow (8 characters, 80-character
  -- names, 600 / 400 / 400 characters, all 4-byte UTF-8) fits.
  assert pg_column_size(biggest) <= 65536, format('the largest result is %s bytes', pg_column_size(biggest));
  v := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a2', 'a0000000-0000-4000-8000-0000000051a3');
  update public.visual_bible_runs set status = 'completed', result = biggest where id = v;
  assert (select result from public.visual_bible_runs where id = v) = biggest, 'stored as given';

  -- More than 64 KB is refused (a content rejection).
  v := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a2', 'a0000000-0000-4000-8000-0000000051a3');
  perform pg_temp.expect_error('a result above 64 KB', format(
    $s$update public.visual_bible_runs set status = 'completed', result = jsonb_build_object('characters',
         jsonb_build_array(jsonb_build_object('appearance', repeat('x', 70000)))) where id = %L$s$, v),
    '23514', null, 'visual_bible_runs_result_size');
  update public.visual_bible_runs set status = 'failed', error_code = 'SAVE_FAILED', credits_refunded = true where id = v;
  raise notice 'PASS the largest allowed result fits; a result above 64 KB is refused';
end $$;


-- ------------------------------------------------------------------- access
-- Fixtures for the reads: Bob has a completed run, Alice a processing one too.
do $$
declare
  v uuid;
begin
  v := pg_temp.new_run('b0000000-0000-4000-8000-0000000005b1', 'b0000000-0000-4000-8000-0000000051b1', 'cast_looks',
                       null, 'b2b2b2b2-0000-4000-8000-000000000002');
  update public.visual_bible_runs set status = 'completed', result = pg_temp.look_result(2) where id = v;
  perform set_config('test.bob_run', v::text, true);
  v := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a2',
                       'character_look', 'mei');
  perform set_config('test.alice_processing', v::text, true);
end $$;
reset role;

do $$
declare
  t text := 'visual_bible_runs';
begin
  assert (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = 'public.visual_bible_runs'::regclass and a.attnum > 0 and not a.attisdropped
             and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
         = array['completed_at', 'created_at', 'credits_charged', 'credits_refunded', 'error_code', 'id', 'kind',
                 'result', 'status', 'story_id', 'story_version_id', 'target_name_key', 'updated_at', 'user_id'],
    'the run columns users read';
  assert not has_table_privilege('authenticated', 'public.visual_bible_runs', 'SELECT'), 'no table-level select';
  assert not has_table_privilege('authenticated', 'public.visual_bible_runs', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
    'authenticated writes nothing';
  assert not has_any_column_privilege('authenticated', 'public.visual_bible_runs', 'INSERT,UPDATE,REFERENCES'),
    'authenticated writes no column';
  assert not has_any_column_privilege('anon', 'public.visual_bible_runs', 'SELECT,INSERT,UPDATE,REFERENCES')
     and not has_table_privilege('anon', 'public.visual_bible_runs', 'DELETE,TRUNCATE,TRIGGER'), 'anon has nothing';
  assert has_table_privilege('service_role', 'public.visual_bible_runs', 'SELECT')
     and has_table_privilege('service_role', 'public.visual_bible_runs', 'INSERT')
     and has_table_privilege('service_role', 'public.visual_bible_runs', 'UPDATE')
     and has_table_privilege('service_role', 'public.visual_bible_runs', 'DELETE'), 'service_role reads and writes';
  assert (select relrowsecurity from pg_class where oid = 'public.visual_bible_runs'::regclass), 'RLS on';

  assert (select count(*) from pg_policy p
           where p.polrelid = 'public.visual_bible_runs'::regclass and p.polname = 'Anonymous sessions have no access'
             and not p.polpermissive and p.polcmd = '*' and p.polroles = array['authenticated'::regrole::oid]
             and pg_get_expr(p.polqual, p.polrelid) = pg_get_expr(p.polwithcheck, p.polrelid)
             and pg_get_expr(p.polqual, p.polrelid) = (
               select pg_get_expr(g.polqual, g.polrelid) from pg_policy g
                where g.polrelid = 'public.profiles'::regclass and g.polname = 'Anonymous sessions have no access')) = 1,
    'the identical anonymous guard';
  assert (select count(*) from pg_policy p
           where p.polrelid = 'public.visual_bible_runs'::regclass and p.polpermissive and p.polcmd = 'r'
             and p.polroles = array['authenticated'::regrole::oid]) = 1
     and (select count(*) from pg_policy p where p.polrelid = 'public.visual_bible_runs'::regclass) = 2,
    'one owner read policy and the guard, nothing else';
  assert not has_function_privilege('authenticated', 'public.visual_bible_runs_guard()', 'EXECUTE')
     and not has_function_privilege('anon', 'public.visual_bible_runs_guard()', 'EXECUTE'),
    'the guard isn''t callable through the API';
  raise notice 'PASS users may read only the listed run columns, write nothing; anon has nothing; the guard is identical';
end $$;

-- Alice as a signed-in user.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
declare
  col text;
  n integer;
  r record;
begin
  assert (select count(*) from public.visual_bible_runs) >= 4, 'Alice reads her runs';
  assert not exists (select 1 from public.visual_bible_runs where user_id <> 'a1a1a1a1-0000-4000-8000-000000000001'),
    'Alice sees nobody else''s runs';
  assert not exists (select 1 from public.visual_bible_runs where id = current_setting('test.bob_run')::uuid),
    'Alice can''t read Bob''s run';
  select id, story_id, kind, target_name_key, story_version_id, status, result, error_code, credits_charged,
         credits_refunded, created_at, updated_at, completed_at
    into r from public.visual_bible_runs where id = current_setting('test.completed')::uuid;
  assert r.status = 'completed' and r.kind = 'cast_looks' and r.story_version_id = 'a0000000-0000-4000-8000-0000000051a2'
         and jsonb_array_length(r.result -> 'characters') = 3 and r.completed_at is not null,
    'the page reads a completed draft';
  select status, error_code, credits_charged, credits_refunded, target_name_key into r
    from public.visual_bible_runs where id = current_setting('test.failed')::uuid;
  assert r.status = 'failed' and r.error_code = 'GENERATION_FAILED' and r.credits_charged = 3 and r.credits_refunded
         and r.target_name_key = 'mei', 'the page reads a failed redraft and its refund';
  assert (select status from public.visual_bible_runs where id = current_setting('test.alice_processing')::uuid)
         = 'processing', 'and the run in progress';

  foreach col in array array['request_id', 'episode_versions', 'direction', 'provider', 'model', 'prompt_version',
                             'schema_version', 'input_tokens', 'output_tokens', 'latency_ms'] loop
    perform pg_temp.expect_error('Alice reads ' || col,
      format('select %I from public.visual_bible_runs', col), '42501');
  end loop;
  perform pg_temp.expect_error('Alice reads *', 'select * from public.visual_bible_runs', '42501');
  perform pg_temp.expect_error('Alice filters on a hidden column',
    $s$select id from public.visual_bible_runs where model = 'fake-model'$s$, '42501');

  -- No writes at all, not even on her own runs.
  perform pg_temp.expect_error('Alice inserts a run', $s$insert into public.visual_bible_runs
      (user_id, story_id, request_id, kind, story_version_id, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000005a2', gen_random_uuid(),
            'cast_looks', 'a0000000-0000-4000-8000-0000000051a3', 'v', 'v')$s$, '42501');
  perform pg_temp.expect_error('Alice completes her run', format(
    $s$update public.visual_bible_runs set status = 'completed', result = '{}' where id = %L$s$,
    current_setting('test.alice_processing')), '42501');
  perform pg_temp.expect_error('Alice marks her failure refunded', format(
    $s$update public.visual_bible_runs set credits_refunded = true where id = %L$s$,
    current_setting('test.failed')), '42501');
  perform pg_temp.expect_error('Alice deletes her run', format(
    'delete from public.visual_bible_runs where id = %L', current_setting('test.alice_processing')), '42501');
  raise notice 'PASS owners read their own runs (listed columns only) and write nothing';
end $$;

-- Bob reads only his own run.
select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.visual_bible_runs) = 1, 'Bob reads one run';
  assert (select id from public.visual_bible_runs) = current_setting('test.bob_run')::uuid, 'his own';
  raise notice 'PASS other users see none of the runs';
end $$;

-- An anonymous session of Alice's user id reads nothing.
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": true}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.visual_bible_runs) = 0, 'an anonymous session reads none of its runs';
  raise notice 'PASS an anonymous session reads no runs';
end $$;
-- The same user with a normal session reads them again.
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated", "is_anonymous": false}', true) \g /dev/null
do $$
begin
  assert (select count(*) from public.visual_bible_runs) >= 4, 'a normal session reads its runs';
end $$;
reset role;

set local role anon;
do $$
begin
  perform pg_temp.expect_error('anon reads runs', 'select id from public.visual_bible_runs', '42501');
  perform pg_temp.expect_error('anon counts runs', 'select count(*) from public.visual_bible_runs', '42501');
  raise notice 'PASS anon can''t read runs';
end $$;
reset role;


-- ----------------------------------------------------------------- deletion
do $$
declare
  on_v1 uuid;
  on_v2 uuid;
  on_s2 uuid;
  carol uuid;
  n bigint;
begin
  set local role service_role;
  -- Story 3: a settled run; story 1: a settled run on its earlier version
  -- (once the run in progress there is settled); story 2: a failed run;
  -- Carol: a run in progress.
  update public.visual_bible_runs set status = 'failed', error_code = 'INTERRUPTED'
   where id = current_setting('test.alice_processing')::uuid;
  perform pg_temp.new_run('a0000000-0000-4000-8000-0000000005a3', 'a0000000-0000-4000-8000-0000000051a5');
  update public.visual_bible_runs set status = 'completed', result = pg_temp.look_result(1)
   where story_id = 'a0000000-0000-4000-8000-0000000005a3';
  on_v1 := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a1', 'a0000000-0000-4000-8000-0000000051a1');
  update public.visual_bible_runs set status = 'completed', result = pg_temp.look_result(2) where id = on_v1;
  on_s2 := pg_temp.new_run('a0000000-0000-4000-8000-0000000005a2', 'a0000000-0000-4000-8000-0000000051a3');
  update public.visual_bible_runs set status = 'failed', error_code = 'GENERATION_FAILED' where id = on_s2;
  carol := pg_temp.new_run('c0000000-0000-4000-8000-0000000005c1', 'c0000000-0000-4000-8000-0000000051c1',
                           'cast_looks', null, 'c3c3c3c3-0000-4000-8000-000000000003');
  reset role;

  -- Deleting a story removes its runs (only its own).
  select count(*) into n from public.visual_bible_runs where story_id <> 'a0000000-0000-4000-8000-0000000005a3';
  delete from public.stories where id = 'a0000000-0000-4000-8000-0000000005a3';
  assert not exists (select 1 from public.visual_bible_runs where story_id = 'a0000000-0000-4000-8000-0000000005a3'),
    'a deleted story''s runs go with it';
  assert (select count(*) from public.visual_bible_runs) = n, 'other runs stay';

  -- Deleting the pinned story version (the app never does: it's completed)
  -- removes the runs that read it, not the story's others.
  on_v2 := (select id from public.visual_bible_runs
             where story_version_id = 'a0000000-0000-4000-8000-0000000051a2' limit 1);
  assert on_v2 is not null;
  delete from public.story_versions where id = 'a0000000-0000-4000-8000-0000000051a1';
  assert not exists (select 1 from public.visual_bible_runs where id = on_v1), 'a run goes with the version it read';
  assert exists (select 1 from public.visual_bible_runs where id = on_v2), 'runs on other versions stay';
  assert exists (select 1 from public.stories where id = 'a0000000-0000-4000-8000-0000000005a1'), 'the story stays';

  -- Deleting a run leaves its story and version alone.
  delete from public.visual_bible_runs where id = on_s2;
  assert exists (select 1 from public.story_versions where id = 'a0000000-0000-4000-8000-0000000051a3');
  assert exists (select 1 from public.stories where id = 'a0000000-0000-4000-8000-0000000005a2');

  -- Deleting an account removes its runs (through the user and the story).
  delete from auth.users where id = 'c3c3c3c3-0000-4000-8000-000000000003';
  assert not exists (select 1 from public.visual_bible_runs where id = carol), 'a deleted account''s runs go';
  assert not exists (select 1 from public.visual_bible_runs where user_id = 'c3c3c3c3-0000-4000-8000-000000000003');
  delete from auth.users where id = 'a1a1a1a1-0000-4000-8000-000000000001';
  assert not exists (select 1 from public.visual_bible_runs where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
    'all of Alice''s runs go with her account';
  assert (select count(*) from public.visual_bible_runs) = 1, 'Bob''s run stays';
  raise notice 'PASS deleting a story, its pinned version or the account removes runs; deleting a run removes nothing else';
end $$;

rollback;
