-- =============================================================================
-- Milestone 11, Phase 1 — Media: character references, shots, background jobs,
-- private assets and spending caps (docs/milestones/M11-media-phase-1.md,
-- decisions D-1…D-10 in docs/milestones/M11-decision-record.md)
--
--   media_characters          the visual layer of a story-bible character:
--                             appearance, wardrobe, consistent traits and the
--                             approved reference image. Identity stays in the
--                             bible (keyed by story + lower-cased name, D-8).
--   media_shots               one shot of a scene of an exact, completed,
--                             generated script version (pinned, D-9): prompt,
--                             duration, audio, first frame, selected take.
--   media_shot_characters     the characters (≤ 3) a shot references.
--   media_jobs                one row per provider call: one job = one provider
--                             task = one credit charge ("media_job:{id}", D-2,
--                             D-4). A guard trigger allows only the legal
--                             status transitions; settled rows are frozen.
--   media_assets              one row per stored file in the private "media"
--                             bucket (validated before storage, D-7).
--   media_storage_tombstones  files to delete from Storage (server-only;
--                             written when an asset row goes, drained by the
--                             worker).
--   media_spend_reservations  provider USD spend per job in micro-dollars, for
--                             the fail-closed spending caps (server-only, D-5).
--
--   media_claim_jobs()        leases due jobs (FOR UPDATE SKIP LOCKED) and
--                             shares each video provider's concurrency slots.
--   media_reserve_spend()     reserves a job's estimated spend under the caps.
--   media_finalize_spend()    records the actual cost, or releases the
--                             reservation of a job that never reached the
--                             provider.
--
-- Every write is server-only (service_role: lib/media/repository.ts,
-- lib/media/service.ts, lib/media/storage.ts); users read their own rows
-- (characters, shots, shot characters, jobs and assets, without the internal
-- columns) and nothing else. Credits move only through the credit service.
--
-- Additive: new tables, functions and one Storage bucket; no existing object
-- changes. The bucket block is a no-op where Storage isn't installed (the
-- plain-PostgreSQL `npm run test:db`).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- media_characters
-- -----------------------------------------------------------------------------

create table public.media_characters (
  id                       uuid primary key default gen_random_uuid(),
  user_id                  uuid not null references auth.users (id) on delete cascade,
  story_id                 uuid not null,
  -- lower(btrim(display_name)), always set by the trigger below (writers
  -- needn't pass it): the bible name's key.
  name_key                 text not null default '',
  display_name             text not null
                           check (char_length(display_name) between 1 and 80 and btrim(display_name) <> ''),
  -- The story version whose bible the profile was last checked against.
  linked_story_version_id  uuid,
  appearance               text not null default '' check (char_length(appearance) <= 600),
  wardrobe                 text not null default '' check (char_length(wardrobe) <= 400),
  consistent_traits        text not null default '' check (char_length(consistent_traits) <= 400),
  -- The user-approved canonical reference (a ready reference image of this character).
  approved_asset_id        uuid,
  profile_revision         integer not null default 1 check (profile_revision >= 1),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),

  constraint media_characters_story_name_unique unique (story_id, name_key),
  constraint media_characters_id_user_id_key unique (id, user_id),
  constraint media_characters_id_story_id_key unique (id, story_id),
  constraint media_characters_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade,
  constraint media_characters_linked_version_fk
    foreign key (linked_story_version_id, story_id) references public.story_versions (id, story_id)
    on delete set null (linked_story_version_id)
);

comment on table public.media_characters is
  'Media: the visual profile of a story-bible character (keyed by story + lower-cased name) and its approved reference image.';

create index media_characters_user_story_idx
  on public.media_characters (user_id, story_id);

create index media_characters_linked_version_idx
  on public.media_characters (linked_story_version_id)
  where linked_story_version_id is not null;


-- -----------------------------------------------------------------------------
-- media_shots
-- -----------------------------------------------------------------------------

