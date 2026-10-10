-- Episode Generator schema tests: RLS and column grants on episodes and
-- episode_versions, same-owner composite foreign keys (episode → story,
-- version → episode), the kinds of change (a whole episode, one scene, one
-- scene's dialogue — both naming their scene — or a free edit), the version
-- lifecycle triggers (versions start
-- processing, settled versions are immutable incl. their screenplay,
-- numbering on completion, failures keep no content, completion makes a
-- version current, the current version must be a completed version of the
-- same episode and can't change while a script change runs), one processing
-- change per episode, free edits, integrity checks and deletion behaviour.
-- Runs in a rolled-back transaction. Credit movements for script changes go
-- through the credit functions, which credits-test.sql already covers.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

-- Stories (as superuser): two for Alice, one for Bob.
insert into public.stories (id, user_id, request_id, title, premise, episode_count, episode_length_seconds) values
  ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'The Lighthouse Ledger', repeat('p', 30), 10, 90),
  ('a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
   'Second Story', repeat('p', 30), 5, 60),
  ('b0000000-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(),
   'Bob''s Story', repeat('b', 30), 5, 90);

-- Each story's current version (with an outline), written by the Story Generator.
set local role service_role;
insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version) values
  ('a0000000-0000-4000-8000-00000000f5a1', 'a0000000-0000-4000-8000-0000000005a1',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('a0000000-0000-4000-8000-00000000f5a2', 'a0000000-0000-4000-8000-0000000005a2',
   'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'story', '{}', 'v1', 'v1'),
  ('b0000000-0000-4000-8000-00000000f5b1', 'b0000000-0000-4000-8000-0000000005b1',
   'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'story', '{}', 'v1', 'v1');
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
where id in ('a0000000-0000-4000-8000-00000000f5a1', 'a0000000-0000-4000-8000-00000000f5a2',
             'b0000000-0000-4000-8000-00000000f5b1');

-- --------------------------------------------------- users can't create episodes
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  begin
    insert into public.episodes (story_id, user_id, episode_number)
    values ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', 1);
    raise exception 'FAIL: a user created an episode';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values (gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'edit', 'v1');
    raise exception 'FAIL: a user created an episode version';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot create episodes or versions (the server does)';
end $$;

-- ------------------------------------------------------ the server creates episodes
reset role;
set local role service_role;

-- A requested current version is ignored: a new episode starts without one.
insert into public.episodes (id, story_id, user_id, episode_number, current_version_id) values
  ('a0000000-0000-4000-8000-0000000e0001', 'a0000000-0000-4000-8000-0000000005a1',
   'a1a1a1a1-0000-4000-8000-000000000001', 1, gen_random_uuid()),
  ('a0000000-0000-4000-8000-0000000e0002', 'a0000000-0000-4000-8000-0000000005a1',
   'a1a1a1a1-0000-4000-8000-000000000001', 2, null),
  ('a0000000-0000-4000-8000-0000000e0003', 'a0000000-0000-4000-8000-0000000005a2',
   'a1a1a1a1-0000-4000-8000-000000000001', 1, null),
  ('b0000000-0000-4000-8000-0000000e0001', 'b0000000-0000-4000-8000-0000000005b1',
   'b2b2b2b2-0000-4000-8000-000000000002', 1, null);

do $$
begin
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0001') is null,
    'a new episode starts without a version';
  assert (select count(*) from public.episodes) = 4;
  raise notice 'PASS the server creates episodes; they start without a version';
end $$;

do $$
begin
  begin
    insert into public.episodes (story_id, user_id, episode_number)
    values ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', 1);
    raise exception 'FAIL: two rows for one episode of a story';
  exception when unique_violation then
    assert sqlerrm like '%episodes_story_number_unique%', 'the duplicate is the (story, number) key';
  end;
  -- The repository creates episodes with ON CONFLICT (story_id, episode_number) DO NOTHING.
  insert into public.episodes (story_id, user_id, episode_number)
  values ('a0000000-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-000000000001', 1)
  on conflict (story_id, episode_number) do nothing;
  assert (select count(*) from public.episodes where story_id = 'a0000000-0000-4000-8000-0000000005a1') = 2,
    'an existing episode is not created again';
  raise notice 'PASS one row per episode number of a story';
end $$;

do $$
declare
  stmt text;
  violations text[] := array[
    $q$ episode_number = 0 $q$,
    $q$ episode_number = 21 $q$,
    $q$ episode_number = -1 $q$
  ];
begin
  foreach stmt in array violations loop
    begin
      execute format('update public.episodes set %s where id = %L', stmt, 'a0000000-0000-4000-8000-0000000e0002');
      raise exception 'FAIL: constraint accepted: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;
  update public.episodes set episode_number = 20 where id = 'a0000000-0000-4000-8000-0000000e0002';
  update public.episodes set episode_number = 2 where id = 'a0000000-0000-4000-8000-0000000e0002';
  raise notice 'PASS episode numbers are 1-20';
end $$;

do $$
begin
  begin
    insert into public.episodes (story_id, user_id, episode_number)
    values ('a0000000-0000-4000-8000-0000000005a1', 'b2b2b2b2-0000-4000-8000-000000000002', 5);
    raise exception 'FAIL: Bob''s episode on Alice''s story';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.episodes (story_id, user_id, episode_number)
    values (gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001', 5);
    raise exception 'FAIL: episode of a missing story';
  exception when foreign_key_violation then null;
  end;
  begin
    update public.episodes set user_id = 'b2b2b2b2-0000-4000-8000-000000000002'
    where id = 'a0000000-0000-4000-8000-0000000e0002';
    raise exception 'FAIL: an episode moved to another owner than its story''s';
  exception when foreign_key_violation then null;
  end;
  raise notice 'PASS an episode can only belong to a story of the same user';
end $$;

-- --------------------------------------------------------------- versions
-- V1: the first script of episode 1. Whatever the writer sends, it starts processing.
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, status, content, script_text, version_number, completed_at,
   story_version_id, credits_charged, provider, model, prompt_version, schema_version)
values
  ('a0000000-0000-4000-8000-0000000f0001', 'a0000000-0000-4000-8000-0000000e0001',
   'a1a1a1a1-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', 'episode', 'completed',
   '{"title": "smuggled"}', 'SMUGGLED', 5, now(), 'a0000000-0000-4000-8000-00000000f5a1', 10, 'fake',
   'fake-model-1', 'episode-script-v1', 'episode-script-v1');

do $$
declare r record;
begin
  select * into r from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0001';
  assert r.status = 'processing', 'a script change starts as processing';
  assert r.version_number is null and r.content is null and r.script_text is null and r.completed_at is null,
    'no result yet';
  assert not r.credits_refunded;
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0001') is null,
    'a processing change is not current';
  raise notice 'PASS server code creates script changes; they start as processing without a result';
end $$;

-- One processing change per episode.
do $$
begin
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, target, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0001', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
            'scene', 1, 'v1');
    raise exception 'FAIL: two changes of one episode processing at once';
  exception when unique_violation then null;
  end;
  -- The repository claims with ON CONFLICT (user_id, request_id) DO NOTHING; a
  -- concurrent change of the same episode still violates the processing index.
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0001', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
            'edit', 'v1')
    on conflict (user_id, request_id) do nothing;
    raise exception 'FAIL: claim of a busy episode inserted a row';
  exception when unique_violation then
    assert sqlerrm like '%episode_versions_one_processing_idx%', 'the busy error names the processing index';
  end;
  raise notice 'PASS only one change per episode can be processing (edits included)';
end $$;

do $$
declare n integer;
begin
  -- A replayed claim (same user and request id) inserts nothing, even while the episode is busy.
  insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
  values ('a0000000-0000-4000-8000-0000000e0001', 'a1a1a1a1-0000-4000-8000-000000000001',
          'd0000000-0000-4000-8000-000000000001', 'episode', 'v1')
  on conflict (user_id, request_id) do nothing;
  get diagnostics n = row_count;
  assert n = 0, 'a replayed claim inserts nothing';
  begin
    -- Same request id on another (idle) episode of the same user.
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0002', 'a1a1a1a1-0000-4000-8000-000000000001',
            'd0000000-0000-4000-8000-000000000001', 'episode', 'v1');
    raise exception 'FAIL: one request id produced two script changes';
  exception when unique_violation then
    assert sqlerrm like '%episode_versions_request_unique%', 'the duplicate is the request key';
  end;
  raise notice 'PASS (user_id, request_id) is unique for script changes; replayed claims insert nothing';
