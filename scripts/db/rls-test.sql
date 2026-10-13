-- Row Level Security tests for profiles and projects.
-- Runs inside a transaction that is rolled back, so it leaves no data behind.
-- Any failed assertion aborts with a non-zero exit code (ON_ERROR_STOP).

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- Fixtures (as superuser): two users. The signup trigger creates profiles.
insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-1111-1111-111111111111', 'alice@example.test',
   '{"display_name": "Alice", "avatar_url": "javascript:alert(1)"}'),
  ('22222222-2222-2222-2222-222222222222', 'bob@example.test', '{}');

do $$
begin
  assert (select count(*) from public.profiles) = 2,
    'signup trigger should create one profile per user';
  assert (select display_name from public.profiles
          where id = '11111111-1111-1111-1111-111111111111') = 'Alice',
    'display_name should come from user metadata';
  assert (select avatar_url from public.profiles
          where id = '11111111-1111-1111-1111-111111111111') is null,
    'non-https avatar_url must be discarded';
  raise notice 'PASS profiles are created by the signup trigger';
end $$;

-- Email changes propagate to the profile.
update auth.users set email = 'alice@new.example.test'
  where id = '11111111-1111-1111-1111-111111111111';
do $$
begin
  assert (select email from public.profiles
          where id = '11111111-1111-1111-1111-111111111111') = 'alice@new.example.test',
    'profile email should follow auth.users email';
  raise notice 'PASS profile email stays in sync with auth.users';
end $$;


-- ---------------------------------------------------------------- Alice ----
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}', true) \g /dev/null

-- Remember the generated id in a transaction-local setting for later checks.
with created as (
  insert into public.projects (user_id, name, genre)
  values ('11111111-1111-1111-1111-111111111111', 'Alice Drama', 'revenge')
  returning id
)
select set_config('test.project_id', (select id::text from created), true) \g /dev/null

do $$
begin
  assert (select count(*) from public.projects) = 1, 'Alice should see her project';
  assert (select status from public.projects limit 1) = 'draft', 'status should default to draft';
  assert (select count(*) from public.profiles) = 1, 'Alice should only see her own profile';
  raise notice 'PASS owner can create and read own project; status defaults to draft';
end $$;

-- Alice cannot create a project owned by Bob.
do $$
begin
  begin
    insert into public.projects (user_id, name)
    values ('22222222-2222-2222-2222-222222222222', 'Forged');
    raise exception 'FAIL: inserted a project for another user';
  exception when insufficient_privilege then
    raise notice 'PASS cannot insert a project for another user';
  end;
end $$;

-- Alice cannot transfer her project to Bob (user_id is not updatable).
do $$
begin
  begin
    update public.projects set user_id = '22222222-2222-2222-2222-222222222222'
    where id = current_setting('test.project_id')::uuid;
    raise exception 'FAIL: changed project ownership';
  exception when insufficient_privilege then
    raise notice 'PASS cannot change project ownership';
  end;
end $$;

-- Alice cannot change her profile email (managed by trigger).
do $$
begin
  begin
    update public.profiles set email = 'spoof@example.test'
    where id = '11111111-1111-1111-1111-111111111111';
    raise exception 'FAIL: updated profile email directly';
  exception when insufficient_privilege then
    raise notice 'PASS cannot edit profile email directly';
  end;
end $$;

-- Alice can edit her own display name and project.
update public.profiles set display_name = 'Alice B.'
  where id = '11111111-1111-1111-1111-111111111111';
update public.projects set name = 'Alice Drama v2', status = 'in_progress'
  where id = current_setting('test.project_id')::uuid;
do $$
begin
  assert (select name from public.projects
          where id = current_setting('test.project_id')::uuid) = 'Alice Drama v2',
    'owner should be able to update own project';
  raise notice 'PASS owner can update own profile and project';
end $$;

-- Invalid status is rejected by the CHECK constraint.
do $$
begin
  begin
    update public.projects set status = 'published'
    where id = current_setting('test.project_id')::uuid;
    raise exception 'FAIL: accepted invalid status';
  exception when check_violation then
    raise notice 'PASS invalid project status is rejected';
  end;