create table public.media_shots (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null references auth.users (id) on delete cascade,
  story_id                uuid not null,
  episode_id              uuid not null,
  -- The exact script version the shot was planned from (completed, not an
  -- edit, the user's own; checked on insert and never changes).
  episode_version_id      uuid not null,
  scene_number            integer not null check (scene_number > 0),
  position                integer not null default 0 check (position >= 0),
  prompt                  text not null check (char_length(prompt) between 1 and 2000 and btrim(prompt) <> ''),
  duration_seconds        integer not null check (duration_seconds in (5, 8)),
  audio_mode              text not null check (audio_mode in ('native', 'off')),
  aspect                  text not null default '9:16' check (aspect = '9:16'),
  resolution              text not null default '720p' check (resolution = '720p'),
  -- The approved first frame (a ready keyframe of this shot) and the selected
  -- take (a ready clip of this shot).
  keyframe_asset_id       uuid,
  selected_take_asset_id  uuid,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint media_shots_id_user_id_key unique (id, user_id),
  constraint media_shots_id_story_id_key unique (id, story_id),
  constraint media_shots_episode_owner_fk
    foreign key (episode_id, user_id) references public.episodes (id, user_id) on delete cascade,
  constraint media_shots_version_fk
    foreign key (episode_version_id, episode_id) references public.episode_versions (id, episode_id) on delete cascade,
  constraint media_shots_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade
);

comment on table public.media_shots is
  'Media: a shot of one scene of a pinned, completed script version (prompt, duration, audio, first frame, selected take).';

create index media_shots_version_scene_idx
  on public.media_shots (episode_version_id, scene_number, position);

create index media_shots_episode_idx
  on public.media_shots (episode_id);

create index media_shots_user_story_idx
  on public.media_shots (user_id, story_id);

create index media_shots_story_idx
  on public.media_shots (story_id);


-- -----------------------------------------------------------------------------
-- media_shot_characters
-- -----------------------------------------------------------------------------

create table public.media_shot_characters (
  shot_id       uuid not null,
  character_id  uuid not null,
  user_id       uuid not null references auth.users (id) on delete cascade,

  primary key (shot_id, character_id),
  constraint media_shot_characters_shot_fk
    foreign key (shot_id, user_id) references public.media_shots (id, user_id) on delete cascade,
  constraint media_shot_characters_character_fk
    foreign key (character_id, user_id) references public.media_characters (id, user_id) on delete cascade
);

comment on table public.media_shot_characters is
  'Media: the characters (at most 3, of the shot''s story) a shot references.';

create index media_shot_characters_character_idx
  on public.media_shot_characters (character_id);


-- -----------------------------------------------------------------------------
-- media_jobs
--
-- Status: claimed (not runnable, not charged yet) → queued → running →
-- provider_processing → succeeded | failed | cancelled, plus reconciling
-- (provider outcome unknown: looked up by job id before anything else).
-- failed/cancelled + credits_refunded false = refund pending; true = refunded.
-- -----------------------------------------------------------------------------

create table public.media_jobs (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users (id) on delete cascade,
  -- Client-generated per submission: a retried or double-submitted request
  -- finds the existing job instead of charging again.
  request_id           uuid not null,
  kind                 text not null check (kind in ('character_reference', 'keyframe', 'video_clip')),
  character_id         uuid,
  shot_id              uuid,
  status               text not null default 'claimed'
                       check (status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling',
                                         'succeeded', 'failed', 'cancelled')),
  credits_refunded     boolean not null default false,
  credits_charged      integer not null check (credits_charged > 0),
  estimate_usd_micros  bigint not null check (estimate_usd_micros >= 0),
  actual_usd_micros    bigint check (actual_usd_micros is null or actual_usd_micros >= 0),
  provider             text not null check (char_length(provider) between 1 and 40),
  model                text not null check (char_length(model) between 1 and 100),
  price_version        text not null check (char_length(price_version) between 1 and 40),
  -- The provider request, frozen at the claim (prompt, references, size, …).
  input                jsonb not null check (jsonb_typeof(input) = 'object' and octet_length(input::text) <= 16384),
  -- The provider's task (our job id is its external id); set once, never changed.
  provider_task_id     text check (provider_task_id is null or char_length(provider_task_id) between 1 and 200),
  attempts             integer not null default 0 check (attempts between 0 and 1000),
  next_run_at          timestamptz,
  lease_owner          text check (lease_owner is null or char_length(lease_owner) between 1 and 100),
  lease_expires_at     timestamptz,
  submitted_at         timestamptz,
  deadline_at          timestamptz,
  reconcile_until      timestamptz,
  completed_at         timestamptz,
  error_code           text check (error_code is null or error_code in (
                         'REFUSED', 'INVALID_OUTPUT', 'TIMEOUT', 'PROVIDER_REJECTED', 'PROVIDER_FAILED',
                         'PROVIDER_UNAVAILABLE', 'EXPIRED', 'INTERRUPTED', 'SAVE_FAILED', 'CREDITS_FAILED',
                         'CANCELLED')),
  error_retryable      boolean,
  output_asset_id      uuid,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint media_jobs_request_unique unique (user_id, request_id),
  constraint media_jobs_id_user_id_key unique (id, user_id),
  constraint media_jobs_subject_matches_kind check (
    (kind = 'character_reference' and character_id is not null and shot_id is null)
    or (kind in ('keyframe', 'video_clip') and shot_id is not null and character_id is null)
  ),
  -- Deferred (checked at commit): a character or shot that still has jobs
  -- can't be deleted on its own, while deleting the whole account (which
  -- removes the jobs too, through user_id) works whatever the cascade order.
  constraint media_jobs_character_owner_fk
    foreign key (character_id, user_id) references public.media_characters (id, user_id)
    deferrable initially deferred,
  constraint media_jobs_shot_owner_fk
    foreign key (shot_id, user_id) references public.media_shots (id, user_id)
    deferrable initially deferred,
  constraint media_jobs_failed_has_error check (status <> 'failed' or error_code is not null),
  constraint media_jobs_cancelled_error check ((status = 'cancelled') = (error_code is not distinct from 'CANCELLED')),
  constraint media_jobs_succeeded_no_error check (status <> 'succeeded' or error_code is null),
  constraint media_jobs_refund_after_failure check (not credits_refunded or status in ('failed', 'cancelled')),
  constraint media_jobs_output_on_success check (output_asset_id is null or status = 'succeeded'),
  constraint media_jobs_processing_has_task check (status <> 'provider_processing' or provider_task_id is not null),
  constraint media_jobs_lease_has_expiry check (lease_owner is null or lease_expires_at is not null)
);

comment on table public.media_jobs is
  'Media: one provider call per row (one job = one provider task = one credit charge "media_job:{id}"); legal transitions only, settled rows frozen.';

-- One provider task belongs to one job.
create unique index media_jobs_provider_task_unique
  on public.media_jobs (provider, provider_task_id)
  where provider_task_id is not null;

-- One active job per kind and subject (character or shot).
create unique index media_jobs_one_active_idx
  on public.media_jobs (kind, coalesce(character_id, shot_id))
  where status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling');

-- Due work for media_claim_jobs(): runnable jobs by next_run_at, and running
-- jobs by lease expiry (worker died mid-call).
create index media_jobs_due_idx
  on public.media_jobs (next_run_at)
  where status in ('queued', 'provider_processing', 'reconciling');

create index media_jobs_running_lease_idx
  on public.media_jobs (lease_expires_at)
  where status = 'running';

-- Video jobs holding (or about to take) a provider concurrency slot.
create index media_jobs_video_active_idx
  on public.media_jobs (provider)
  where kind = 'video_clip' and status in ('queued', 'running', 'provider_processing', 'reconciling');

-- Recovery: unstarted claims and refunds still pending.
create index media_jobs_unsettled_idx
  on public.media_jobs (user_id, created_at)
  where status = 'claimed' or (status in ('failed', 'cancelled') and not credits_refunded);