end $$;

-- Another episode of the same story may be written meanwhile (V21).
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
values ('a0000000-0000-4000-8000-0000000f0021', 'a0000000-0000-4000-8000-0000000e0002',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 10, 'fake', 'fake-model-1',
        'episode-script-v1', 'episode-script-v1');

update public.episode_versions
set status = 'completed', content = '{"title": "v1", "scenes": []}', script_text = 'EPISODE 1 — V1'
where id = 'a0000000-0000-4000-8000-0000000f0001';

do $$
declare r record;
begin
  select * into r from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0001';
  assert r.version_number = 1, 'the first completed version is number 1';
  assert r.completed_at is not null, 'completion time is recorded';
  assert r.script_text = 'EPISODE 1 — V1';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0001')
         = 'a0000000-0000-4000-8000-0000000f0001', 'completion makes the version current';
  raise notice 'PASS completion numbers the version and makes it current';
end $$;

-- V2 (scene 2 on V1) completes, V3 (scene 1) fails with content, edits are checked, V4 (an edit on V2) completes.
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, target, base_version_id, credits_charged, provider, model,
   prompt_version, schema_version)
values ('a0000000-0000-4000-8000-0000000f0002', 'a0000000-0000-4000-8000-0000000e0001',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'scene', 2,
        'a0000000-0000-4000-8000-0000000f0001', 3, 'fake', 'fake-model-1', 'episode-scene-v1', 'episode-script-v1');
