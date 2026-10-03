-- Drama Analyzer schema tests: idempotency key, project ownership (composite
-- foreign key), integrity checks, generated columns, RLS and deletion
-- behaviour. Runs in a rolled-back transaction. Credit movements for analyses
-- go through the credit functions, which credits-test.sql already covers.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test');

-- Projects (as superuser): one each, plus a spare for Alice.
insert into public.projects (id, user_id, name) values
  ('a0000000-0000-4000-8000-0000000000a1', 'a1a1a1a1-0000-4000-8000-000000000001', 'Alice Drama'),
  ('a0000000-0000-4000-8000-0000000000a9', 'a1a1a1a1-0000-4000-8000-000000000001', 'Alice Spare'),
  ('b0000000-0000-4000-8000-0000000000b1', 'b2b2b2b2-0000-4000-8000-000000000002', 'Bob Drama');

-- Trusted server code (lib/analyzer/repository.ts) runs as service_role.
set local role service_role;

-- ------------------------------------------------------------ Valid rows
insert into public.drama_analyses
  (id, user_id, project_id, request_id, title, source_kind, genre, source_text,
   credits_charged, provider, model, prompt_version, schema_version)
values
  -- Alice, linked to her project, still processing.
  ('a0000000-0000-4000-8000-0000000000a2', 'a1a1a1a1-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-0000000000a1', 'c0000000-0000-4000-8000-000000000001',
   'Signed in Rain', 'transcript', 'romance', E'Rain.\n\n  A courier\tis pushed out of a car.',
   10, 'anthropic', 'claude-test', 'analyzer-v1', 'drama-analysis-v1'),
  -- Alice, no project.
  ('a0000000-0000-4000-8000-0000000000a3', 'a1a1a1a1-0000-4000-8000-000000000001',
   null, 'c0000000-0000-4000-8000-000000000002',
   'Second Draft', 'script', null, repeat('x', 500),
   10, 'anthropic', 'claude-test', 'analyzer-v1', 'drama-analysis-v1'),
  -- Bob, linked to his project. Same request id as Alice's first: the key is per user.
  ('b0000000-0000-4000-8000-0000000000b2', 'b2b2b2b2-0000-4000-8000-000000000002',
   'b0000000-0000-4000-8000-0000000000b1', 'c0000000-0000-4000-8000-000000000001',
   'Bob''s Drama', 'synopsis', null, 'A synopsis.',
   10, 'anthropic', 'claude-test', 'analyzer-v1', 'drama-analysis-v1');

do $$
declare r record;
begin
  select * into r from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a2';
  assert r.status = 'processing', 'status defaults to processing';
  assert not r.credits_refunded, 'credits_refunded defaults to false';
  assert r.analysis is null and r.error_code is null and r.completed_at is null, 'no result yet';
  raise notice 'PASS server code creates analyses; new rows start as processing';
end $$;