-- The user's runs in flight (media quota).
create index media_jobs_user_active_idx
  on public.media_jobs (user_id)
  where status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling');

create index media_jobs_character_idx
  on public.media_jobs (character_id, created_at desc)
  where character_id is not null;

create index media_jobs_shot_idx
  on public.media_jobs (shot_id, created_at desc)
  where shot_id is not null;


-- -----------------------------------------------------------------------------
-- media_assets
-- -----------------------------------------------------------------------------

create table public.media_assets (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  story_id     uuid not null,
  kind         text not null check (kind in ('character_reference', 'keyframe', 'video_clip')),
  character_id uuid,
  shot_id      uuid,
  -- The job that generated the file (kept as null if that job row goes).
  job_id       uuid,
  bucket       text not null check (bucket = 'media'),
  path         text not null
               check (char_length(path) between 1 and 512
                      and path ~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$' and path !~ '\.\.' and path !~ '//'),
  mime         text not null check (mime in ('image/png', 'image/jpeg', 'video/mp4')),
  byte_size    bigint not null check (byte_size between 1 and 52428800),
  width        integer not null check (width > 0),
  height       integer not null check (height > 0),
  duration_ms  integer check (duration_ms is null or duration_ms > 0),
  video_codec  text check (video_codec is null or char_length(video_codec) between 1 and 16),
  has_audio    boolean,
  sha256       text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  provider     text check (provider is null or char_length(provider) between 1 and 40),
  model        text check (model is null or char_length(model) between 1 and 100),
  status       text not null default 'ready' check (status in ('ready', 'deleted')),
  created_at   timestamptz not null default now(),

  constraint media_assets_path_unique unique (path),
  constraint media_assets_subject_matches_kind check (
    (kind = 'character_reference' and character_id is not null and shot_id is null)
    or (kind in ('keyframe', 'video_clip') and shot_id is not null and character_id is null)
  ),
  constraint media_assets_mime_matches_kind check ((kind = 'video_clip') = (mime = 'video/mp4')),
  constraint media_assets_video_metadata check (
    (kind = 'video_clip' and duration_ms is not null and has_audio is not null and video_codec is not null)
    or (kind <> 'video_clip' and duration_ms is null and has_audio is null and video_codec is null)
  ),
  constraint media_assets_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade,
  -- The subject is of the asset's story (and so of its owner).
  constraint media_assets_character_fk
    foreign key (character_id, story_id) references public.media_characters (id, story_id) on delete cascade,
  constraint media_assets_shot_fk
    foreign key (shot_id, story_id) references public.media_shots (id, story_id) on delete cascade,
  constraint media_assets_job_fk
    foreign key (job_id) references public.media_jobs (id) on delete set null
);

comment on table public.media_assets is
  'Media: one validated file in the private "media" bucket (served only through /api/media/assets/[id]); deleting a row leaves a storage tombstone.';

create index media_assets_character_idx
  on public.media_assets (character_id, created_at desc)
  where character_id is not null;

create index media_assets_shot_idx
  on public.media_assets (shot_id, created_at desc)
  where shot_id is not null;

create index media_assets_job_idx
  on public.media_assets (job_id)
  where job_id is not null;

create index media_assets_story_idx
  on public.media_assets (story_id);

create index media_assets_user_created_idx
  on public.media_assets (user_id, created_at desc);

-- Pointers to assets. Deferred: checked at commit (the asset may be written
-- in the same transaction); a deleted asset clears them.
alter table public.media_characters
  add constraint media_characters_approved_asset_fk
  foreign key (approved_asset_id) references public.media_assets (id)
  on delete set null deferrable initially deferred;

alter table public.media_shots
  add constraint media_shots_keyframe_asset_fk
  foreign key (keyframe_asset_id) references public.media_assets (id)
  on delete set null deferrable initially deferred;

alter table public.media_shots
  add constraint media_shots_selected_take_asset_fk
  foreign key (selected_take_asset_id) references public.media_assets (id)
  on delete set null deferrable initially deferred;

alter table public.media_jobs
  add constraint media_jobs_output_asset_fk
  foreign key (output_asset_id) references public.media_assets (id)
  on delete set null deferrable initially deferred;

create index media_characters_approved_asset_idx
  on public.media_characters (approved_asset_id)
  where approved_asset_id is not null;

create index media_shots_keyframe_asset_idx
  on public.media_shots (keyframe_asset_id)
  where keyframe_asset_id is not null;

create index media_shots_selected_take_asset_idx
  on public.media_shots (selected_take_asset_id)
  where selected_take_asset_id is not null;

create index media_jobs_output_asset_idx
  on public.media_jobs (output_asset_id)
  where output_asset_id is not null;


-- -----------------------------------------------------------------------------
-- media_storage_tombstones (server-only)
-- -----------------------------------------------------------------------------

create table public.media_storage_tombstones (
  id          uuid primary key default gen_random_uuid(),
  bucket      text not null check (char_length(bucket) between 1 and 63),
  path        text not null check (char_length(path) between 1 and 1024),
  created_at  timestamptz not null default now(),
  attempts    integer not null default 0 check (attempts >= 0),

  constraint media_storage_tombstones_object_unique unique (bucket, path)
);

comment on table public.media_storage_tombstones is
  'Server-only: Storage objects to delete (their asset rows are gone or marked deleted); drained by the media worker.';

create index media_storage_tombstones_created_idx
  on public.media_storage_tombstones (created_at);


-- -----------------------------------------------------------------------------
-- media_spend_reservations (server-only)
--
-- One row per job that may reach a provider: the estimated provider cost,
-- reserved before the charge, then the actual cost (or released when the job
-- never reached the provider). No foreign keys: spend history outlives the
-- job row (and the account) so the global caps stay right. Micro-dollars;
-- day and month are UTC.
-- -----------------------------------------------------------------------------

create table public.media_spend_reservations (
  job_id           uuid primary key,
  user_id          uuid not null,
  day              date not null,
  month            date not null,
  estimate_micros  bigint not null check (estimate_micros > 0),
  actual_micros    bigint check (actual_micros is null or actual_micros >= 0),
  released_at      timestamptz,
  created_at       timestamptz not null default now(),

  constraint media_spend_reservations_month_of_day
    check (month = date_trunc('month', day::timestamp)::date)
);

comment on table public.media_spend_reservations is
  'Server-only: provider USD spend per media job (micro-dollars, UTC day/month) for the fail-closed spending caps.';

create index media_spend_user_day_idx
  on public.media_spend_reservations (user_id, day)
  where released_at is null;

create index media_spend_user_month_idx
  on public.media_spend_reservations (user_id, month)
  where released_at is null;

create index media_spend_day_idx
  on public.media_spend_reservations (day)
  where released_at is null;

create index media_spend_month_idx
  on public.media_spend_reservations (month)
  where released_at is null;


-- -----------------------------------------------------------------------------
-- updated_at
-- -----------------------------------------------------------------------------

create trigger media_characters_set_updated_at
  before update on public.media_characters
  for each row execute function public.set_updated_at();

create trigger media_shots_set_updated_at
  before update on public.media_shots
  for each row execute function public.set_updated_at();

create trigger media_jobs_set_updated_at
  before update on public.media_jobs
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- Integrity triggers (enforced for every writer, including the service role).
-- Lifecycle and pinning violations raise P0001 with a hint naming the rule
-- (not check_violation, which the repositories treat as a content rejection).
-- -----------------------------------------------------------------------------

-- Characters: name_key is lower(btrim(display_name)), computed here so every
-- writer keys names the same way; owner, story and key never change; the
-- profile revision never goes back; the approved reference is a ready
-- reference image of this character.
create or replace function public.media_characters_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.name_key := lower(btrim(new.display_name));
  elsif new.user_id is distinct from old.user_id
     or new.story_id is distinct from old.story_id
     or new.name_key is distinct from old.name_key
     or lower(btrim(new.display_name)) is distinct from old.name_key
     or new.profile_revision < old.profile_revision then
    raise exception 'media character %: owner, story and name never change, and the revision never goes back', old.id
      using errcode = 'P0001', hint = 'media_character_immutable';
  end if;

  if new.approved_asset_id is not null
     and (tg_op = 'INSERT' or new.approved_asset_id is distinct from old.approved_asset_id)
     and not exists (
       select 1 from public.media_assets a
        where a.id = new.approved_asset_id
          and a.character_id = new.id
          and a.kind = 'character_reference'
          and a.status = 'ready'
     ) then
    raise exception 'the approved reference must be a ready reference image of this character'
      using errcode = 'P0001', hint = 'media_asset_pointer';
  end if;
  return new;
end;
$$;

create trigger media_characters_guard
  before insert or update on public.media_characters
  for each row execute function public.media_characters_guard();

-- Shots: pinned to a completed, generated (not edited) script version of the
-- user's own episode of this story, for a scene that version has; at most 60
-- per version (inserts for one version serialize on an advisory lock). The
-- pin, owner, story, episode and scene never change. The first frame and the
-- selected take are ready assets of this shot of the right kind.
create or replace function public.media_shots_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  ver record;
begin
  if tg_op = 'INSERT' then
    select ev.status, ev.kind, ev.user_id, ev.content, e.story_id, e.user_id as episode_user_id
      into ver
      from public.episode_versions ev
      join public.episodes e on e.id = ev.episode_id
     where ev.id = new.episode_version_id
       and ev.episode_id = new.episode_id;
    if not found
       or ver.status <> 'completed'
       or ver.kind = 'edit'
       or ver.user_id <> new.user_id
       or ver.episode_user_id <> new.user_id
       or ver.story_id <> new.story_id then
      raise exception 'a shot pins a completed, generated script version of the user''s own episode of this story'
        using errcode = 'P0001', hint = 'media_shot_version';
    end if;
    if jsonb_typeof(ver.content -> 'scenes') is distinct from 'array' then
      raise exception 'script version % has no scenes', new.episode_version_id
        using errcode = 'P0001', hint = 'media_shot_scene';
    end if;
    if not exists (
         select 1 from jsonb_array_elements(ver.content -> 'scenes') s
          where jsonb_typeof(s) = 'object' and s ->> 'number' = new.scene_number::text
       ) then
      raise exception 'script version % has no scene %', new.episode_version_id, new.scene_number
        using errcode = 'P0001', hint = 'media_shot_scene';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('public.media_shots:' || new.episode_version_id::text, 0));
    if (select count(*) from (
          select 1 from public.media_shots s where s.episode_version_id = new.episode_version_id limit 60
        ) x) >= 60 then
      raise exception 'shot limit reached (60 per script version)'
        using errcode = 'P0001', hint = 'media_shot_limit';
    end if;
  elsif new.user_id is distinct from old.user_id
     or new.story_id is distinct from old.story_id
     or new.episode_id is distinct from old.episode_id
     or new.episode_version_id is distinct from old.episode_version_id
     or new.scene_number is distinct from old.scene_number then
    raise exception 'media shot %: its script version, scene, episode, story and owner never change', old.id
      using errcode = 'P0001', hint = 'media_shot_immutable';
  end if;

  if new.keyframe_asset_id is not null
     and (tg_op = 'INSERT' or new.keyframe_asset_id is distinct from old.keyframe_asset_id)
     and not exists (
       select 1 from public.media_assets a
        where a.id = new.keyframe_asset_id and a.shot_id = new.id and a.kind = 'keyframe' and a.status = 'ready'
     ) then
    raise exception 'the first frame must be a ready keyframe of this shot'
      using errcode = 'P0001', hint = 'media_asset_pointer';
  end if;
  if new.selected_take_asset_id is not null
     and (tg_op = 'INSERT' or new.selected_take_asset_id is distinct from old.selected_take_asset_id)
     and not exists (
       select 1 from public.media_assets a
        where a.id = new.selected_take_asset_id and a.shot_id = new.id and a.kind = 'video_clip' and a.status = 'ready'
     ) then
    raise exception 'the selected take must be a ready clip of this shot'
      using errcode = 'P0001', hint = 'media_asset_pointer';
  end if;
  return new;
