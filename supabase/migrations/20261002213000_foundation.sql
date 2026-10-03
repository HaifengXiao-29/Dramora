-- =============================================================================
-- Milestone 1 — Foundation
--
-- Creates the `profiles` and `projects` tables with Row Level Security.
-- Later milestones add subscriptions, credits, analyses, stories, episodes and
-- generation jobs in their own migrations.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- Shared helpers
-- -----------------------------------------------------------------------------

-- Keeps `updated_at` current on every UPDATE.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- profiles: one row per auth user, created automatically on signup.
-- -----------------------------------------------------------------------------

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text,
  display_name text check (display_name is null or char_length(display_name) <= 100),
  avatar_url   text check (
    avatar_url is null
    or (char_length(avatar_url) <= 2048 and avatar_url ~ '^https://')
  ),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table public.profiles is
  'Public profile for each auth.users row. Created by the on_auth_user_created trigger.';

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;

-- Privileges: anonymous visitors get nothing. Signed-in users may read their
-- row and edit only the display fields (email/id are managed by triggers).
revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (display_name, avatar_url) on table public.profiles to authenticated;

create policy "Users can view their own profile"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- No INSERT/DELETE policies: rows are created by the signup trigger and
-- removed by ON DELETE CASCADE when the auth user is deleted.


-- -----------------------------------------------------------------------------
-- Signup trigger: create the profile in the same transaction as the auth user,
-- so a profile always exists for every user (no client round-trip, no race).
-- -----------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  raw_name text := btrim(coalesce(meta ->> 'display_name', meta ->> 'full_name', ''));
  raw_avatar text := meta ->> 'avatar_url';
begin
  -- User metadata is client-controlled: sanitize instead of failing signup.
  insert into public.profiles (id, email, display_name, avatar_url)
  values (
    new.id,
    new.email,
    nullif(left(raw_name, 100), ''),
    case
      when raw_avatar ~ '^https://' and char_length(raw_avatar) <= 2048 then raw_avatar
      else null
    end
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep profiles.email in sync when a user changes their email address.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end;
$$;

create trigger on_auth_user_email_updated
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email)
  execute function public.handle_user_email_change();

-- Trigger functions must not be callable through the API.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.handle_user_email_change() from public, anon, authenticated;

-- Backfill profiles for any users created before this migration.
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do nothing;


-- -----------------------------------------------------------------------------
-- projects: a user's short-drama production.
-- -----------------------------------------------------------------------------

create table public.projects (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 100),
  description text check (description is null or char_length(description) <= 2000),
  genre       text check (genre is null or char_length(genre) <= 50),
  status      text not null default 'draft'
              check (status in ('draft', 'in_progress', 'completed', 'archived')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.projects is
  'A short-drama production owned by a single user.';

create index projects_user_id_updated_at_idx
  on public.projects (user_id, updated_at desc);

create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

alter table public.projects enable row level security;

-- Privileges: anonymous visitors get nothing. Signed-in users can only write
-- the user-editable columns; ownership (user_id) cannot be changed on update.
revoke all on table public.projects from anon, authenticated;
grant select, delete on table public.projects to authenticated;
grant insert (user_id, name, description, genre, status) on table public.projects to authenticated;
grant update (name, description, genre, status) on table public.projects to authenticated;

create policy "Users can view their own projects"
  on public.projects for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own projects"
  on public.projects for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own projects"
  on public.projects for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own projects"
  on public.projects for delete
  to authenticated
  using ((select auth.uid()) = user_id);