-- ------------------------------------------------------ Generated columns
do $$
begin
  assert (select source_preview from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a2')
         = 'Rain. A courier is pushed out of a car.', 'preview collapses whitespace';
  assert (select source_chars from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a2')
         = char_length(E'Rain.\n\n  A courier\tis pushed out of a car.'), 'source_chars counts the stored text';
  assert (select char_length(source_preview) from public.drama_analyses
          where id = 'a0000000-0000-4000-8000-0000000000a3') = 160, 'preview is capped at 160 characters';
  assert (select source_chars from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a3') = 500;

  update public.drama_analyses set source_text = repeat('y', 42) where id = 'a0000000-0000-4000-8000-0000000000a3';
  assert (select source_chars from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a3') = 42,
    'generated columns follow the source';
  assert (select source_preview from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a3')
         = repeat('y', 42);

  begin
    update public.drama_analyses set source_chars = 1 where id = 'a0000000-0000-4000-8000-0000000000a3';
    raise exception 'FAIL: source_chars was written directly';
  exception when generated_always then null;
  end;
  begin
    insert into public.drama_analyses
      (user_id, request_id, title, source_text, source_preview, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'T', 'S', 'forged preview', 'v1', 'v1');
    raise exception 'FAIL: source_preview was written directly';
  exception when generated_always then null;
  end;
  raise notice 'PASS source_preview/source_chars are generated from the source and cannot be forged';
end $$;

-- ------------------------------------------------------------ Idempotency key
do $$
declare n integer;
begin
  begin
    insert into public.drama_analyses (user_id, request_id, title, source_text, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Retry', 'S', 'v1', 'v1');
    raise exception 'FAIL: one request id produced two analyses';
  exception when unique_violation then null;
  end;

  -- The repository claims with ON CONFLICT DO NOTHING: a replay inserts nothing.
  insert into public.drama_analyses (user_id, request_id, title, source_text, prompt_version, schema_version)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Replay', 'S', 'v1', 'v1')
  on conflict (user_id, request_id) do nothing;
  get diagnostics n = row_count;
  assert n = 0, 'a replayed claim inserts nothing';
  assert (select title from public.drama_analyses
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'
            and request_id = 'c0000000-0000-4000-8000-000000000001') = 'Signed in Rain',
    'the original analysis is kept';
  assert (select count(*) from public.drama_analyses where request_id = 'c0000000-0000-4000-8000-000000000001') = 2,
    'the same request id is allowed once per user';

  begin
    insert into public.drama_analyses (user_id, request_id, title, source_text, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', null, 'No key', 'S', 'v1', 'v1');
    raise exception 'FAIL: analysis without a request id';
  exception when not_null_violation then null;
  end;
  raise notice 'PASS (user_id, request_id) is unique; replayed claims insert nothing';
end $$;

-- -------------------------------------------------------- Project ownership
do $$
begin
  begin
    insert into public.drama_analyses
      (user_id, project_id, request_id, title, source_text, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-0000000000b1',
            gen_random_uuid(), 'Into Bob''s project', 'S', 'v1', 'v1');
    raise exception 'FAIL: analysis attached to another user''s project';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.drama_analyses
      (user_id, project_id, request_id, title, source_text, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(),
            gen_random_uuid(), 'Into nowhere', 'S', 'v1', 'v1');
    raise exception 'FAIL: analysis attached to a missing project';
  exception when foreign_key_violation then null;
  end;
  begin
    update public.drama_analyses set project_id = 'b0000000-0000-4000-8000-0000000000b1'
    where id = 'a0000000-0000-4000-8000-0000000000a3';
    raise exception 'FAIL: analysis moved into another user''s project';
  exception when foreign_key_violation then null;
  end;
  -- Moving between the owner's own projects is fine.
  update public.drama_analyses set project_id = 'a0000000-0000-4000-8000-0000000000a9'
  where id = 'a0000000-0000-4000-8000-0000000000a3';
  begin
    update public.drama_analyses set user_id = 'b2b2b2b2-0000-4000-8000-000000000002'
    where id = 'a0000000-0000-4000-8000-0000000000a3';
    raise exception 'FAIL: analysis handed to a user who does not own its project';
  exception when foreign_key_violation then null;
  end;
  raise notice 'PASS an analysis can only reference a project of the same user';
end $$;

-- ------------------------------------------------------- Integrity checks
do $$
declare
  stmt text;
  violations text[] := array[
    $q$ status = 'done' $q$,
    $q$ status = 'completed' $q$,
    $q$ status = 'completed', analysis = '[]'::jsonb $q$,
    $q$ status = 'completed', analysis = '"text"'::jsonb $q$,
    $q$ status = 'failed' $q$,
    $q$ title = '   ' $q$,
    $q$ title = repeat('t', 121) $q$,
    $q$ source_text = '' $q$,
    $q$ source_text = repeat('s', 30001) $q$,
    $q$ source_kind = 'novel' $q$,
    $q$ genre = repeat('g', 51) $q$,
    $q$ error_code = repeat('E', 65) $q$,
    $q$ credits_charged = -1 $q$,
    $q$ provider = repeat('p', 41) $q$,
    $q$ model = repeat('m', 101) $q$,
    $q$ prompt_version = '' $q$,
    $q$ schema_version = repeat('v', 41) $q$,
    $q$ input_tokens = -1 $q$,
    $q$ output_tokens = -1 $q$,
    $q$ latency_ms = -1 $q$,
    $q$ analysis = jsonb_build_object('blob', repeat('x', 250000)) $q$
  ];
begin
  foreach stmt in array violations loop
    begin
      execute format('update public.drama_analyses set %s where id = %L', stmt, 'a0000000-0000-4000-8000-0000000000a3');
      raise exception 'FAIL: constraint accepted: %', btrim(stmt);
    exception when check_violation then null;
    end;
  end loop;

  -- Boundaries that are allowed.
  update public.drama_analyses
  set title = repeat('t', 120), source_text = repeat('s', 30000), genre = repeat('g', 50)
  where id = 'a0000000-0000-4000-8000-0000000000a3';
  raise notice 'PASS status, result, error, size and length checks reject invalid rows';
end $$;

do $$
begin
  update public.drama_analyses
  set status = 'completed', analysis = '{"overview": {}}'::jsonb, completed_at = now()
  where id = 'a0000000-0000-4000-8000-0000000000a3';
  update public.drama_analyses
  set status = 'failed', error_code = 'TIMEOUT', credits_refunded = true, completed_at = now()
  where id = 'b0000000-0000-4000-8000-0000000000b2';

  -- updated_at is maintained by the database, whatever the writer sends.
  update public.drama_analyses set updated_at = now() - interval '1 day'
  where id = 'a0000000-0000-4000-8000-0000000000a3';
  assert (select updated_at from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a3') = now(),
    'updated_at is set on every update';
  raise notice 'PASS completed rows carry an analysis object, failed rows an error code';
end $$;

-- --------------------------------------------------------------- RLS: Alice
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  assert (select count(*) from public.drama_analyses) = 2, 'Alice sees her two analyses';
  assert not exists (select 1 from public.drama_analyses where user_id <> 'a1a1a1a1-0000-4000-8000-000000000001'),
    'Alice sees no one else''s analyses';
  assert not exists (select 1 from public.drama_analyses where id = 'b0000000-0000-4000-8000-0000000000b2'),
    'Alice cannot look up Bob''s analysis by id';
  assert (select analysis from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a3')
         = '{"overview": {}}'::jsonb, 'Alice reads her result';
  perform id, user_id, project_id, title, source_kind, genre, source_text, source_preview, source_chars,
          status, analysis, error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at
  from public.drama_analyses;
  raise notice 'PASS users read only their own analyses';
end $$;

do $$
declare col text;
begin
  foreach col in array array['request_id', 'provider', 'model', 'input_tokens', 'output_tokens',
                             'latency_ms', 'prompt_version', 'schema_version'] loop
    begin
      execute format('select %I from public.drama_analyses', col);
      raise exception 'FAIL: user read internal column %', col;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform * from public.drama_analyses;
    raise exception 'FAIL: user selected every column';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot read request ids, provider, model, versions or token usage';
end $$;

do $$
begin
  begin
    insert into public.drama_analyses (user_id, request_id, title, source_text, status, analysis, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'Free result', 'S',
            'completed', '{}'::jsonb, 'v1', 'v1');
    raise exception 'FAIL: user inserted an analysis';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.drama_analyses set status = 'failed', error_code = 'X', credits_refunded = false
    where id = 'a0000000-0000-4000-8000-0000000000a2';
    raise exception 'FAIL: user changed an analysis status';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.drama_analyses set credits_charged = 0;
    raise exception 'FAIL: user changed credits_charged';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a2';
    raise exception 'FAIL: user deleted an analysis';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot insert, update or delete analyses';
end $$;

-- ----------------------------------------------------------------- RLS: Bob
select set_config('request.jwt.claims',
  '{"sub": "b2b2b2b2-0000-4000-8000-000000000002", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  assert (select count(*) from public.drama_analyses) = 1, 'Bob sees only his analysis';
  assert (select id from public.drama_analyses) = 'b0000000-0000-4000-8000-0000000000b2';
  raise notice 'PASS another user sees only their own analyses';
end $$;

-- ---------------------------------------------------------------- RLS: anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform id from public.drama_analyses;
    raise exception 'FAIL: anon read analyses';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.drama_analyses (user_id, request_id, title, source_text, prompt_version, schema_version)
    values ('a1a1a1a1-0000-4000-8000-000000000001', gen_random_uuid(), 'Anon', 'S', 'v1', 'v1');
    raise exception 'FAIL: anon inserted an analysis';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to analyses';
end $$;

-- -------------------------------------------------------- Project deletion
-- Alice deletes her project through her own session: the analysis stays in
-- her history, detached from the project.
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null
delete from public.projects where id = 'a0000000-0000-4000-8000-0000000000a1';

reset role;
do $$
declare r record;
begin
  select * into r from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a2';
  assert found, 'the analysis survives its project';
  assert r.project_id is null, 'project_id is cleared';
  assert r.user_id = 'a1a1a1a1-0000-4000-8000-000000000001', 'ownership is unchanged';
  assert (select project_id from public.drama_analyses where id = 'a0000000-0000-4000-8000-0000000000a3')
         = 'a0000000-0000-4000-8000-0000000000a9', 'analyses of other projects are untouched';
  raise notice 'PASS deleting a project keeps its analyses and clears project_id';
end $$;

-- ------------------------------------------------------- Account deletion
delete from auth.users where id = 'b2b2b2b2-0000-4000-8000-000000000002';
do $$
begin
  assert not exists (select 1 from public.drama_analyses where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'Bob''s analyses are deleted with his account';
  assert (select count(*) from public.drama_analyses where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 2,
    'other users'' analyses are untouched';
  raise notice 'PASS deleting a user removes their analyses';
end $$;

rollback;