end;
$$;

create trigger media_shots_guard
  before insert or update on public.media_shots
  for each row execute function public.media_shots_guard();

-- Shot characters: at most 3 per shot, of the shot's story (the shot row is
-- locked so concurrent inserts count right); links never change in place.
create or replace function public.media_shot_characters_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_shot_story uuid;
  v_character_story uuid;
begin
  if tg_op = 'UPDATE' then
    raise exception 'a shot''s character links never change (remove and add them instead)'
      using errcode = 'P0001', hint = 'media_shot_character_immutable';
  end if;
  select s.story_id into v_shot_story from public.media_shots s where s.id = new.shot_id for update;
  select c.story_id into v_character_story from public.media_characters c where c.id = new.character_id;
  if v_shot_story is distinct from v_character_story and v_shot_story is not null and v_character_story is not null then
    raise exception 'a shot references characters of its own story'
      using errcode = 'P0001', hint = 'media_shot_character_story';
  end if;
  if (select count(*) from public.media_shot_characters sc where sc.shot_id = new.shot_id) >= 3 then
    raise exception 'a shot references at most 3 characters'
      using errcode = 'P0001', hint = 'media_shot_character_limit';
  end if;
  return new;
end;
$$;

create trigger media_shot_characters_guard
  before insert or update on public.media_shot_characters
  for each row execute function public.media_shot_characters_guard();

