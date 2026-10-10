-- Production-hardening schema tests (supabase/migrations/20261009120000_hardening.sql):
-- raw length bounds on user-writable text, per-user caps on projects and
-- stories, the offered episode lengths, the settled-analysis guard, the
-- episode version cap (failed attempts don't count), the new indexes, and
-- re-applying the migration over existing rows that violate a new check.
-- Runs in a rolled-back transaction. Concurrent inserts at the caps are
-- covered by scripts/db/hardening-concurrency.sh.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

do $$
begin
  assert (select count(*) from pg_constraint
           where connamespace = 'public'::regnamespace and convalidated
             and conname in ('projects_name_raw_length', 'stories_title_raw_length', 'stories_premise_raw_length',
                             'drama_analyses_title_raw_length', 'stories_episode_length_offered')) = 5,
    'all new checks are validated on a clean database';
  raise notice 'PASS the new checks are present and validated';
end $$;


-- -------------------------------------------------- raw length bounds (Alice)
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
declare
  stmt text;
  violations text[] := array[
    -- Trailing whitespace used to pass: only btrim(value) was measured.
    $q$ insert into public.projects (user_id, name) values (auth.uid(), 'x' || repeat(' ', 5000)) $q$,
    $q$ insert into public.projects (user_id, name) values (auth.uid(), repeat('n', 101)) $q$,
    $q$ insert into public.projects (user_id, name) values (auth.uid(), '   ') $q$,
    $q$ insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
        values (auth.uid(), gen_random_uuid(), 'T' || repeat(' ', 5000), repeat('p', 30), 5, 60) $q$,
    $q$ insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
        values (auth.uid(), gen_random_uuid(), 'T', repeat('p', 30) || repeat(' ', 5000), 5, 60) $q$,
    $q$ insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
        values (auth.uid(), gen_random_uuid(), 'T', repeat('p', 4001), 5, 60) $q$
  ];
begin
  foreach stmt in array violations loop
    begin
      execute stmt;
      raise exception 'FAIL: accepted: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;
  raise notice 'PASS project names and story titles/premises are bounded on the stored value';
end $$;

with created as (
  insert into public.projects (user_id, name) values (auth.uid(), repeat('n', 100)) returning id
)
select set_config('test.project', (select id::text from created), true) \g /dev/null

with created as (
  insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
  values (auth.uid(), 'c1000000-0000-4000-8000-000000000001', repeat('t', 120), repeat('p', 4000), 5, 60)
  returning id
)
select set_config('test.story', (select id::text from created), true) \g /dev/null

do $$
begin
  begin
    update public.projects set name = 'Renamed' || repeat(' ', 100) where id = current_setting('test.project')::uuid;
    raise exception 'FAIL: an update padded the project name';
  exception when check_violation then null;
  end;
  begin
    update public.stories set title = 'Renamed' || repeat(' ', 200) where id = current_setting('test.story')::uuid;
    raise exception 'FAIL: an update padded the story title';
  exception when check_violation then null;
  end;
  -- Values at the limits, and the app's trimmed edits, are fine.
  update public.projects set name = 'Renamed', description = repeat('d', 2000)
  where id = current_setting('test.project')::uuid;
  update public.stories set title = 'Renamed', premise = repeat('q', 20) where id = current_setting('test.story')::uuid;
  raise notice 'PASS values at the limits are accepted; padded updates are rejected';
end $$;


-- ----------------------------------------------- offered episode lengths only
do $$
declare
  len integer;
begin
  foreach len in array array[29, 30, 45, 61, 240, 600, 601] loop
    begin
      update public.stories set episode_length_seconds = len where id = current_setting('test.story')::uuid;
      raise exception 'FAIL: episode length % accepted', len;
    exception when check_violation then null;
    end;
  end loop;
  foreach len in array array[60, 90, 120, 180] loop
    update public.stories set episode_length_seconds = len where id = current_setting('test.story')::uuid;
  end loop;
  begin
    insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
    values (auth.uid(), gen_random_uuid(), 'Odd length', repeat('p', 30), 5, 45);
    raise exception 'FAIL: a story with a 45 s episode length was created';
  exception when check_violation then null;
  end;
  raise notice 'PASS episode_length_seconds accepts only 60, 90, 120 and 180';
end $$;


-- ------------------------------------------------------------- project cap
-- 499 more (500 in total) in one statement; the cap counts rows inserted
-- earlier in the same statement too.
insert into public.projects (user_id, name) select auth.uid(), 'Project ' || g from generate_series(1, 499) g;

do $$
declare
  hint text;
begin
  assert (select count(*) from public.projects) = 500, 'Alice has 500 projects';
  begin
    insert into public.projects (user_id, name) values (auth.uid(), 'One too many');
    raise exception 'FAIL: a 501st project was created';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    if hint is distinct from 'project_limit' then raise; end if;
  end;
  begin
    insert into public.projects (user_id, name) select auth.uid(), 'Bulk ' || g from generate_series(1, 3) g;
    raise exception 'FAIL: a bulk insert went past the cap';
  exception when raise_exception then null;
  end;
  assert (select count(*) from public.projects) = 500, 'nothing past the cap was stored';
  -- Existing projects stay usable; deleting one frees a slot.
  update public.projects set status = 'archived' where id = current_setting('test.project')::uuid;
  delete from public.projects where name = 'Project 1';
  insert into public.projects (user_id, name) values (auth.uid(), 'Back under the cap');
  raise notice 'PASS a user can keep at most 500 projects (hint project_limit); existing rows stay usable';
end $$;

-- Another user is unaffected.
select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null
insert into public.projects (user_id, name) values (auth.uid(), 'Bob Drama');
do $$
begin
  assert (select count(*) from public.projects) = 1, 'Bob sees only his project';
  raise notice 'PASS the project cap is per user';
end $$;

-- The cap applies to every writer, and rows over the cap that already exist
-- (inserted before the cap) are left alone.
reset role;
alter table public.projects disable trigger projects_enforce_user_limit;
insert into public.projects (user_id, name)
select 'b2b2b2b2-0000-4000-8000-000000000002', 'Legacy ' || g from generate_series(1, 510) g;
alter table public.projects enable trigger projects_enforce_user_limit;

set local role service_role;
do $$
begin
  begin
    insert into public.projects (user_id, name) values ('b2b2b2b2-0000-4000-8000-000000000002', 'Server-made');
    raise exception 'FAIL: the service role went past the cap';
  exception when raise_exception then null;
  end;
  update public.projects set status = 'archived' where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
  assert (select count(*) from public.projects where user_id = 'b2b2b2b2-0000-4000-8000-000000000002') = 511,
    'existing rows over the cap are kept';
  raise notice 'PASS the cap applies to every role; rows already over it are untouched';
end $$;
reset role;


-- ---------------------------------------------------------------- story cap
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
select auth.uid(), gen_random_uuid(), 'Story ' || g, repeat('p', 20), 5, 90 from generate_series(1, 999) g;

do $$
declare
  hint text;
begin
  assert (select count(*) from public.stories) = 1000, 'Alice has 1000 stories';
  begin
    insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
    values (auth.uid(), gen_random_uuid(), 'One too many', repeat('p', 20), 5, 90);
    raise exception 'FAIL: a 1001st story was created';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    if hint is distinct from 'story_limit' then raise; end if;
  end;
  -- A retried create (same request id) still reaches the unique key, so the
  -- app returns the story it already created instead of a limit error.
  begin
    insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
    values (auth.uid(), 'c1000000-0000-4000-8000-000000000001', 'Retry', repeat('p', 20), 5, 90);
    raise exception 'FAIL: a replayed request id created a story';
  exception when unique_violation then null;
  end;
  assert (select count(*) from public.stories) = 1000, 'nothing past the cap was stored';
  -- Existing stories stay editable at the cap.
  update public.stories set title = 'Still editable' where id = current_setting('test.story')::uuid;
  raise notice 'PASS a user can keep at most 1000 stories (hint story_limit); replays still find their story';
end $$;

select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null
insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
values (auth.uid(), gen_random_uuid(), 'Bob story', repeat('b', 20), 5, 120);
do $$
begin
  assert (select count(*) from public.stories) = 1, 'Bob sees only his story';
  raise notice 'PASS the story cap is per user';
end $$;
reset role;


-- ---------------------------------------------------- settled analysis guard
set local role service_role;

insert into public.drama_analyses
  (id, user_id, project_id, request_id, title, source_text, credits_charged, prompt_version, schema_version)
values
  ('a0000000-0000-4000-8000-00000000da01', 'a1a1a1a1-0000-4000-8000-000000000001',
   current_setting('test.project')::uuid, gen_random_uuid(), 'Completed', 'Source.', 10, 'v1', 'v1'),
  ('a0000000-0000-4000-8000-00000000da02', 'a1a1a1a1-0000-4000-8000-000000000001',
   null, gen_random_uuid(), 'Failed', 'Source.', 10, 'v1', 'v1');

do $$
begin
  begin
    insert into public.drama_analyses (user_id, request_id, title, source_text, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'A' || repeat(' ', 200), 'S', 'v1', 'v1');
    raise exception 'FAIL: a padded analysis title was accepted';
  exception when check_violation then null;
  end;
  -- Processing rows can be settled (and updated while running).
  update public.drama_analyses set model = 'claude-test' where id = 'a0000000-0000-4000-8000-00000000da01';
  update public.drama_analyses set status = 'completed', analysis = '{"overview": {}}'
  where id = 'a0000000-0000-4000-8000-00000000da01';
  update public.drama_analyses set status = 'failed', error_code = 'PROVIDER_ERROR'
  where id = 'a0000000-0000-4000-8000-00000000da02';
  raise notice 'PASS analyses are settled from processing; analysis titles are bounded on the stored value';
end $$;

do $$
declare
  stmt text;
  completed_changes text[] := array[
    $q$ status = 'processing' $q$,
    $q$ status = 'failed', error_code = 'X' $q$,
    $q$ analysis = '{"overview": {"changed": true}}' $q$,
    $q$ analysis = null $q$,
    $q$ error_code = 'LATE' $q$,
    $q$ credits_charged = 0 $q$,
    $q$ credits_refunded = true $q$,
    $q$ request_id = gen_random_uuid() $q$
  ];
  failed_changes text[] := array[
    $q$ status = 'completed', analysis = '{"overview": {}}' $q$,
    $q$ status = 'processing' $q$,
    $q$ error_code = 'OTHER' $q$,
    $q$ credits_charged = 99 $q$
  ];
begin
  foreach stmt in array completed_changes loop
    begin
      execute format('update public.drama_analyses set %s where id = %L', stmt, 'a0000000-0000-4000-8000-00000000da01');
      raise exception 'FAIL: changed a completed analysis: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;
  foreach stmt in array failed_changes loop
    begin
      execute format('update public.drama_analyses set %s where id = %L', stmt, 'a0000000-0000-4000-8000-00000000da02');
      raise exception 'FAIL: changed a failed analysis: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;

  -- Refund bookkeeping on a failed analysis: false → true only (repeatable).
  update public.drama_analyses set credits_refunded = true where id = 'a0000000-0000-4000-8000-00000000da02';
  update public.drama_analyses set credits_refunded = true where id = 'a0000000-0000-4000-8000-00000000da02';
  begin
    update public.drama_analyses set credits_refunded = false where id = 'a0000000-0000-4000-8000-00000000da02';
    raise exception 'FAIL: un-refunded a failed analysis';
  exception when check_violation then null;
  end;
  raise notice 'PASS a settled analysis never changes; only a failed one''s refund flag goes false -> true';
end $$;

-- Deleting the project still unlinks a settled analysis (ON DELETE SET NULL).
reset role;
delete from public.projects where id = current_setting('test.project')::uuid;
do $$
begin
  assert (select project_id from public.drama_analyses where id = 'a0000000-0000-4000-8000-00000000da01') is null,
    'the completed analysis is unlinked from the deleted project';
  assert (select status from public.drama_analyses where id = 'a0000000-0000-4000-8000-00000000da01') = 'completed';
  raise notice 'PASS deleting a project unlinks its settled analyses';
end $$;


-- ------------------------------------------------------- episode version cap
-- Bob's story with a completed version, and one episode of it.
set local role service_role;
insert into public.story_versions (id, story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
select 'b0000000-0000-4000-8000-00000000f5b1', s.id, s.user_id, gen_random_uuid(), 'story', '{}', 'v1', 'v1'
  from public.stories s where s.user_id = 'b2b2b2b2-0000-4000-8000-000000000002';
update public.story_versions set status = 'completed', content = '{"bible": {}, "outline": {"episodes": []}}'
where id = 'b0000000-0000-4000-8000-00000000f5b1';
insert into public.episodes (id, story_id, user_id, episode_number)
select 'b0000000-0000-4000-8000-0000000e0001', s.id, s.user_id, 1
  from public.stories s where s.user_id = 'b2b2b2b2-0000-4000-8000-000000000002';

do $$
declare
  ep uuid := 'b0000000-0000-4000-8000-0000000e0001';
  bob uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
  v uuid;
  hint text;
begin
  -- 100 failed attempts no longer lock the episode.
  for i in 1..100 loop
    insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, schema_version)
    values (ep, bob, gen_random_uuid(), 'episode', 10, 'episode-script-v1')
    returning id into v;
    update public.episode_versions set status = 'failed', error_code = 'PROVIDER_ERROR', credits_refunded = true
    where id = v;
  end loop;
  insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, schema_version)
  values (ep, bob, gen_random_uuid(), 'episode', 10, 'episode-script-v1')
  returning id into v;
  update public.episode_versions set status = 'completed', content = '{"title": "ok"}', script_text = 'OK'
  where id = v;
  assert (select current_version_id from public.episodes where id = ep) = v,
    'a generation after 100 failures completes and becomes current';

  -- 100 kept (processing or completed) versions is still the cap.
  for i in 2..100 loop
    insert into public.episode_versions (episode_id, user_id, request_id, kind, base_version_id, schema_version)
    values (ep, bob, gen_random_uuid(), 'edit', v, 'episode-script-v1')
    returning id into v;
    update public.episode_versions set status = 'completed', content = '{"title": "edit"}', script_text = 'EDIT'
    where id = v;
  end loop;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, schema_version)
    values (ep, bob, gen_random_uuid(), 'edit', 'episode-script-v1');
    raise exception 'FAIL: a 101st kept version was accepted';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    if hint is distinct from 'episode_version_limit' then raise; end if;
  end;
  raise notice 'PASS failed attempts do not count toward the 100-version cap; kept versions do';