update public.episode_versions
set status = 'completed', content = '{"title": "v2", "scenes": [2]}', script_text = 'EPISODE 1 — V2', version_number = 99
where id = 'a0000000-0000-4000-8000-0000000f0002';

insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, target, base_version_id, credits_charged, provider, model,
   prompt_version, schema_version)
values ('a0000000-0000-4000-8000-0000000f0003', 'a0000000-0000-4000-8000-0000000e0001',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'scene', 1,
        'a0000000-0000-4000-8000-0000000f0002', 3, 'fake', 'fake-model-1', 'episode-scene-v1', 'episode-script-v1');
update public.episode_versions
set status = 'failed', error_code = 'TIMEOUT', content = '{"title": "leaked"}', script_text = 'LEAKED', version_number = 3
where id = 'a0000000-0000-4000-8000-0000000f0003';

-- Edits are free and made by the user, not a model (the episode is idle here).
do $$
declare
  stmt text;
  violations text[] := array[
    $q$ 3, null, null $q$,
    $q$ 0, 'fake', null $q$,
    $q$ 0, null, 'fake-model-1' $q$
  ];
begin
  foreach stmt in array violations loop
    begin
      execute format(
        'insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, provider, model, schema_version) '
        'values (%L, %L, gen_random_uuid(), %L, %s, %L)',
        'a0000000-0000-4000-8000-0000000e0001', 'a1a1a1a1-0000-4000-8000-000000000001', 'edit', stmt,
        'episode-script-v1');
      raise exception 'FAIL: a charged or model-made edit was accepted: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, target, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0001', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
            'edit', 1, 'episode-script-v1');
    raise exception 'FAIL: an edit with a scene target';
  exception when check_violation then null;
  end;
  assert not exists (
    select 1 from public.episode_versions
     where episode_id = 'a0000000-0000-4000-8000-0000000e0001' and status = 'processing'
  ), 'no rejected edit was stored';
  raise notice 'PASS edits are free and carry no provider, model or target';
end $$;

insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, base_version_id, story_version_id, credits_charged, schema_version)
values ('a0000000-0000-4000-8000-0000000f0004', 'a0000000-0000-4000-8000-0000000e0001',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'edit',
        'a0000000-0000-4000-8000-0000000f0002', 'a0000000-0000-4000-8000-00000000f5a1', 0, 'episode-script-v1');
update public.episode_versions
set status = 'completed', content = '{"title": "v2", "scenes": [2]}', script_text = 'My own cut.'
where id = 'a0000000-0000-4000-8000-0000000f0004';

-- Episode 2's first completion.
update public.episode_versions
set status = 'completed', content = '{"title": "e2"}', script_text = 'EPISODE 2'
where id = 'a0000000-0000-4000-8000-0000000f0021';