-- Jobs are created claimed: not runnable, not charged, nothing at a provider.
create or replace function public.media_jobs_start_claimed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.status := 'claimed';
  new.credits_refunded := false;
  new.actual_usd_micros := null;
  new.provider_task_id := null;
  new.attempts := 0;
  new.next_run_at := null;
  new.lease_owner := null;
  new.lease_expires_at := null;
  new.submitted_at := null;
  new.deadline_at := null;
  new.reconcile_until := null;
  new.completed_at := null;
  new.error_code := null;
  new.error_retryable := null;
  new.output_asset_id := null;
  return new;
end;
$$;

create trigger media_jobs_start_claimed
  before insert on public.media_jobs
  for each row execute function public.media_jobs_start_claimed();

-- Job lifecycle. Legal transitions only:
--   claimed             → queued | failed | cancelled
--   queued              → running | cancelled | failed
--   running             → queued | provider_processing | reconciling | succeeded | failed
--   provider_processing → provider_processing | reconciling | succeeded | failed
--   reconciling         → reconciling | provider_processing | queued | succeeded | failed
-- (an update that keeps an active status — a lease, a backoff — is allowed).
-- Owner, request, kind, subject, price, input and created_at never change; a
-- provider task id, once known, never changes, and a job with one is never
-- queued again (no blind resubmission). Succeeding needs a ready asset this
-- job produced. Settled rows (succeeded, failed, cancelled) are frozen except
-- for refund bookkeeping (credits_refunded false → true), the actual provider
-- cost, and the output pointer being cleared when its asset is deleted.
-- Entering a settled status ends the lease and stamps completed_at.
create or replace function public.media_jobs_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_settled constant text[] := array['succeeded', 'failed', 'cancelled'];
  v_free constant text[] := array['credits_refunded', 'actual_usd_micros', 'output_asset_id', 'updated_at'];
begin
  if new.user_id is distinct from old.user_id
     or new.request_id is distinct from old.request_id
     or new.kind is distinct from old.kind
     or new.character_id is distinct from old.character_id
     or new.shot_id is distinct from old.shot_id
     or new.credits_charged is distinct from old.credits_charged
     or new.estimate_usd_micros is distinct from old.estimate_usd_micros
     or new.provider is distinct from old.provider
     or new.model is distinct from old.model
     or new.price_version is distinct from old.price_version
     or new.input is distinct from old.input
     or new.created_at is distinct from old.created_at
     or (old.provider_task_id is not null and new.provider_task_id is distinct from old.provider_task_id) then
    raise exception 'media job %: owner, request, subject, price, input and provider task never change', old.id
      using errcode = 'P0001', hint = 'media_job_immutable';
  end if;

  if old.status = any (v_settled) then
    if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free)
       or (old.credits_refunded and not new.credits_refunded)
       or (new.output_asset_id is not null and new.output_asset_id is distinct from old.output_asset_id)
       or (old.actual_usd_micros is not null and new.actual_usd_micros is null) then
      raise exception 'media job % is settled and cannot change', old.id
        using errcode = 'P0001', hint = 'media_job_settled';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'claimed' and new.status in ('queued', 'failed', 'cancelled'))
    or (old.status = 'queued' and new.status in ('running', 'cancelled', 'failed'))
    or (old.status = 'running' and new.status in ('queued', 'provider_processing', 'reconciling', 'succeeded', 'failed'))
    or (old.status = 'provider_processing' and new.status in ('reconciling', 'succeeded', 'failed'))
    or (old.status = 'reconciling' and new.status in ('provider_processing', 'queued', 'succeeded', 'failed'))
  ) then
    raise exception 'media job %: % -> % is not a legal transition', old.id, old.status, new.status
      using errcode = 'P0001', hint = 'media_job_transition';
  end if;

  if new.status = 'queued' and new.provider_task_id is not null then
    raise exception 'media job % has a provider task and is never submitted again', old.id
      using errcode = 'P0001', hint = 'media_job_transition';
  end if;

  if new.lease_owner is null then
    new.lease_expires_at := null;
  end if;

  if new.status = any (v_settled) then
    new.lease_owner := null;
    new.lease_expires_at := null;
    new.next_run_at := null;
    new.completed_at := coalesce(new.completed_at, now());
    if new.status = 'succeeded' then
      if new.output_asset_id is null or not exists (
           select 1 from public.media_assets a
            where a.id = new.output_asset_id and a.job_id = new.id and a.status = 'ready'
         ) then
        raise exception 'media job % succeeds only with a ready asset it produced', old.id
          using errcode = 'P0001', hint = 'media_job_output';
      end if;
      new.error_code := null;
      new.error_retryable := null;
    elsif new.status = 'cancelled' then
      new.error_code := 'CANCELLED';
    end if;
  elsif new.status in ('queued', 'provider_processing', 'reconciling') then
    -- A runnable job is always due at some point.
    new.next_run_at := coalesce(new.next_run_at, now());
  end if;
  return new;