end $$;

-- Failed attempts have their own, higher bound (1,000), so the table stays bounded.
do $$
declare
  ep uuid := 'b0000000-0000-4000-8000-0000000e0002';
  bob uuid := 'b2b2b2b2-0000-4000-8000-000000000002';
  v uuid;
  hint text;
begin
  insert into public.episodes (id, story_id, user_id, episode_number)
  select ep, s.id, s.user_id, 2 from public.stories s where s.user_id = bob;
  for i in 1..1000 loop
    insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, schema_version)
    values (ep, bob, gen_random_uuid(), 'episode', 10, 'episode-script-v1')
    returning id into v;
    update public.episode_versions set status = 'failed', error_code = 'PROVIDER_ERROR', credits_refunded = true
    where id = v;
  end loop;
  begin
    insert into public.episode_versions (episode_id, user_id, request_id, kind, credits_charged, schema_version)
    values (ep, bob, gen_random_uuid(), 'episode', 10, 'episode-script-v1');
    raise exception 'FAIL: an attempt after 1000 failures was accepted';
  exception when raise_exception then
    get stacked diagnostics hint = pg_exception_hint;
    if hint is distinct from 'episode_version_limit' then raise; end if;
  end;
  raise notice 'PASS an episode keeps at most 1000 failed attempts';