do $$
begin
  assert (select version_number from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0002') = 2,
    'the database assigns the number (a requested number is ignored)';
  assert (select version_number from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0003') is null,
    'a failed change has no number';
  assert (select content is null and script_text is null from public.episode_versions
          where id = 'a0000000-0000-4000-8000-0000000f0003'), 'a failed change keeps no content or screenplay';
  assert (select completed_at from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0003') is not null;
  assert (select version_number from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0004') = 3,
    'numbers stay gap-free after a failure (edits are numbered too)';
  assert (select script_text from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0004')
         = 'My own cut.', 'an edit stores the user''s text';
  assert (select version_number from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0021') = 1,
    'each episode is numbered on its own';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0001')
         = 'a0000000-0000-4000-8000-0000000f0004', 'the latest completion is current';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0002')
         = 'a0000000-0000-4000-8000-0000000f0021';
  raise notice 'PASS versions are numbered 1, 2, 3… per episode on completion; failures get no number or content';
end $$;

-- Settled versions are immutable, for every writer (including the service role).
do $$
declare
  stmt text;
  violations text[] := array[
    $q$ content = '{"title": "tampered"}' $q$,
    $q$ script_text = 'Tampered screenplay' $q$,
    $q$ status = 'failed', error_code = 'X' $q$,
    $q$ status = 'processing' $q$,
    $q$ version_number = 7 $q$,
    $q$ kind = 'scene', target = 1 $q$,
    $q$ episode_id = 'a0000000-0000-4000-8000-0000000e0002' $q$
  ];
begin
  foreach stmt in array violations loop
    begin
      execute format('update public.episode_versions set %s where id = %L', stmt, 'a0000000-0000-4000-8000-0000000f0001');
      raise exception 'FAIL: a completed version changed: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;
  begin
    update public.episode_versions set script_text = 'Edited in place' where id = 'a0000000-0000-4000-8000-0000000f0004';
    raise exception 'FAIL: an edit version''s text changed in place';
  exception when check_violation then null;
  end;
  begin
    update public.episode_versions set target = 2 where id = 'a0000000-0000-4000-8000-0000000f0003';
    raise exception 'FAIL: a failed version changed its target';
  exception when check_violation then null;
  end;
  begin
    update public.episode_versions set status = 'completed', content = '{}', script_text = 'Late'
    where id = 'a0000000-0000-4000-8000-0000000f0003';
    raise exception 'FAIL: a failed version was completed later';
  exception when check_violation then null;
  end;
  begin
    update public.episode_versions set script_text = 'Late' where id = 'a0000000-0000-4000-8000-0000000f0003';
    raise exception 'FAIL: a failed version got a screenplay';
  exception when check_violation then null;
  end;
  -- Refund bookkeeping is the only later change.
  update public.episode_versions set credits_refunded = true where id = 'a0000000-0000-4000-8000-0000000f0003';
  assert (select credits_refunded from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0003');
  assert (select content from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0001')
         = '{"title": "v1", "scenes": []}'::jsonb, 'the earlier snapshot is unchanged';
  assert (select script_text from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0001')
         = 'EPISODE 1 — V1', 'the earlier screenplay is unchanged';
  raise notice 'PASS settled versions never change, screenplay included (only refund bookkeeping)';
end $$;

-- A dialogue regeneration names its scene and goes through the same lifecycle
-- as any other change (episode 2 is idle here). Everything in the block is
-- rolled back at the end (custom SQLSTATE), so the fixtures stay as they are.
do $$
declare r record;
begin
  begin
    begin
      insert into public.episode_versions
        (episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
      values ('a0000000-0000-4000-8000-0000000e0002', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
              'dialogue', 3, 'fake', 'fake-model-1', 'episode-dialogue-v1', 'episode-dialogue-v1');
      raise exception 'FAIL: a dialogue regeneration without its scene was accepted';
    exception when check_violation then null;
    end;
    begin
      insert into public.episode_versions (episode_id, user_id, request_id, kind, target, credits_charged, schema_version)
      values ('a0000000-0000-4000-8000-0000000e0002', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
              'dialog', 2, 3, 'episode-dialogue-v1');
      raise exception 'FAIL: an unknown kind was accepted';
    exception when check_violation then null;
    end;

    insert into public.episode_versions
      (id, episode_id, user_id, request_id, kind, target, base_version_id, credits_charged, provider, model,
       prompt_version, schema_version)
    values ('a0000000-0000-4000-8000-0000000f00d1', 'a0000000-0000-4000-8000-0000000e0002',
            'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'dialogue', 2,
            'a0000000-0000-4000-8000-0000000f0021', 3, 'fake', 'fake-model-1', 'episode-dialogue-v1', 'episode-dialogue-v1');
    select * into r from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f00d1';
    assert r.status = 'processing' and r.kind = 'dialogue' and r.target = 2, 'a dialogue regeneration starts as processing';
    -- One change per episode: a dialogue rewrite blocks the episode like any other.
    begin
      insert into public.episode_versions (episode_id, user_id, request_id, kind, target, schema_version)
      values ('a0000000-0000-4000-8000-0000000e0002', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
              'scene', 1, 'v1');
      raise exception 'FAIL: a second change ran beside a dialogue regeneration';
    exception when unique_violation then null;
    end;

    update public.episode_versions
    set status = 'completed', content = '{"title": "e2", "scenes": [2]}', script_text = 'EPISODE 2 — NEW DIALOGUE'
    where id = 'a0000000-0000-4000-8000-0000000f00d1';
    select * into r from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f00d1';
    assert r.version_number = 2, 'a dialogue regeneration is numbered like any version';
    assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0002')
           = 'a0000000-0000-4000-8000-0000000f00d1', 'its completion makes it current';
    begin
      update public.episode_versions set target = 3 where id = 'a0000000-0000-4000-8000-0000000f00d1';
      raise exception 'FAIL: a settled dialogue regeneration changed its scene';
    exception when check_violation then null;
    end;
    begin
      update public.episode_versions set kind = 'scene' where id = 'a0000000-0000-4000-8000-0000000f00d1';
      raise exception 'FAIL: a settled dialogue regeneration changed its kind';
    exception when check_violation then null;
    end;
    raise exception 'roll back the dialogue fixtures' using errcode = 'DLG01';
  exception when sqlstate 'DLG01' then null;
  end;
  assert not exists (select 1 from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f00d1'),
    'the dialogue fixtures were rolled back';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0002')
         = 'a0000000-0000-4000-8000-0000000f0021', 'episode 2 is as it was';
  raise notice 'PASS a dialogue regeneration names its scene, runs alone, is numbered, made current and then immutable';
end $$;

-- V5: a rewrite of episode 1 that stays processing (for the checks below and the RLS tests).
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, base_version_id, credits_charged, provider, model,
   prompt_version, schema_version)
values ('a0000000-0000-4000-8000-0000000f0005', 'a0000000-0000-4000-8000-0000000e0001',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode',
        'a0000000-0000-4000-8000-0000000f0004', 10, 'fake', 'fake-model-1', 'episode-script-v1', 'episode-script-v1');

-- Integrity checks on script changes (on the processing V5).
do $$
declare
  stmt text;
  violations text[] := array[
    $q$ kind = 'story' $q$,
    $q$ kind = 'video' $q$,
    $q$ target = 1 $q$,
    $q$ kind = 'scene' $q$,
    $q$ kind = 'scene', target = 0 $q$,
    $q$ kind = 'scene', target = 21 $q$,
    $q$ kind = 'dialogue' $q$,
    $q$ kind = 'dialogue', target = 0 $q$,
    $q$ kind = 'dialogue', target = 21 $q$,
    $q$ kind = 'dialog', target = 1 $q$,
    $q$ kind = 'Dialogue', target = 1 $q$,
    $q$ kind = 'lines', target = 1 $q$,
    $q$ kind = 'edit' $q$,
    $q$ kind = 'edit', credits_charged = 0 $q$,
    $q$ status = 'done' $q$,
    $q$ status = 'completed' $q$,
    $q$ status = 'completed', content = '[]'::jsonb, script_text = 'x' $q$,
    $q$ status = 'completed', content = '{"title": "x"}' $q$,
    $q$ status = 'completed', script_text = 'x' $q$,
    $q$ status = 'failed' $q$,
    $q$ direction = repeat('d', 501) $q$,
    $q$ script_text = '' $q$,
    $q$ script_text = repeat('s', 40001) $q$,
    $q$ content = jsonb_build_object('blob', repeat(md5(random()::text), 12000)) $q$,
    $q$ error_code = repeat('E', 65) $q$,
    $q$ credits_charged = -1 $q$,
    $q$ provider = repeat('p', 41) $q$,
    $q$ model = repeat('m', 101) $q$,
    $q$ prompt_version = '' $q$,
    $q$ prompt_version = repeat('v', 41) $q$,
    $q$ schema_version = '' $q$,
    $q$ schema_version = repeat('v', 41) $q$,
    $q$ input_tokens = -1 $q$,
    $q$ output_tokens = -1 $q$,
    $q$ latency_ms = -1 $q$,
    $q$ version_number = 0 $q$
  ];
begin
  foreach stmt in array violations loop
    begin
      execute format('update public.episode_versions set %s where id = %L', stmt, 'a0000000-0000-4000-8000-0000000f0005');
      raise exception 'FAIL: constraint accepted: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;
  begin
    update public.episode_versions set schema_version = null where id = 'a0000000-0000-4000-8000-0000000f0005';
    raise exception 'FAIL: a change without a schema version';
  exception when not_null_violation then null;
  end;
  -- Boundaries that are allowed.
  update public.episode_versions set direction = repeat('d', 500), script_text = repeat('s', 40000)
  where id = 'a0000000-0000-4000-8000-0000000f0005';
  -- A scene or its dialogue, with the scene they rewrite (then back to the rewrite it is).
  update public.episode_versions set kind = 'dialogue', target = 1 where id = 'a0000000-0000-4000-8000-0000000f0005';
  update public.episode_versions set kind = 'dialogue', target = 20 where id = 'a0000000-0000-4000-8000-0000000f0005';
  update public.episode_versions set kind = 'scene', target = 12 where id = 'a0000000-0000-4000-8000-0000000f0005';
  update public.episode_versions set kind = 'episode', target = null where id = 'a0000000-0000-4000-8000-0000000f0005';
  update public.episode_versions set direction = null, script_text = null
  where id = 'a0000000-0000-4000-8000-0000000f0005';
  assert (select status from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0005') = 'processing';
  raise notice 'PASS kind/target, status, content, screenplay, size and length checks reject invalid changes';
end $$;

-- A version belongs to an episode of the same user.
do $$
begin
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0003', 'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(),
            'episode', 'v1');
    raise exception 'FAIL: Bob''s version on Alice''s episode';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values (gen_random_uuid(), 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 'v1');
    raise exception 'FAIL: version of a missing episode';
  exception when foreign_key_violation then null;
  end;
  raise notice 'PASS a version can only belong to an episode of the same user';
end $$;

-- Alice's second story, episode 1: two completed versions (W1, W2), nothing running.
insert into public.episode_versions (id, episode_id, user_id, request_id, kind, credits_charged, schema_version)
values ('a0000000-0000-4000-8000-0000000f0031', 'a0000000-0000-4000-8000-0000000e0003',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 10, 'episode-script-v1');
update public.episode_versions set status = 'completed', content = '{"title": "w1"}', script_text = 'W1'
where id = 'a0000000-0000-4000-8000-0000000f0031';
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, base_version_id, credits_charged, schema_version)
values ('a0000000-0000-4000-8000-0000000f0032', 'a0000000-0000-4000-8000-0000000e0003',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'edit',
        'a0000000-0000-4000-8000-0000000f0031', 0, 'episode-script-v1');
update public.episode_versions set status = 'completed', content = '{"title": "w1"}', script_text = 'W2'
where id = 'a0000000-0000-4000-8000-0000000f0032';

-- The service role can't point an episode at an unusable version either.
do $$
declare hint text;
begin
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0003'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version set to a failed version';
  exception when check_violation then null;
  end;
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0005'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version set to a processing version';
  exception when check_violation then null;
  end;
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0021'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version set to another episode''s version';
  exception when check_violation or foreign_key_violation then null;
  end;
  begin
    update public.episodes set current_version_id = gen_random_uuid()
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version set to a missing version';
  exception when check_violation or foreign_key_violation then null;
  end;
  -- While V5 runs, even a valid choice is refused (its completion would replace it), with the hint the app maps.
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0001'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version changed while a change runs';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    assert hint = 'episode_generation_running', 'the refusal carries the episode_generation_running hint';
  end;
  begin
    update public.episodes set current_version_id = null where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version cleared while a change runs';
  exception when raise_exception then null;
  end;
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0001')
         = 'a0000000-0000-4000-8000-0000000f0004', 'rejected changes change nothing';
  -- With nothing running, an earlier version can be made current again (and back).
  update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0031'
  where id = 'a0000000-0000-4000-8000-0000000e0003';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0003')
         = 'a0000000-0000-4000-8000-0000000f0031';
  update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0032'
  where id = 'a0000000-0000-4000-8000-0000000e0003';
  raise notice 'PASS the current version is a completed version of the same episode, unchanged while a change runs';
end $$;

-- An episode keeps at most 100 versions (free edits can't grow storage without
-- bound). Failed attempts don't count (scripts/db/hardening-test.sql).
do $$
declare
  ep uuid := 'a0000000-0000-4000-8000-0000000e0009';
  v uuid;
  hint text;
begin
  insert into public.episodes (id, story_id, user_id, episode_number)
  values (ep, 'a0000000-0000-4000-8000-0000000005a2', 'a1a1a1a1-0000-4000-8000-000000000001', 9);
  for i in 1..100 loop
    insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, schema_version)
    values (ep, 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'edit', 0, 'episode-script-v1')
    returning id into v;
    update public.episode_versions set status = 'completed', content = '{"title": "edit"}', script_text = 'EDIT'
    where id = v;
  end loop;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, schema_version)
    values (ep, 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'edit', 0, 'episode-script-v1');
    raise exception 'FAIL: a 101st version was accepted';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    if hint is distinct from 'episode_version_limit' then raise; end if;
  end;
  -- Leave the fixtures as later checks expect them.
  delete from public.episodes where id = ep;
  raise notice 'PASS an episode keeps at most 100 versions';
end $$;

-- Bob's episode: two completed versions (the first reuses Alice's request id: the key is per user).
insert into public.episode_versions (id, episode_id, user_id, request_id, kind, credits_charged, schema_version)
values ('b0000000-0000-4000-8000-0000000f0001', 'b0000000-0000-4000-8000-0000000e0001',
        'b2b2b2b2-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000001', 'episode', 10,
        'episode-script-v1');
update public.episode_versions set status = 'completed', content = '{"title": "bob"}', script_text = 'BOB 1'
where id = 'b0000000-0000-4000-8000-0000000f0001';
insert into public.episode_versions
  (id, episode_id, user_id, request_id, kind, target, base_version_id, credits_charged, schema_version)
values ('b0000000-0000-4000-8000-0000000f0002', 'b0000000-0000-4000-8000-0000000e0001',
        'b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'scene', 1,
        'b0000000-0000-4000-8000-0000000f0001', 3, 'episode-script-v1');
update public.episode_versions set status = 'completed', content = '{"title": "bob 2"}', script_text = 'BOB 2'
where id = 'b0000000-0000-4000-8000-0000000f0002';

-- ------------------------------------------------------------ RLS: Alice
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  assert (select count(*) from public.episodes) = 3, 'Alice sees her three episodes';
  assert not exists (select 1 from public.episodes where user_id <> 'a1a1a1a1-0000-4000-8000-000000000001'),
    'Alice sees no one else''s episodes';
  assert not exists (select 1 from public.episodes where id = 'b0000000-0000-4000-8000-0000000e0001'),
    'Alice cannot look up Bob''s episode by id';
  assert (select count(*) from public.episode_versions) = 8, 'Alice sees her eight versions';
  assert not exists (select 1 from public.episode_versions where id = 'b0000000-0000-4000-8000-0000000f0001'),
    'Alice cannot look up Bob''s versions by id';
  assert not exists (select 1 from public.episode_versions where episode_id = 'b0000000-0000-4000-8000-0000000e0001');
  assert (select script_text from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0004')
         = 'My own cut.', 'Alice reads her screenplay';
  perform id, user_id, story_id, episode_number, current_version_id, created_at, updated_at from public.episodes;
  perform id, episode_id, user_id, kind, target, base_version_id, story_version_id, version_number, status, direction,
          content, script_text, error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at
  from public.episode_versions;
  raise notice 'PASS users read only their own episodes and versions';
end $$;

do $$
declare col text;
begin
  foreach col in array array['request_id', 'provider', 'model', 'prompt_version', 'schema_version',
                             'input_tokens', 'output_tokens', 'latency_ms'] loop
    begin
      execute format('select %I from public.episode_versions', col);
      raise exception 'FAIL: user read internal column %', col;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform * from public.episode_versions;
    raise exception 'FAIL: user selected every version column';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot read versions'' request ids, provider, model, prompt/schema versions or token usage';
end $$;

-- Choosing the current version (restore).
do $$
declare
  n integer;
  hint text;
begin
  -- Episode 3 has nothing running: Alice restores its earlier completed version.
  update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0031'
  where id = 'a0000000-0000-4000-8000-0000000e0003';
  get diagnostics n = row_count;
  assert n = 1, 'Alice restores an earlier completed version';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0003')
         = 'a0000000-0000-4000-8000-0000000f0031';

  -- Episode 1 has a change running (V5): a valid restore waits until it's done.
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0001'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version changed while a change runs';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    assert hint = 'episode_generation_running';
  end;
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0003'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version set to a failed version';
  exception when check_violation then null;
  end;
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0005'
    where id = 'a0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: current version set to a processing version';
  exception when check_violation then null;
  end;
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0021'
    where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: current version set to a version of another episode';
  exception when check_violation or foreign_key_violation then null;
  end;
  begin
    update public.episodes set current_version_id = 'b0000000-0000-4000-8000-0000000f0002'
    where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: current version set to another user''s version';
  exception when check_violation or foreign_key_violation then null;
  end;
  begin
    update public.episodes set current_version_id = gen_random_uuid() where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: current version set to a missing version';
  exception when check_violation or foreign_key_violation then null;
  end;
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0001')
         = 'a0000000-0000-4000-8000-0000000f0004', 'rejected restores change nothing';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0003')
         = 'a0000000-0000-4000-8000-0000000f0031';

  update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0001'
  where id = 'b0000000-0000-4000-8000-0000000e0001';
  get diagnostics n = row_count;
  assert n = 0, 'Alice cannot restore versions of Bob''s episode';
  raise notice 'PASS users can make only a completed version of the same episode current, and not while it changes';
end $$;

do $$
begin
  begin
    update public.episodes set episode_number = 9 where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: user renumbered an episode';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episodes set story_id = 'a0000000-0000-4000-8000-0000000005a1'
    where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: user moved an episode to another story';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episodes set user_id = 'b2b2b2b2-0000-4000-8000-000000000002'
    where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: user changed an episode''s owner';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episodes set created_at = now() - interval '1 year' where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: user changed created_at';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episodes set id = gen_random_uuid() where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: user changed an episode id';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0003';
    raise exception 'FAIL: user deleted an episode';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot renumber, move, re-own or delete episodes';
end $$;

-- No writes to versions at all.
do $$
begin
  begin
    insert into public.episode_versions
      (episode_id, user_id, request_id, kind, status, content, script_text, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0003', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
            'edit', 'completed', '{}', 'Free script', 'v1');
    raise exception 'FAIL: user inserted a version';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episode_versions set script_text = 'Rewritten in place'
    where id = 'a0000000-0000-4000-8000-0000000f0031';
    raise exception 'FAIL: user rewrote a screenplay';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episode_versions set content = '{"title": "free"}' where id = 'a0000000-0000-4000-8000-0000000f0005';
    raise exception 'FAIL: user wrote generated content';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episode_versions set credits_refunded = false, credits_charged = 0;
    raise exception 'FAIL: user changed credit bookkeeping';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episode_versions set status = 'failed', error_code = 'X' where id = 'a0000000-0000-4000-8000-0000000f0005';
    raise exception 'FAIL: user changed a version status';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0005';
    raise exception 'FAIL: user deleted a version';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot insert, update or delete versions';
end $$;

-- ----------------------------------------------------------------- RLS: Bob
select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null

do $$
declare n integer;
begin
  assert (select count(*) from public.episodes) = 1, 'Bob sees only his episode';
  assert (select id from public.episodes) = 'b0000000-0000-4000-8000-0000000e0001';
  assert (select count(*) from public.episode_versions) = 2, 'Bob sees only his versions';
  assert not exists (select 1 from public.episode_versions where episode_id = 'a0000000-0000-4000-8000-0000000e0001');

  update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0032'
  where id = 'a0000000-0000-4000-8000-0000000e0003';
  get diagnostics n = row_count;
  assert n = 0, 'Bob cannot restore versions of Alice''s episode';
  begin
    update public.episodes set current_version_id = 'a0000000-0000-4000-8000-0000000f0002'
    where id = 'b0000000-0000-4000-8000-0000000e0001';
    raise exception 'FAIL: Bob pointed his episode at Alice''s version';
  exception when check_violation or foreign_key_violation then null;
  end;
  update public.episodes set current_version_id = 'b0000000-0000-4000-8000-0000000f0001'
  where id = 'b0000000-0000-4000-8000-0000000e0001';
  get diagnostics n = row_count;
  assert n = 1, 'Bob restores his own earlier version';
  raise notice 'PASS another user sees and changes only their own episodes and versions';
end $$;

-- ---------------------------------------------------------------- RLS: anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform id from public.episodes;
    raise exception 'FAIL: anon read episodes';
  exception when insufficient_privilege then null;
  end;
  begin
    perform id from public.episode_versions;
    raise exception 'FAIL: anon read episode versions';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.episodes set current_version_id = null;
    raise exception 'FAIL: anon updated episodes';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values ('a0000000-0000-4000-8000-0000000e0003', 'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
            'edit', 'v1');
    raise exception 'FAIL: anon inserted a version';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to episodes or versions';
end $$;

-- ------------------------------------------------------------------ Deletion
-- A claim that never started (e.g. not enough credits) is deleted by the server.
reset role;
set local role service_role;
insert into public.episode_versions (id, episode_id, user_id, request_id, kind, credits_charged, schema_version)
values ('a0000000-0000-4000-8000-0000000f0039', 'a0000000-0000-4000-8000-0000000e0003',
        'a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'episode', 10, 'episode-script-v1');
delete from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0039' and status = 'processing';
do $$
begin
  assert not exists (select 1 from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0039'),
    'the unstarted claim is gone';
  assert (select current_version_id from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0003')
         = 'a0000000-0000-4000-8000-0000000f0031', 'the current version is unchanged';
  raise notice 'PASS the server deletes a claim that never started';
end $$;

reset role;

-- Deleting a story version the scripts were written from keeps the (settled) scripts.
delete from public.story_versions where id = 'a0000000-0000-4000-8000-00000000f5a1';
do $$
begin
  assert (select count(*) from public.episode_versions where episode_id = 'a0000000-0000-4000-8000-0000000e0001') = 5,
    'episode versions survive the story version they were written from';
  assert (select story_version_id from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0004') is null,
    'story_version_id is cleared on a settled version';
  assert not exists (select 1 from public.episode_versions
                      where story_version_id = 'a0000000-0000-4000-8000-00000000f5a1'), 'story_version_id is cleared';
  assert (select content from public.episode_versions where id = 'a0000000-0000-4000-8000-0000000f0001')
         = '{"title": "v1", "scenes": []}'::jsonb, 'the settled script is unchanged';
  raise notice 'PASS deleting a story version keeps the scripts written from it';
end $$;

-- Deleting a story (server-side) removes its episodes and their versions.
delete from public.stories where id = 'a0000000-0000-4000-8000-0000000005a2';
do $$
begin
  assert not exists (select 1 from public.episodes where id = 'a0000000-0000-4000-8000-0000000e0003'),
    'a story''s episodes are deleted with it';
  assert not exists (select 1 from public.episode_versions where episode_id = 'a0000000-0000-4000-8000-0000000e0003'),
    'their versions are deleted too';
  assert (select count(*) from public.episodes where story_id = 'a0000000-0000-4000-8000-0000000005a1') = 2,
    'other stories'' episodes are untouched';
  assert (select count(*) from public.episode_versions where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 6;
  raise notice 'PASS deleting a story removes its episodes and versions';
end $$;

-- ------------------------------------------------------- Account deletion
delete from auth.users where id = 'b2b2b2b2-0000-4000-8000-000000000002';
do $$
begin
  assert not exists (select 1 from public.episodes where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'Bob''s episodes are deleted with his account';
  assert not exists (select 1 from public.episode_versions where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'Bob''s versions are deleted with his account';
  assert (select count(*) from public.episodes where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 2,
    'other users'' episodes are untouched';
  raise notice 'PASS deleting a user removes their episodes and versions';
end $$;

-- Alice still has a change running (V5), current and base versions.
delete from auth.users where id = 'a1a1a1a1-0000-4000-8000-000000000001';
do $$
begin
  assert not exists (select 1 from public.episodes), 'no episodes are left';
  assert not exists (select 1 from public.episode_versions), 'no versions are left';
  raise notice 'PASS deleting a user with versioned episodes (current, base and running versions) cascades cleanly';
end $$;

rollback;