end;
$$;

create trigger media_jobs_guard
  before update on public.media_jobs
  for each row execute function public.media_jobs_guard();

-- Only an unstarted claim (refused before any charge) is deleted on its own:
-- every other job keeps its charge and refund record. Deleting the account
-- (a cascade, inside another trigger) removes everything.
create or replace function public.media_jobs_guard_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'claimed' and pg_trigger_depth() <= 1 then
    raise exception 'media job % is % and cannot be deleted', old.id, old.status
      using errcode = 'P0001', hint = 'media_job_delete';
  end if;
  return old;
end;
$$;

create trigger media_jobs_guard_delete
  before delete on public.media_jobs
  for each row execute function public.media_jobs_guard_delete();

-- A deleted claim never reached a provider: its spend reservation (if the
-- refusal came after it) stops counting, even if the caller didn't release
-- it. SECURITY DEFINER so it works whoever deletes the row.
create or replace function public.media_jobs_release_claim_spend()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.media_spend_reservations
     set released_at = coalesce(released_at, now())
   where job_id = old.id
     and actual_micros is null;
  return null;
end;
$$;

create trigger media_jobs_release_claim_spend
  after delete on public.media_jobs
  for each row
  when (old.status = 'claimed')
  execute function public.media_jobs_release_claim_spend();

-- Assets are created ready, by the job that generated them (same owner, kind
-- and subject); afterwards only `ready → deleted` (one way) and the job link
-- being cleared when the job row goes.
create or replace function public.media_assets_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_job record;
begin
  if tg_op = 'INSERT' then
    new.status := 'ready';
    if new.job_id is not null then
      select j.user_id, j.kind, j.character_id, j.shot_id into v_job
        from public.media_jobs j
       where j.id = new.job_id;
      if not found
         or v_job.user_id <> new.user_id
         or v_job.kind <> new.kind
         or v_job.character_id is distinct from new.character_id
         or v_job.shot_id is distinct from new.shot_id then
        raise exception 'media asset: job % did not generate this %', new.job_id, new.kind
          using errcode = 'P0001', hint = 'media_asset_job';
      end if;
    end if;
    return new;
  end if;

  if (to_jsonb(new) - array['status', 'job_id']) is distinct from (to_jsonb(old) - array['status', 'job_id'])
     or (new.status is distinct from old.status and not (old.status = 'ready' and new.status = 'deleted'))
     or (new.job_id is not null and new.job_id is distinct from old.job_id) then
    raise exception 'media asset % cannot change (it can only be marked deleted)', old.id
      using errcode = 'P0001', hint = 'media_asset_immutable';
  end if;
  return new;
end;
$$;

create trigger media_assets_guard
  before insert or update on public.media_assets
  for each row execute function public.media_assets_guard();

-- A deleted asset (row removed, or marked deleted) leaves a tombstone for its
-- Storage object; marking it deleted also clears the pointers to it (a
-- removed row clears them through the foreign keys). SECURITY DEFINER so the
-- tombstone is written whoever deletes the row (e.g. an account deletion's
-- cascade).
create or replace function public.media_assets_tombstone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.media_storage_tombstones (bucket, path)
  values (old.bucket, old.path)
  on conflict (bucket, path) do nothing;
  if tg_op = 'UPDATE' then
    update public.media_characters set approved_asset_id = null where approved_asset_id = old.id;
    update public.media_shots set keyframe_asset_id = null where keyframe_asset_id = old.id;
    update public.media_shots set selected_take_asset_id = null where selected_take_asset_id = old.id;
  end if;
  return null;
end;
$$;

create trigger media_assets_tombstone_on_delete
  after delete on public.media_assets
  for each row execute function public.media_assets_tombstone();

create trigger media_assets_tombstone_on_soft_delete
  after update of status on public.media_assets
  for each row
  when (old.status = 'ready' and new.status = 'deleted')
  execute function public.media_assets_tombstone();

revoke all on function public.media_characters_guard() from public, anon, authenticated;
revoke all on function public.media_shots_guard() from public, anon, authenticated;
revoke all on function public.media_shot_characters_guard() from public, anon, authenticated;
revoke all on function public.media_jobs_start_claimed() from public, anon, authenticated;
revoke all on function public.media_jobs_guard() from public, anon, authenticated;
revoke all on function public.media_jobs_guard_delete() from public, anon, authenticated;
revoke all on function public.media_jobs_release_claim_spend() from public, anon, authenticated;
revoke all on function public.media_assets_guard() from public, anon, authenticated;
revoke all on function public.media_assets_tombstone() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- media_claim_jobs(worker, limit, lease_seconds, slots) — the worker's lease.
--
-- Leases up to `p_limit` due jobs, oldest next_run_at first: runnable jobs
-- (queued, provider_processing, reconciling) whose next_run_at has passed,
-- and running jobs whose lease expired or was dropped (the worker died
-- mid-call: the worker recovers them, never re-calls blindly). A job leased by another worker is
-- skipped until its lease expires (FOR UPDATE SKIP LOCKED, and the lease is
-- re-checked on the locked row). A queued video_clip job is leased only while
-- its provider has a free concurrency slot (`p_slots` = {"<provider>": n};
-- a provider not listed has none): busy = video jobs running,
-- provider_processing or reconciling, plus queued ones under a live lease
-- (just handed out, about to submit). Slot decisions serialize on one
-- transaction-level advisory lock, so concurrent workers can't both take the
-- last slot. Sets lease_owner = p_worker and lease_expires_at = now() +
-- p_lease_seconds; every later worker write is guarded by that owner.
-- -----------------------------------------------------------------------------