end $$;
reset role;


-- ------------------------------------------------------------------ indexes
-- Each index exactly as the migration defines it (a refactor that recreates
-- one under the same name with other columns must fail here), valid, and
-- used the way it's meant to be.
do $$
declare
  expected record;
  actual text;
begin
  for expected in
    select * from (values
      ('story_versions_base_version_idx',
       'CREATE INDEX story_versions_base_version_idx ON public.story_versions USING btree (base_version_id) WHERE (base_version_id IS NOT NULL)'),
      ('episode_versions_base_version_idx',
       'CREATE INDEX episode_versions_base_version_idx ON public.episode_versions USING btree (base_version_id) WHERE (base_version_id IS NOT NULL)'),
      ('episode_versions_story_version_idx',
       'CREATE INDEX episode_versions_story_version_idx ON public.episode_versions USING btree (story_version_id) WHERE (story_version_id IS NOT NULL)'),
      ('stories_user_created_idx',
       'CREATE INDEX stories_user_created_idx ON public.stories USING btree (user_id, created_at DESC, id DESC)')
    ) v (name, def)
  loop
    actual := pg_get_indexdef(to_regclass('public.' || expected.name));
    if actual is distinct from expected.def then
      raise exception 'FAIL index %: expected "%", got "%"', expected.name, expected.def, coalesce(actual, 'no such index');
    end if;
    if not (select indisvalid and indisready from pg_index where indexrelid = ('public.' || expected.name)::regclass) then
      raise exception 'FAIL index % is not valid', expected.name;
    end if;
  end loop;
  raise notice 'PASS the four indexes have their intended definitions';
