-- Minimal stand-in for the parts of Supabase that our migrations depend on,
-- so migrations and RLS can be tested against a plain local PostgreSQL.
-- NOT used in real Supabase projects (they already provide all of this).

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create table auth.users (
  id                 uuid primary key default gen_random_uuid(),
  email              text,
  raw_user_meta_data jsonb default '{}'::jsonb,
  created_at         timestamptz not null default now()
);

-- Mirrors Supabase's auth.uid(): reads the `sub` claim of the request JWT.
create function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ),
    ''
  )::uuid
$$;

grant execute on function auth.uid() to anon, authenticated, service_role;

-- Mirrors Supabase's auth.jwt(): the request JWT's claims (e.g. is_anonymous,
-- read by the anonymous-session guard policies).
create function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

grant execute on function auth.jwt() to anon, authenticated, service_role;

-- Supabase's default privileges for objects `postgres` creates in public give
-- the API roles everything: ALL on tables (and views), ALL (USAGE, SELECT,
-- UPDATE) on sequences and EXECUTE on functions. Reproduce them for anon and
-- authenticated, so the suites exercise every revoke the migrations must make
-- (scripts/db/privileges-test.sql checks the result schema-wide).
--
-- service_role deliberately gets NO default privileges here: a hosted project
-- with "Default privileges for new entities" turned off gives it none either,
-- so every privilege the server needs must be granted by a migration. The
-- suites run as service_role and fail on any grant a migration forgot.
alter default privileges in schema public
  grant all on tables to anon, authenticated;
alter default privileges in schema public
  grant all on sequences to anon, authenticated;
alter default privileges in schema public
  grant all on functions to anon, authenticated;
