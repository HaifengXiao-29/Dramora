-- =============================================================================
-- Milestone 6 — AI Story Generator
--
--   stories          the user's story brief (title, premise, genre, tone,
--                    audience, platform, episode count and length, optional
--                    project and source analysis). User-editable through RLS.
--   story_versions   one row per paid generation (initial story, regenerated
--                    story, episode outline, one character, one episode).
--                    A completed version holds the full story snapshot
--                    (bible + outline) as validated JSONB and never changes
--                    again, so every earlier state is preserved.
--
-- Generation writes are server-only (service_role, lib/stories/repository.ts):
-- the server decides the user, the cost and the model. Credits move only
-- through the credit service (reference "story:{version id}").
-- =============================================================================


-- A story may be inspired by one of the user's analyses; the composite key
-- lets the database guarantee the analysis has the same owner.
alter table public.drama_analyses
  add constraint drama_analyses_id_user_id_key unique (id, user_id);


create table public.stories (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null references auth.users (id) on delete cascade,
  project_id             uuid,
  source_analysis_id     uuid,
  -- Client-generated per "create" submission: a retried or double-submitted
  -- form finds the existing story instead of creating a second one.
  request_id             uuid not null,
  title                  text not null check (char_length(btrim(title)) between 1 and 120),
  premise                text not null check (char_length(btrim(premise)) between 20 and 4000),
  genre                  text check (genre is null or char_length(genre) <= 50),
  tone                   text check (tone is null or char_length(tone) <= 80),
  target_audience        text check (target_audience is null or char_length(target_audience) <= 200),
  platform               text check (platform is null or char_length(platform) <= 40),
  episode_count          integer not null check (episode_count between 3 and 20),
  episode_length_seconds integer not null check (episode_length_seconds between 30 and 600),
  -- For lists, so they never load the full premise.
  premise_preview        text generated always as (left(regexp_replace(premise, '\s+', ' ', 'g'), 200)) stored,
  -- The version shown as the story; set when a generation completes, or when
  -- the user restores an earlier version.
  current_version_id     uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  constraint stories_request_unique unique (user_id, request_id),
  constraint stories_id_user_id_key unique (id, user_id),
  constraint stories_project_owner_fk
    foreign key (project_id, user_id) references public.projects (id, user_id)
    on delete set null (project_id),
  constraint stories_analysis_owner_fk
    foreign key (source_analysis_id, user_id) references public.drama_analyses (id, user_id)
    on delete set null (source_analysis_id)
);

comment on table public.stories is
  'Story Generator briefs. Users edit the brief; generated content lives in story_versions.';


