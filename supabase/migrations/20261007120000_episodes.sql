-- =============================================================================
-- Milestone 7 — Episode Generator
--
--   episodes          one row per episode of a story that has a script (created
--                     by the server on its first generation). Points at the
--                     episode's current version.
--   episode_versions  one row per script change: a paid generation (the whole
--                     episode, or one scene) or a free edit of the script text.
--                     A completed version holds the structured production
--                     package (scenes, lines, visual/audio direction) and the
--                     screenplay text, and never changes again.
--
-- Writes are server-only (service_role, lib/episodes/repository.ts): the
-- server decides the user, the cost and the model. Users read their own rows
-- and choose which completed version is current. Credits move only through
-- the credit service (reference "episode:{version id}").
-- =============================================================================


create table public.episodes (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  story_id            uuid not null,
  episode_number      integer not null check (episode_number between 1 and 20),
  current_version_id  uuid,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint episodes_story_number_unique unique (story_id, episode_number),
  constraint episodes_id_user_id_key unique (id, user_id),
  constraint episodes_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade
);

comment on table public.episodes is
  'Episode Generator: one row per scripted episode of a story; versions live in episode_versions.';


create table public.episode_versions (
  id                uuid primary key default gen_random_uuid(),
  episode_id        uuid not null,
  user_id           uuid not null references auth.users (id) on delete cascade,
  -- Client-generated per submission: a retried or double-submitted request
  -- finds the existing version instead of charging (or saving) again.
  request_id        uuid not null,
  -- What changed: a generated episode, one regenerated scene, or a user edit.
  kind              text not null check (kind in ('episode', 'scene', 'edit')),
  -- Which scene (number) was regenerated.
  target            integer check (target is null or target between 1 and 20),
  -- The version this one was built on (null for an episode's first script).
  base_version_id   uuid references public.episode_versions (id) on delete set null,
  -- The story version whose outline the script was written from.
  story_version_id  uuid references public.story_versions (id) on delete set null,
  version_number    integer check (version_number is null or version_number >= 1),
  status            text not null default 'processing'
                    check (status in ('processing', 'completed', 'failed')),
  direction         text check (direction is null or char_length(direction) <= 500),
  -- The structured production package (validated JSON) and the screenplay.
  content           jsonb,
  script_text       text check (script_text is null or char_length(script_text) between 1 and 40000),
  error_code        text check (error_code is null or char_length(error_code) <= 64),
  credits_charged   integer not null default 0 check (credits_charged >= 0),
  credits_refunded  boolean not null default false,
  provider          text check (provider is null or char_length(provider) <= 40),
  model             text check (model is null or char_length(model) <= 100),
  prompt_version    text check (prompt_version is null or char_length(prompt_version) between 1 and 40),
  schema_version    text not null check (char_length(schema_version) between 1 and 40),
  input_tokens      integer check (input_tokens is null or input_tokens >= 0),
  output_tokens     integer check (output_tokens is null or output_tokens >= 0),
  latency_ms        integer check (latency_ms is null or latency_ms >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  completed_at      timestamptz,

  constraint episode_versions_request_unique unique (user_id, request_id),
  constraint episode_versions_number_unique unique (episode_id, version_number),
  constraint episode_versions_id_episode_key unique (id, episode_id),
  constraint episode_versions_episode_owner_fk
    foreign key (episode_id, user_id) references public.episodes (id, user_id) on delete cascade,
  constraint episode_versions_target_matches_kind
    check ((kind = 'scene') = (target is not null)),
  -- Edits are free and made by the user, not a model.
  constraint episode_versions_edit_is_free
    check (kind <> 'edit' or (credits_charged = 0 and provider is null and model is null)),
  constraint episode_versions_completed_has_content
    check (status <> 'completed' or (
      content is not null and jsonb_typeof(content) = 'object' and script_text is not null and version_number is not null
    )),
  constraint episode_versions_failed_has_error
    check (status <> 'failed' or error_code is not null),
  constraint episode_versions_content_size
    check (content is null or pg_column_size(content) <= 200000)
);

comment on table public.episode_versions is
  'Episode Generator script versions: paid generations and free edits; completed rows are immutable.';

-- One script change at a time per episode.
create unique index episode_versions_one_processing_idx
  on public.episode_versions (episode_id)
  where status = 'processing';

create index episode_versions_episode_created_idx
  on public.episode_versions (episode_id, created_at desc);

-- Recovery scans for interrupted generations and unrefunded failures.
create index episode_versions_unsettled_idx
  on public.episode_versions (user_id, updated_at)
  where status = 'processing' or (status = 'failed' and not credits_refunded);

create index episodes_user_story_idx
  on public.episodes (user_id, story_id, episode_number);

alter table public.episodes
  add constraint episodes_current_version_fk
  foreign key (current_version_id, id) references public.episode_versions (id, episode_id)
  on delete set null (current_version_id);

create trigger episodes_set_updated_at
  before update on public.episodes
  for each row execute function public.set_updated_at();

create trigger episode_versions_set_updated_at
  before update on public.episode_versions
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- Version lifecycle (enforced for every writer, including the service role)
-- -----------------------------------------------------------------------------

-- processing → completed | failed only; a settled version never changes again
-- (refund bookkeeping is the only later update). Numbered on completion.
create or replace function public.episode_versions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'processing' then
    if new.status is distinct from old.status
       or new.content is distinct from old.content
       or new.script_text is distinct from old.script_text
       or new.version_number is distinct from old.version_number
       or new.episode_id is distinct from old.episode_id
       or new.kind is distinct from old.kind
       or new.target is distinct from old.target then
      raise exception 'episode version % is settled and cannot change', old.id
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.status = 'completed' then
    perform 1 from public.episodes where id = new.episode_id for update;
    select coalesce(max(v.version_number), 0) + 1
      into new.version_number
      from public.episode_versions v
     where v.episode_id = new.episode_id;
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status = 'failed' then
    new.version_number := null;
    new.content := null;
    new.script_text := null;
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  return new;
end;
$$;

create trigger episode_versions_guard
  before update on public.episode_versions
  for each row execute function public.episode_versions_guard();

-- Versions are created processing; completing them is an update (above).
-- An episode keeps at most 100 versions (free edits must not grow storage
-- without bound); the episode row is locked so concurrent inserts count right.
create or replace function public.episode_versions_start_processing()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.episodes where id = new.episode_id for update;
  if (select count(*) from public.episode_versions v where v.episode_id = new.episode_id) >= 100 then
    raise exception 'episode % has reached its version limit', new.episode_id
      using errcode = 'P0001', hint = 'episode_version_limit';
  end if;
  new.status := 'processing';
  new.version_number := null;
  new.content := null;
  new.script_text := null;
  new.completed_at := null;
  return new;
end;
$$;

create trigger episode_versions_start_processing
  before insert on public.episode_versions
  for each row execute function public.episode_versions_start_processing();

-- A completed version becomes the episode's current version.
create or replace function public.episode_versions_make_current()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.episodes
     set current_version_id = new.id
   where id = new.episode_id;
  return new;
end;
$$;

create trigger episode_versions_make_current
  after update of status on public.episode_versions
  for each row
  when (old.status = 'processing' and new.status = 'completed')
  execute function public.episode_versions_make_current();

-- The current version must be a completed version of the same episode, and
-- can't change while a script change is running (its completion would
-- replace the choice).
create or replace function public.episodes_check_current_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.current_version_id is not distinct from old.current_version_id then
    return new;
  end if;
  if new.current_version_id is not null
     and not exists (
       select 1 from public.episode_versions v
        where v.id = new.current_version_id
          and v.episode_id = new.id
          and v.status = 'completed'
     ) then
    raise exception 'current version must be a completed version of this episode'
      using errcode = 'check_violation';
  end if;
  if exists (
       select 1 from public.episode_versions v
        where v.episode_id = new.id
          and v.status = 'processing'
     ) then
    raise exception 'cannot change the current version while a script change is running'
      using errcode = 'P0001', hint = 'episode_generation_running';
  end if;
  return new;
end;
$$;

create trigger episodes_check_current_version
  before update of current_version_id on public.episodes
  for each row execute function public.episodes_check_current_version();

-- A new episode starts without a version.
create or replace function public.episodes_new_without_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.current_version_id := null;
  return new;
end;
$$;

create trigger episodes_new_without_version
  before insert on public.episodes
  for each row execute function public.episodes_new_without_version();

revoke all on function public.episode_versions_guard() from public, anon, authenticated;
revoke all on function public.episode_versions_start_processing() from public, anon, authenticated;
revoke all on function public.episode_versions_make_current() from public, anon, authenticated;
revoke all on function public.episodes_check_current_version() from public, anon, authenticated;
revoke all on function public.episodes_new_without_version() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- Access
--   episodes:          users read their own and choose which completed version
--                      is current; the server creates them.
--   episode_versions:  users read their own (not the request id, provider,
--                      model or token usage); every write is server-only.
-- -----------------------------------------------------------------------------

alter table public.episodes enable row level security;
revoke all on table public.episodes from anon, authenticated;

grant select (id, user_id, story_id, episode_number, current_version_id, created_at, updated_at)
  on public.episodes to authenticated;
grant update (current_version_id) on public.episodes to authenticated;

create policy "Users can read their own episodes"
  on public.episodes for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can choose their episodes' current version"
  on public.episodes for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);


alter table public.episode_versions enable row level security;
revoke all on table public.episode_versions from anon, authenticated;

grant select (
  id, episode_id, user_id, kind, target, base_version_id, story_version_id, version_number, status, direction,
  content, script_text, error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at
) on public.episode_versions to authenticated;

create policy "Users can read their own episode versions"
  on public.episode_versions for select
  to authenticated
  using ((select auth.uid()) = user_id);