end $$;

-- Alice can read and set her interface language (R-14); it starts unset.
do $$
begin
  assert (select locale from public.profiles
          where id = '11111111-1111-1111-1111-111111111111') is null,
    'a new profile has no language chosen';
  update public.profiles set locale = 'zh-CN'
  where id = '11111111-1111-1111-1111-111111111111';
  assert (select locale from public.profiles
          where id = '11111111-1111-1111-1111-111111111111') = 'zh-CN',
    'owner should be able to set her language';
  update public.profiles set locale = null
  where id = '11111111-1111-1111-1111-111111111111';
  update public.profiles set locale = 'en'
  where id = '11111111-1111-1111-1111-111111111111';
  raise notice 'PASS owner can read and set her profile language';
end $$;

-- Only the supported languages are accepted, exactly as written.
do $$
declare
  bad text;
begin
  foreach bad in array array['fr', 'zh', 'ZH-CN', 'zh-TW', '', ' en'] loop
    begin
      update public.profiles set locale = bad
      where id = '11111111-1111-1111-1111-111111111111';
      raise exception 'FAIL: accepted profile language %', bad;
    exception when check_violation then
      null;
    end;
  end loop;
  raise notice 'PASS unsupported profile languages are rejected';
end $$;


-- ------------------------------------------------------------------ Bob ----
select set_config('request.jwt.claims',
  '{"sub": "22222222-2222-2222-2222-222222222222", "role": "authenticated"}', true) \g /dev/null

do $$
declare
  affected integer;
begin
  assert (select count(*) from public.projects) = 0,
    'Bob must not see Alice''s projects';
  assert (select count(*) from public.projects
          where id = current_setting('test.project_id')::uuid) = 0,
    'Bob must not read Alice''s project by id';

  update public.projects set name = 'Hijacked'
  where id = current_setting('test.project_id')::uuid;
  get diagnostics affected = row_count;
  assert affected = 0, 'Bob must not update Alice''s project';

  delete from public.projects where id = current_setting('test.project_id')::uuid;
  get diagnostics affected = row_count;
  assert affected = 0, 'Bob must not delete Alice''s project';

  update public.profiles set display_name = 'Hijacked'
  where id = '11111111-1111-1111-1111-111111111111';
  get diagnostics affected = row_count;
  assert affected = 0, 'Bob must not update Alice''s profile';

  update public.profiles set locale = 'zh-CN'
  where id = '11111111-1111-1111-1111-111111111111';
  get diagnostics affected = row_count;
  assert affected = 0, 'Bob must not change Alice''s language';
  assert (select count(*) from public.profiles where locale is not null) = 0,
    'Bob must not read Alice''s language';

  assert (select count(*) from public.profiles) = 1,
    'Bob should only see his own profile';
  raise notice 'PASS other users cannot read, update or delete a project or profile';
end $$;


-- ------------------------------------------------------------ Anonymous ----
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null

do $$
begin
  begin
    perform 1 from public.projects;
    raise exception 'FAIL: anon can read projects';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.profiles;
    raise exception 'FAIL: anon can read profiles';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to profiles or projects';
end $$;


-- --------------------------------------------------- Alice deletes, cascade --
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "11111111-1111-1111-1111-111111111111", "role": "authenticated"}', true) \g /dev/null

delete from public.projects where id = current_setting('test.project_id')::uuid;
do $$
begin
  assert (select count(*) from public.projects) = 0, 'owner should be able to delete own project';
  raise notice 'PASS owner can delete own project';
end $$;

reset role;
insert into public.projects (user_id, name)
values ('22222222-2222-2222-2222-222222222222', 'Bob Drama');
delete from auth.users where id = '22222222-2222-2222-2222-222222222222';
do $$
begin
  assert (select count(*) from public.profiles
          where id = '22222222-2222-2222-2222-222222222222') = 0,
    'deleting an auth user should delete their profile';
  assert (select count(*) from public.projects
          where user_id = '22222222-2222-2222-2222-222222222222') = 0,
    'deleting an auth user should delete their projects';
  raise notice 'PASS deleting an auth user cascades to profile and projects';
end $$;

rollback;