end $$;

-- `plan_of(query)`: the whole EXPLAIN (costs off) text of a query.
create function pg_temp.plan_of(query text)
returns text
language plpgsql
as $$
declare
  line text;
  plan text := '';
begin
  for line in execute 'explain (costs off) ' || query loop
    plan := plan || line || E'\n';
  end loop;
  return plan;
end;
$$;

do $$
declare
  lookup record;
  plan text;
begin
  -- The lookups the ON DELETE SET NULL keys run when a version is deleted: an
  -- index condition on the key itself (not a full index scan with a filter).
  set local enable_seqscan = off;
  set local enable_bitmapscan = off;
  for lookup in
    select * from (values
      ('story_versions', 'base_version_id', 'story_versions_base_version_idx'),
      ('episode_versions', 'base_version_id', 'episode_versions_base_version_idx'),
      ('episode_versions', 'story_version_id', 'episode_versions_story_version_idx')
    ) v (tbl, col, idx)
  loop
    plan := pg_temp.plan_of(format(
      'select 1 from public.%I where %I = %L', lookup.tbl, lookup.col, 'b0000000-0000-4000-8000-00000000f5b1'));
    if plan !~ ('Index (Only )?Scan using ' || lookup.idx || ' ') or plan !~ ('Index Cond: \(' || lookup.col || ' = ') then
      raise exception 'FAIL %.% lookups don''t use % on the key: %', lookup.tbl, lookup.col, lookup.idx, plan;
    end if;
  end loop;

  -- The stories list: one user's newest first, with the (created_at, id)
  -- cursor, read in index order. Sorting stays enabled, so a plan that needs
  -- a Sort (an index without the created_at, id order) fails.
  plan := pg_temp.plan_of($e$
    select id from public.stories
     where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'
       and (created_at < now() or (created_at = now() and id < 'ffffffff-ffff-4fff-bfff-ffffffffffff'))
     order by created_at desc, id desc
     limit 21
  $e$);
  if plan !~ 'Index (Only )?Scan using stories_user_created_idx ' or plan !~ 'Index Cond: \(+user_id = ' or plan ~ 'Sort' then
    raise exception 'FAIL the stories list isn''t read in stories_user_created_idx order: %', plan;
  end if;
  reset enable_seqscan;
  reset enable_bitmapscan;
  raise notice 'PASS foreign-key lookups and the stories list are served by indexes';