create table public.story_versions (
  id                uuid primary key default gen_random_uuid(),
  story_id          uuid not null,
  user_id           uuid not null references auth.users (id) on delete cascade,
  -- Client-generated per submission (see stories.request_id).
  request_id        uuid not null,
  -- What this generation produced.
  kind              text not null check (kind in ('story', 'outline', 'character', 'episode')),
  -- Which character (0-based index) or episode (number) was regenerated.
  target            integer check (target is null or target between 0 and 100),
  -- The version this one was built on (null for a story's first generation).
  base_version_id   uuid references public.story_versions (id) on delete set null,
  -- 1, 2, 3… per story, assigned when the generation completes.
  version_number    integer check (version_number is null or version_number >= 1),
  status            text not null default 'processing'
                    check (status in ('processing', 'completed', 'failed')),
  -- The brief this generation used, and the user's optional direction.
  brief             jsonb not null check (jsonb_typeof(brief) = 'object' and pg_column_size(brief) <= 20000),
  direction         text check (direction is null or char_length(direction) <= 500),
  -- The full story after this generation: { bible, outline }.
  content           jsonb,
  error_code        text check (error_code is null or char_length(error_code) <= 64),
  credits_charged   integer not null default 0 check (credits_charged >= 0),
  credits_refunded  boolean not null default false,
  provider          text check (provider is null or char_length(provider) <= 40),
  model             text check (model is null or char_length(model) <= 100),
  prompt_version    text not null check (char_length(prompt_version) between 1 and 40),
  schema_version    text not null check (char_length(schema_version) between 1 and 40),
  input_tokens      integer check (input_tokens is null or input_tokens >= 0),
  output_tokens     integer check (output_tokens is null or output_tokens >= 0),
  latency_ms        integer check (latency_ms is null or latency_ms >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  completed_at      timestamptz,

  constraint story_versions_request_unique unique (user_id, request_id),
  constraint story_versions_number_unique unique (story_id, version_number),
  constraint story_versions_id_story_key unique (id, story_id),
  constraint story_versions_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade,
  constraint story_versions_target_matches_kind
    check ((kind in ('character', 'episode')) = (target is not null)),
  constraint story_versions_completed_has_content
    check (status <> 'completed' or (content is not null and jsonb_typeof(content) = 'object' and version_number is not null)),
  constraint story_versions_failed_has_error
    check (status <> 'failed' or error_code is not null),
  constraint story_versions_content_size
    check (content is null or pg_column_size(content) <= 300000)
);

comment on table public.story_versions is
  'Story Generator generations: one row per paid request; completed rows are immutable snapshots.';

-- One generation at a time per story: a second concurrent request is refused
-- (unique violation) instead of racing on the same base version.
create unique index story_versions_one_processing_idx
  on public.story_versions (story_id)
  where status = 'processing';

create index story_versions_story_created_idx
  on public.story_versions (story_id, created_at desc);

-- Recovery scans for interrupted generations and unrefunded failures.
create index story_versions_unsettled_idx
  on public.story_versions (user_id, updated_at)
  where status = 'processing' or (status = 'failed' and not credits_refunded);

create index stories_user_updated_idx
  on public.stories (user_id, updated_at desc, id desc);

create index stories_project_updated_idx
  on public.stories (project_id, updated_at desc)
  where project_id is not null;

alter table public.stories
  add constraint stories_current_version_fk
  foreign key (current_version_id, id) references public.story_versions (id, story_id)
  on delete set null (current_version_id);

create trigger stories_set_updated_at
  before update on public.stories
  for each row execute function public.set_updated_at();

create trigger story_versions_set_updated_at
  before update on public.story_versions
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- Version lifecycle (enforced for every writer, including the service role)
-- -----------------------------------------------------------------------------

-- processing → completed | failed only; a settled version's status and content
-- never change again (refund bookkeeping is the only later update). A version
-- gets the next number for its story when it completes.
create or replace function public.story_versions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'processing' then
    if new.status is distinct from old.status
       or new.content is distinct from old.content
       or new.version_number is distinct from old.version_number
       or new.story_id is distinct from old.story_id
       or new.kind is distinct from old.kind
       or new.target is distinct from old.target then
      raise exception 'story version % is settled and cannot change', old.id
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.status = 'completed' then
    -- Serialize completions per story so numbers stay unique and gap-free.
    perform 1 from public.stories where id = new.story_id for update;
    select coalesce(max(v.version_number), 0) + 1
      into new.version_number
      from public.story_versions v
     where v.story_id = new.story_id;
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status = 'failed' then
    new.version_number := null;
    new.content := null;
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  return new;
end;
$$;

create trigger story_versions_guard
  before update on public.story_versions
  for each row execute function public.story_versions_guard();

-- A completed generation becomes the story's current version.
create or replace function public.story_versions_make_current()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.stories
     set current_version_id = new.id
   where id = new.story_id;
  return new;
end;
$$;

create trigger story_versions_make_current
  after update of status on public.story_versions
  for each row
  when (old.status = 'processing' and new.status = 'completed')
  execute function public.story_versions_make_current();

-- The current version must be a completed version of the same story (the
-- composite foreign key checks the story; this checks the status), and it
-- can't be changed while a generation runs (its completion would silently
-- replace the choice). A completing generation is no longer "processing" when
-- story_versions_make_current sets it, so that path passes.
create or replace function public.stories_check_current_version()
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
       select 1 from public.story_versions v
        where v.id = new.current_version_id
          and v.story_id = new.id
          and v.status = 'completed'
     ) then
    raise exception 'current version must be a completed version of this story'
      using errcode = 'check_violation';
  end if;
  if exists (
       select 1 from public.story_versions v
        where v.story_id = new.id
          and v.status = 'processing'
     ) then
    raise exception 'cannot change the current version while a generation is running'
      using errcode = 'P0001', hint = 'story_generation_running';
  end if;
  return new;
end;
$$;

create trigger stories_check_current_version
  before update of current_version_id on public.stories
  for each row execute function public.stories_check_current_version();

-- A new story starts without a version.
create or replace function public.stories_new_without_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.current_version_id := null;
  return new;
end;
$$;

create trigger stories_new_without_version
  before insert on public.stories
  for each row execute function public.stories_new_without_version();

revoke all on function public.story_versions_guard() from public, anon, authenticated;
revoke all on function public.story_versions_make_current() from public, anon, authenticated;
revoke all on function public.stories_check_current_version() from public, anon, authenticated;
revoke all on function public.stories_new_without_version() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- Access
--   stories:        users read, create and edit their own briefs, and choose
--                   which completed version is current. They can't delete
--                   stories or change ownership or the request id.
--   story_versions: users read their own (not the request id, provider, model
--                   or token usage); every write is server-only.
-- -----------------------------------------------------------------------------

alter table public.stories enable row level security;
revoke all on table public.stories from anon, authenticated;

-- request_id is the user's own client-generated id: readable so a resubmitted
-- "create" form can find the story it already created.
grant select (
  id, user_id, project_id, source_analysis_id, request_id, title, premise, genre, tone, target_audience, platform,
  episode_count, episode_length_seconds, premise_preview, current_version_id, created_at, updated_at
) on public.stories to authenticated;

grant insert (
  user_id, project_id, source_analysis_id, request_id, title, premise, genre, tone, target_audience, platform,
  episode_count, episode_length_seconds
) on public.stories to authenticated;

grant update (
  project_id, source_analysis_id, title, premise, genre, tone, target_audience, platform,
  episode_count, episode_length_seconds, current_version_id
) on public.stories to authenticated;

create policy "Users can read their own stories"
  on public.stories for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own stories"
  on public.stories for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own stories"
  on public.stories for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);


alter table public.story_versions enable row level security;
revoke all on table public.story_versions from anon, authenticated;

grant select (
  id, story_id, user_id, kind, target, base_version_id, version_number, status, brief, direction, content,
  error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at
) on public.story_versions to authenticated;

create policy "Users can read their own story versions"
  on public.story_versions for select
  to authenticated
  using ((select auth.uid()) = user_id);