create or replace function public.media_claim_jobs(
  p_worker        text,
  p_limit         integer,
  p_lease_seconds integer,
  p_slots         jsonb
)
returns setof public.media_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.media_jobs;
  v_claimed integer := 0;
  v_slots_locked boolean := false;
  v_slots integer;
  v_busy integer;
begin
  if p_worker is null or char_length(p_worker) not between 1 and 100 or btrim(p_worker) = '' then
    raise exception 'media_claim_jobs: the worker id must be 1-100 characters' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'media_claim_jobs: the limit must be 1-100' using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds not between 1 and 3600 then
    raise exception 'media_claim_jobs: the lease must be 1-3600 seconds' using errcode = '22023';
  end if;
  if p_slots is null or jsonb_typeof(p_slots) <> 'object' then
    raise exception 'media_claim_jobs: slots must be a JSON object' using errcode = '22023';
  end if;

  for v_job in
    select j.*
      from public.media_jobs j
     where ((j.status in ('queued', 'provider_processing', 'reconciling') and j.next_run_at <= now())
            or (j.status = 'running' and (j.lease_expires_at is null or j.lease_expires_at < now())))
       and (j.lease_owner is null or j.lease_expires_at < now())
     order by j.next_run_at nulls first, j.id
       for update of j skip locked
  loop
    if v_job.status = 'queued' and v_job.kind = 'video_clip' then
      if not v_slots_locked then
        perform pg_advisory_xact_lock(hashtextextended('public.media_jobs:provider_slots', 0));
        v_slots_locked := true;
      end if;
      v_slots := case
        when jsonb_typeof(p_slots -> v_job.provider) = 'number'
          then least(greatest(floor((p_slots ->> v_job.provider)::numeric), 0), 1000)::integer
        else 0
      end;
      select count(*) into v_busy
        from public.media_jobs a
       where a.kind = 'video_clip'
         and a.provider = v_job.provider
         and (a.status in ('running', 'provider_processing', 'reconciling')
              or (a.status = 'queued' and a.lease_owner is not null and a.lease_expires_at > now()));
      if v_busy >= v_slots then
        continue;
      end if;
    end if;

    update public.media_jobs
       set lease_owner = p_worker,
           lease_expires_at = now() + make_interval(secs => p_lease_seconds)
     where id = v_job.id
     returning * into v_job;
    return next v_job;

    v_claimed := v_claimed + 1;
    exit when v_claimed >= p_limit;
  end loop;
  return;
end;
$$;

comment on function public.media_claim_jobs(text, integer, integer, jsonb) is
  'Service-only: leases due media jobs (SKIP LOCKED; queued video jobs only within their provider''s concurrency slots).';


-- -----------------------------------------------------------------------------
-- media_reserve_spend(job, user, estimate, caps…) — fail-closed spending caps.
--
-- Raises on any null argument or a non-positive estimate or cap (the caller
-- refuses on any error). Reservations serialize on one advisory lock. A job
-- that already has a live reservation of this user gets true again
-- (idempotent); a released one (or another user's) gets false. A new
-- reservation needs the job to be this user's claimed job. Spend is the sum
-- of coalesce(actual, estimate) over unreleased reservations of the UTC day
-- and month, for the user and for everyone: over any of the four caps → false
-- (nothing reserved); otherwise the reservation is written → true.
-- -----------------------------------------------------------------------------

create or replace function public.media_reserve_spend(
  p_job_id           uuid,
  p_user_id          uuid,
  p_estimate_micros  bigint,
  p_user_day_cap     bigint,
  p_user_month_cap   bigint,
  p_global_day_cap   bigint,
  p_global_month_cap bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day   date := (now() at time zone 'utc')::date;
  v_month date := date_trunc('month', now() at time zone 'utc')::date;
  v_existing public.media_spend_reservations;
begin
  if p_job_id is null or p_user_id is null
     or p_estimate_micros is null or p_estimate_micros <= 0
     or p_user_day_cap is null or p_user_day_cap <= 0
     or p_user_month_cap is null or p_user_month_cap <= 0
     or p_global_day_cap is null or p_global_day_cap <= 0
     or p_global_month_cap is null or p_global_month_cap <= 0 then
    raise exception 'media_reserve_spend: every argument is required; the estimate and the caps must be positive'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('public.media_spend_reservations', 0));

  select * into v_existing from public.media_spend_reservations r where r.job_id = p_job_id;
  if found then
    return v_existing.user_id = p_user_id and v_existing.released_at is null;
  end if;

  if not exists (
    select 1 from public.media_jobs j
     where j.id = p_job_id and j.user_id = p_user_id and j.status = 'claimed'
  ) then
    raise exception 'media_reserve_spend: job % is not a claimed media job of this user', p_job_id
      using errcode = '22023';
  end if;

  if (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
        from public.media_spend_reservations r
       where r.user_id = p_user_id and r.day = v_day and r.released_at is null) + p_estimate_micros > p_user_day_cap
     or (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
           from public.media_spend_reservations r
          where r.user_id = p_user_id and r.month = v_month and r.released_at is null) + p_estimate_micros > p_user_month_cap
     or (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
           from public.media_spend_reservations r
          where r.day = v_day and r.released_at is null) + p_estimate_micros > p_global_day_cap
     or (select coalesce(sum(coalesce(r.actual_micros, r.estimate_micros)), 0)
           from public.media_spend_reservations r
          where r.month = v_month and r.released_at is null) + p_estimate_micros > p_global_month_cap then
    return false;
  end if;

  insert into public.media_spend_reservations (job_id, user_id, day, month, estimate_micros)
  values (p_job_id, p_user_id, v_day, v_month, p_estimate_micros);
  return true;
end;
$$;

comment on function public.media_reserve_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint) is
  'Service-only: reserves a media job''s estimated provider spend under the user and global day/month caps (micro-USD); raises on missing caps.';