end $$;


-- ------------------------------------- re-applying over rows that violate a check
-- A database that already holds a row a new check rejects (only possible
-- through direct writes before this migration): re-running the migration
-- must not fail. The check stays NOT VALID — still enforced for new and
-- changed rows — and the existing row is kept.
alter table public.stories drop constraint stories_episode_length_offered;
insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
values ('b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'Legacy length', repeat('l', 20), 5, 45);

set local client_min_messages = error;
\ir ../../supabase/migrations/20261009120000_hardening.sql
reset client_min_messages;

do $$
begin
  assert (select not convalidated from pg_constraint
           where conname = 'stories_episode_length_offered' and conrelid = 'public.stories'::regclass),
    'the check is kept NOT VALID while an existing row violates it';
  assert (select count(*) from pg_constraint
           where connamespace = 'public'::regnamespace and convalidated
             and conname in ('projects_name_raw_length', 'stories_title_raw_length', 'stories_premise_raw_length',
                             'drama_analyses_title_raw_length')) = 4,
    'checks without violations are validated';
  assert exists (select 1 from public.stories where title = 'Legacy length'), 'the existing row is kept';
  begin
    insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
    values ('b2b2b2b2-0000-4000-8000-000000000002', gen_random_uuid(), 'New odd length', repeat('l', 20), 5, 45);
    raise exception 'FAIL: a NOT VALID check let a new violating row in';
  exception when check_violation then null;
  end;
  assert (select count(*) from pg_trigger
           where tgname in ('projects_enforce_user_limit', 'stories_enforce_user_limit', 'drama_analyses_guard')) = 3,
    're-applying keeps exactly one of each trigger';
  raise notice 'PASS re-applying the migration over violating rows keeps them and still enforces the check';
end $$;

rollback;