-- -----------------------------------------------------------------------------
-- media_finalize_spend(job, actual, release) — after the provider answered.
--
--   release = false: records the actual cost (required, ≥ 0); it replaces the
--                    estimate in the cap sums (and un-releases a reservation:
--                    the job did reach the provider).
--   release = true:  the job never reached the provider: the reservation no
--                    longer counts (actual must be null). A reservation with
--                    a recorded cost is never released.
-- Idempotent; a job without a reservation is a no-op.
-- -----------------------------------------------------------------------------

create or replace function public.media_finalize_spend(
  p_job_id        uuid,
  p_actual_micros bigint,
  p_release       boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_job_id is null or p_release is null then
    raise exception 'media_finalize_spend: the job and the release flag are required' using errcode = '22023';
  end if;
  if p_release and p_actual_micros is not null then
    raise exception 'media_finalize_spend: a released reservation records no cost' using errcode = '22023';
  end if;
  if not p_release and (p_actual_micros is null or p_actual_micros < 0) then
    raise exception 'media_finalize_spend: the actual cost is required and must not be negative' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('public.media_spend_reservations', 0));

  if p_release then
    update public.media_spend_reservations
       set released_at = coalesce(released_at, now())
     where job_id = p_job_id
       and actual_micros is null;
  else
    update public.media_spend_reservations
       set actual_micros = p_actual_micros,
           released_at = null
     where job_id = p_job_id;
  end if;
end;
$$;

comment on function public.media_finalize_spend(uuid, bigint, boolean) is
  'Service-only: records a media job''s actual provider cost, or releases the reservation of a job that never reached the provider.';


-- -----------------------------------------------------------------------------
-- Storage: one private bucket (D-7). Only where Supabase Storage exists (not
-- in the plain-PostgreSQL test cluster). No storage.objects policies: only
-- the server (service role) reads or writes files; browsers get them through
-- /api/media/assets/[id].
-- -----------------------------------------------------------------------------

do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage.buckets does not exist (no Supabase Storage): the media bucket is not created';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('media', 'media', false, 52428800, array['image/png', 'image/jpeg', 'video/mp4'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;
end $$;


-- -----------------------------------------------------------------------------
-- Access
--   media_characters, media_shots, media_shot_characters, media_jobs,
--   media_assets: users read their own rows (jobs and assets without their
--   internal columns); every write is server-only.
--   media_storage_tombstones, media_spend_reservations: server-only.
--   Functions: service_role only.
-- -----------------------------------------------------------------------------

alter table public.media_characters enable row level security;
alter table public.media_shots enable row level security;
alter table public.media_shot_characters enable row level security;
alter table public.media_jobs enable row level security;
alter table public.media_assets enable row level security;
alter table public.media_storage_tombstones enable row level security;
alter table public.media_spend_reservations enable row level security;

revoke all on table
  public.media_characters,
  public.media_shots,
  public.media_shot_characters,
  public.media_jobs,
  public.media_assets,
  public.media_storage_tombstones,
  public.media_spend_reservations
from public, anon, authenticated;

grant select, insert, update, delete on table
  public.media_characters,
  public.media_shots,
  public.media_shot_characters,
  public.media_jobs,
  public.media_assets,
  public.media_storage_tombstones,
  public.media_spend_reservations
to service_role;

grant select (
  id, user_id, story_id, name_key, display_name, linked_story_version_id, appearance, wardrobe, consistent_traits,
  approved_asset_id, profile_revision, created_at, updated_at
) on public.media_characters to authenticated;

grant select (
  id, user_id, story_id, episode_id, episode_version_id, scene_number, position, prompt, duration_seconds, audio_mode,
  aspect, resolution, keyframe_asset_id, selected_take_asset_id, created_at, updated_at
) on public.media_shots to authenticated;

grant select (shot_id, character_id, user_id) on public.media_shot_characters to authenticated;

-- Not the request id, provider, model, price, input, provider task, attempts,
-- scheduling, lease or USD cost.
grant select (
  id, user_id, kind, character_id, shot_id, status, credits_refunded, credits_charged, submitted_at, completed_at,
  error_code, error_retryable, output_asset_id, created_at, updated_at
) on public.media_jobs to authenticated;

-- Not the bucket, path, checksum, provider or model.
grant select (
  id, user_id, story_id, kind, character_id, shot_id, job_id, mime, byte_size, width, height, duration_ms, video_codec,
  has_audio, status, created_at
) on public.media_assets to authenticated;

create policy "Users can read their own media characters"
  on public.media_characters for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own media shots"
  on public.media_shots for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own media shot characters"
  on public.media_shot_characters for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own media jobs"
  on public.media_jobs for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own media assets"
  on public.media_assets for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- The anonymous-session guard (20261009150000_anonymous_guard.sql), the same
-- condition on every table authenticated can reach.

create policy "Anonymous sessions have no access"
  on public.media_characters
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

create policy "Anonymous sessions have no access"
  on public.media_shots
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

create policy "Anonymous sessions have no access"
  on public.media_shot_characters
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

create policy "Anonymous sessions have no access"
  on public.media_jobs
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

create policy "Anonymous sessions have no access"
  on public.media_assets
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

revoke all on function public.media_claim_jobs(text, integer, integer, jsonb) from public, anon, authenticated;
revoke all on function public.media_reserve_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint)
  from public, anon, authenticated;
revoke all on function public.media_finalize_spend(uuid, bigint, boolean) from public, anon, authenticated;

grant execute on function public.media_claim_jobs(text, integer, integer, jsonb) to service_role;
grant execute on function public.media_reserve_spend(uuid, uuid, bigint, bigint, bigint, bigint, bigint) to service_role;
grant execute on function public.media_finalize_spend(uuid, bigint, boolean) to service_role;
