-- =============================================================================
-- Review item R-15, Phase 2 — locations and scene mappings
--
--   visual_bible_runs.kind  gains 'locations': a paid extraction that merges
--                           the scripts' location texts into one canonical
--                           list, drafts each new place and maps every
--                           unmapped scene to one (target_name_key stays null
--                           for it; every Phase 1 rule still holds). Its
--                           stored result is { newLocations: [{ id, name }],
--                           mappedScenes, unplacedScenes, keptScenes } —
--                           written only by media_apply_location_extraction.
--   media_locations         a story's places: name (unique per story by its
--                           key lower(btrim(name)), computed here), a visual
--                           description, day notes and night notes, where it
--                           came from (an extraction or the user) and a
--                           revision the guard owns (bumped whenever the
--                           name, description or notes change; the page's
--                           edits compare-and-swap on it). At most 40 per
--                           story (VISUAL_BIBLE_LOCATION_LIMITS.perStory),
--                           counted under the story's advisory lock.
--   media_location_scenes   which location a scene of an exact, completed,
--                           generated (never an edit) script version shows,
--                           keyed by (script version, scene number), with a
--                           snapshot of that scene's location text and time
--                           of day that must equal the version's content.
--                           location_id is null only for the user's explicit
--                           "No location". Removing a location deletes its
--                           rows in every version (its scenes are unmapped
--                           again). Rows of a newer script version are new
--                           rows: an extraction, a carry-over (computed in
--                           TypeScript, lib/visual-bible/locations.ts — the
--                           one normalization) or the user's own move; a row
--                           is never re-pinned. "Outdated" is computed on
--                           read, never stored.
--   media_apply_location_extraction(...)   one transaction that stores an
--                           extraction's validated answer and completes its
--                           run (idempotent by run id).
--   media_merge_locations(...)             merges one location into another
--                           (compare-and-swap on the source's revision).
--
-- Writes are server-only (service_role: lib/visual-bible/repository.ts, with
-- the client its service hands over). Users read their own rows (every
-- column: nothing here is internal) through RLS. Rule violations raise P0001
-- with a hint naming the rule — never check_violation, which the
-- repositories treat as a content rejection; the CHECK constraints bound the
-- content itself (23514, a content rejection).
--
-- Additive (expand): one constraint replaced with a wider one (the kinds),
-- two new tables with their triggers, policies and grants, two new
-- functions. The deployed Phase 1 code never writes the new kind and never
-- reads the new tables. ops_unsettled_users, ops_unsettled_runs and
-- ops_ai_failures_daily read visual_bible_runs by status whatever the kind,
-- so they cover the new kind unchanged (scripts/db/media-locations-test.sql
-- checks it).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- visual_bible_runs: the kind 'locations'
-- -----------------------------------------------------------------------------

alter table public.visual_bible_runs
  drop constraint visual_bible_runs_kind_check;

alter table public.visual_bible_runs
  add constraint visual_bible_runs_kind_check
  check (kind in ('cast_looks', 'character_look', 'locations'));

-- visual_bible_runs_target_matches_kind is unchanged: only a character_look
-- has a target, so a locations run has none.

comment on table public.visual_bible_runs is
  'Visual bible AI runs (character looks, locations): one row per paid request; look drafts are suggestions in the result; a locations run''s answer is stored by media_apply_location_extraction; server-only writes; credits via the credit service.';


-- -----------------------------------------------------------------------------
-- media_locations
-- -----------------------------------------------------------------------------

create table public.media_locations (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users (id) on delete cascade,
  story_id             uuid not null,
  -- VISUAL_BIBLE_LOCATION_LIMITS.nameMax.
  name                 text not null check (char_length(name) between 1 and 80 and btrim(name) <> ''),
  -- lower(btrim(name)), always set by the guard below (writers needn't pass
  -- it): unique per story. Lower-casing can lengthen a name (İ → i̇), so the
  -- key gets twice the name's bound.
  name_key             text not null default ''
                       check (char_length(name_key) between 1 and 160 and btrim(name_key) <> ''),
  -- VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax / notesMax: what the place
  -- looks like, and what changes by day and by night.
  description          text not null default '' check (char_length(description) <= 800),
  day_notes            text not null default '' check (char_length(day_notes) <= 300),
  night_notes          text not null default '' check (char_length(night_notes) <= 300),
  -- 'extracted' by a locations run (named below) or added by the user.
  origin               text not null default 'user' check (origin in ('extracted', 'user')),
  -- The extraction that created it (null for the user's own, or once that
  -- run was deleted).
  extracted_by_run_id  uuid references public.visual_bible_runs (id) on delete set null,
  -- Owned by the guard: starts at 1 and goes up by one whenever the name,
  -- description or notes change; whatever a writer puts in it is ignored.
  revision             integer not null default 1 check (revision >= 1),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint media_locations_story_name_unique unique (story_id, name_key),
  constraint media_locations_id_user_id_key unique (id, user_id),
  constraint media_locations_id_story_id_key unique (id, story_id),
  constraint media_locations_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade,
  constraint media_locations_run_matches_origin
    check (origin = 'extracted' or extracted_by_run_id is null)
);

comment on table public.media_locations is
  'Visual bible: a story''s locations (name unique per story by lower(btrim(name)), description, day/night notes, guard-owned revision); at most 40 per story; server-only writes.';
comment on column public.media_locations.revision is
  'Bumped by media_locations_guard whenever name, description, day_notes or night_notes change; edits, merges and removals compare it with the revision the page showed.';

-- The owner's reads (and the account's foreign-key lookups).
create index media_locations_user_story_idx
  on public.media_locations (user_id, story_id);

-- The lookup the run's foreign key makes when a run is deleted.
create index media_locations_run_idx
  on public.media_locations (extracted_by_run_id)
  where extracted_by_run_id is not null;

create trigger media_locations_set_updated_at
  before update on public.media_locations
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- media_location_scenes
-- -----------------------------------------------------------------------------

create table public.media_location_scenes (
  user_id              uuid not null references auth.users (id) on delete cascade,
  story_id             uuid not null,
  episode_id           uuid not null,
  -- The exact script version (completed, generated — never an edit — of
  -- this episode of this story, the user's own; checked on insert) and its
  -- scene. EPISODE_LIMITS.scenesMax.
  episode_version_id   uuid not null,
  scene_number         integer not null check (scene_number between 1 and 12),
  -- The scene's location text and time of day in that version (equal to its
  -- content, checked on insert): what the page shows, and what a carry-over
  -- to a newer version compares. scene.location is text(120); TIMES_OF_DAY.
  source_location      text not null check (char_length(source_location) <= 120),
  source_time_of_day   text not null
                       check (source_time_of_day in ('day', 'night', 'dawn', 'dusk', 'continuous')),
  -- The location the scene shows; null only for the user's "No location".
  location_id          uuid,
  -- Who decided: an extraction ('ai'), a carry-over from the previous script
  -- version ('carried'), or the user ('user').
  assigned_by          text not null check (assigned_by in ('ai', 'user', 'carried')),
  -- The extraction that mapped it (set for 'ai' rows; null once the run was deleted).
  run_id               uuid references public.visual_bible_runs (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint media_location_scenes_pkey primary key (episode_version_id, scene_number),
  constraint media_location_scenes_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade,
  constraint media_location_scenes_episode_owner_fk
    foreign key (episode_id, user_id) references public.episodes (id, user_id) on delete cascade,
  constraint media_location_scenes_version_fk
    foreign key (episode_version_id, episode_id) references public.episode_versions (id, episode_id) on delete cascade,
  -- A location of the same story; removing it removes its rows in every version.
  constraint media_location_scenes_location_fk
    foreign key (location_id, story_id) references public.media_locations (id, story_id) on delete cascade,
  constraint media_location_scenes_null_is_user
    check (location_id is not null or assigned_by = 'user')
);

comment on table public.media_location_scenes is
  'Visual bible: the location of one scene of a pinned, completed, generated script version, with a snapshot of the scene''s location text and time of day; null location = the user''s "No location"; server-only writes.';

-- The story page's reads (a story's rows, per episode).
create index media_location_scenes_story_episode_idx
  on public.media_location_scenes (story_id, episode_id);

-- A location's rows (its card, merges, and the cascade when it is removed).
create index media_location_scenes_location_idx
  on public.media_location_scenes (location_id)
  where location_id is not null;

-- The lookups the episode's, the account's and the run's foreign keys make.
create index media_location_scenes_episode_idx
  on public.media_location_scenes (episode_id);

create index media_location_scenes_user_idx
  on public.media_location_scenes (user_id);

create index media_location_scenes_run_idx
  on public.media_location_scenes (run_id)
  where run_id is not null;

create trigger media_location_scenes_set_updated_at
  before update on public.media_location_scenes
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- Integrity triggers (enforced for every writer, including the service role).
-- -----------------------------------------------------------------------------

-- Locations:
--   insert   name_key := lower(btrim(name)); revision := 1; an extracted
--            location names the locations run of this user and story that
--            made it, and a user's names none (hint media_location_run); at
--            most 40 per story,
--            counted under the story's advisory lock, which every insert and
--            every rename takes (hint media_location_limit)
--   update   id, owner, story, origin and created_at never change, and the
--            run only goes (set null when it is deleted) (hint
--            media_location_immutable); name_key follows the name; the
--            revision goes up by one exactly when the name, description, day
--            notes or night notes change
create or replace function public.media_locations_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- VISUAL_BIBLE_LOCATION_LIMITS.perStory (lib/config/visual-bible.ts).
  v_limit constant integer := 40;
begin
  if tg_op = 'INSERT' then
    new.name_key := lower(btrim(new.name));
    new.revision := 1;
    if coalesce(new.origin = 'extracted', false) is distinct from (new.extracted_by_run_id is not null) then
      raise exception 'an extracted location names the run that extracted it, and only an extracted one names a run'
        using errcode = 'P0001', hint = 'media_location_run';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('public.media_locations:' || new.story_id::text, 0));
    if (select count(*) from (
          select 1 from public.media_locations l where l.story_id = new.story_id limit v_limit
        ) x) >= v_limit then
      raise exception 'location limit reached (% per story)', v_limit
        using errcode = 'P0001', hint = 'media_location_limit';
    end if;
  else
    if new.id is distinct from old.id
       or new.user_id is distinct from old.user_id
       or new.story_id is distinct from old.story_id
       or new.origin is distinct from old.origin
       or new.created_at is distinct from old.created_at
       or (new.extracted_by_run_id is distinct from old.extracted_by_run_id and new.extracted_by_run_id is not null) then
      raise exception 'media location %: owner, story, origin and run never change', old.id
        using errcode = 'P0001', hint = 'media_location_immutable';
    end if;

    new.name_key := lower(btrim(new.name));
    if new.name_key is distinct from old.name_key then
      -- A rename meets an extraction's name lookup (media_apply_location_extraction) in order.
      perform pg_advisory_xact_lock(hashtextextended('public.media_locations:' || new.story_id::text, 0));
    end if;

    if new.name is distinct from old.name
       or new.description is distinct from old.description
       or new.day_notes is distinct from old.day_notes
       or new.night_notes is distinct from old.night_notes then
      new.revision := old.revision + 1;
    else
      new.revision := old.revision;
    end if;
  end if;

  if new.extracted_by_run_id is not null
     and tg_op = 'INSERT'
     and not exists (
       select 1 from public.visual_bible_runs r
        where r.id = new.extracted_by_run_id
          and r.user_id = new.user_id
          and r.story_id = new.story_id
          and r.kind = 'locations'
     ) then
    raise exception 'an extracted location names a locations run of its own story'
      using errcode = 'P0001', hint = 'media_location_run';
  end if;
  return new;
end;
$$;

create trigger media_locations_guard
  before insert or update on public.media_locations
  for each row execute function public.media_locations_guard();

-- Scene mappings:
--   insert   the version is a completed, generated (kind <> 'edit') version
--            of this episode, of this story, the user's own (hint
--            media_location_scene_version); its content has this scene (hint
--            media_location_scene_scene) and the snapshot equals that
--            scene's location and timeOfDay exactly (hint
--            media_location_scene_snapshot); an 'ai' row names the locations
--            run of this user and story that mapped it (hint
--            media_location_run)
--   update   only location_id, assigned_by, run_id and updated_at change;
--            assigned_by only becomes 'user' (a move by hand) and run_id
--            only goes (set null when the run is deleted) (hint
--            media_location_scene_immutable)
--   always   a null location is the user's "No location" (hint
--            media_location_scene_no_location)
-- The location's story is the row's (the composite foreign key).
create or replace function public.media_location_scenes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_free constant text[] := array['location_id', 'assigned_by', 'run_id', 'updated_at'];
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
      raise exception 'a scene''s location pins a completed, generated script version of the user''s own episode of this story'
        using errcode = 'P0001', hint = 'media_location_scene_version';
    end if;
    if jsonb_typeof(ver.content -> 'scenes') is distinct from 'array' then
      raise exception 'script version % has no scenes', new.episode_version_id
        using errcode = 'P0001', hint = 'media_location_scene_scene';
    end if;
    if not exists (
         select 1 from jsonb_array_elements(ver.content -> 'scenes') s
          where jsonb_typeof(s) = 'object' and s ->> 'number' = new.scene_number::text
       ) then
      raise exception 'script version % has no scene %', new.episode_version_id, new.scene_number
        using errcode = 'P0001', hint = 'media_location_scene_scene';
    end if;
    if not exists (
         select 1 from jsonb_array_elements(ver.content -> 'scenes') s
          where jsonb_typeof(s) = 'object' and s ->> 'number' = new.scene_number::text
            and s ->> 'location' = new.source_location
            and s ->> 'timeOfDay' = new.source_time_of_day
       ) then
      raise exception 'the snapshot differs from scene % of script version %', new.scene_number, new.episode_version_id
        using errcode = 'P0001', hint = 'media_location_scene_snapshot';
    end if;
    if new.assigned_by = 'ai' and new.run_id is null then
      raise exception 'an extraction''s mapping names its run'
        using errcode = 'P0001', hint = 'media_location_run';
    end if;
    if new.run_id is not null and not exists (
         select 1 from public.visual_bible_runs r
          where r.id = new.run_id
            and r.user_id = new.user_id
            and r.story_id = new.story_id
            and r.kind = 'locations'
       ) then
      raise exception 'a mapping names a locations run of its own story'
        using errcode = 'P0001', hint = 'media_location_run';
    end if;
  else
    if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free)
       or (new.assigned_by is distinct from old.assigned_by and new.assigned_by is distinct from 'user')
       or (new.run_id is distinct from old.run_id and new.run_id is not null) then
      raise exception 'scene % of script version %: only its location changes (by the user)', old.scene_number,
        old.episode_version_id
        using errcode = 'P0001', hint = 'media_location_scene_immutable';
    end if;
  end if;

  if new.location_id is null and new.assigned_by is distinct from 'user' then
    raise exception 'only the user chooses "No location" for a scene'
      using errcode = 'P0001', hint = 'media_location_scene_no_location';
  end if;
  return new;
end;
$$;

create trigger media_location_scenes_guard
  before insert or update on public.media_location_scenes
  for each row execute function public.media_location_scenes_guard();

revoke all on function public.media_locations_guard() from public, anon, authenticated;
revoke all on function public.media_location_scenes_guard() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- media_apply_location_extraction — stores a locations run's validated answer
-- and completes the run, in one transaction (service-role only; the service
-- calls it after validating the model's answer with its Zod schema).
--
--   p_user_id          the session user (the run must be theirs)
--   p_run_id           the locations run (processing)
--   p_new_locations    jsonb array (≤ 20, VISUAL_BIBLE_LOCATION_LIMITS.newPerRun),
--                      in the answer's order:
--                      [{ "name": text, "description": text,
--                         "dayNotes": text, "nightNotes": text }]
--                      Each becomes a location (origin 'extracted', this run)
--                      — unless the story already has one with the same
--                      name key (made meanwhile, or an earlier entry of this
--                      call): then its scenes go to that one and its saved
--                      text is left as it is. A saved location's text is
--                      never changed.
--   p_scenes           jsonb array (≤ 240: every scene of an outline), one
--                      per scene to map:
--                      [{ "episodeVersionId": uuid, "sceneNumber": 1–12,
--                         "locationId": uuid }            -- a saved location
--                       | { "episodeVersionId": uuid, "sceneNumber": 1–12,
--                           "newLocationIndex": 0-based }  -- an entry of p_new_locations
--                      ] — exactly one of locationId / newLocationIndex; each
--                      (version, scene) at most once; every version one the
--                      run pinned (visual_bible_runs.episode_versions). The
--                      snapshot is copied here from the version's content.
--                      Inserted as assigned_by 'ai' with ON CONFLICT DO
--                      NOTHING: a row written meanwhile (by hand or by a
--                      carry-over) wins and is counted as kept. A scene
--                      whose saved location was removed meanwhile is left
--                      unmapped (counted as dropped, and as unplaced in the
--                      result).
--   p_unplaced_scenes  scenes the answer left without a location (stored;
--                      with p_scenes' entries at most 240 together)
--   p_model, p_input_tokens, p_output_tokens, p_latency_ms
--                      the run's telemetry (as markCompleted records it;
--                      a null model keeps the claimed one)
--
-- Returns jsonb:
--   { "replayed": false,
--     "result": { "newLocations": [{ "id": uuid, "name": text }],  -- created, in input order
--                 "mappedScenes": int,     -- rows inserted
--                 "unplacedScenes": int,   -- p_unplaced_scenes + rowsDropped
--                 "keptScenes": int },     -- rows kept (one existed)
--     "locationIds": [uuid],    -- per p_new_locations entry, in input order: the location its scenes went to
--     "createdLocations": int, "rowsInserted": int, "rowsKept": int, "rowsDropped": int }
--   and, when the run is already completed (a retried call whose first
--   response was lost), only { "replayed": true, "result": <stored result> }.
--
-- Refusals (P0001): media_location_apply_input (malformed input, a version
-- the run didn't pin, a location of another story), media_location_apply_run
-- (no such run of this user, or not a locations run), media_location_apply_settled
-- (the run failed — e.g. the sweep settled it meanwhile), and the tables'
-- guards (media_location_limit when the new locations don't fit the story's
-- 40; the scene guards). Content the tables refuse raises 23514 (a content
-- rejection). Any error rolls everything back: the run stays processing.
-- Lock order: the run row, then the story's location lock (the same advisory
-- lock every location insert and rename takes), then the locations it maps
-- to (FOR KEY SHARE), then the scene rows in (script version, scene) order.
-- -----------------------------------------------------------------------------

create or replace function public.media_apply_location_extraction(
  p_user_id          uuid,
  p_run_id           uuid,
  p_new_locations    jsonb,
  p_scenes           jsonb,
  p_unplaced_scenes  integer,
  p_model            text,
  p_input_tokens     integer,
  p_output_tokens    integer,
  p_latency_ms       integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- VISUAL_BIBLE_LOCATION_LIMITS.newPerRun (lib/config/visual-bible.ts).
  v_new_max constant integer := 20;
  -- STORY_LIMITS.episodesMax × EPISODE_LIMITS.scenesMax (VISUAL_BIBLE_LOCATION_DIGEST.groupsMax).
  v_scenes_max constant integer := 240;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_run record;
  v_entry jsonb;
  v_scene jsonb;
  v_new_count integer;
  v_has_saved boolean;
  v_has_new boolean;
  v_seen text[] := array[]::text[];
  v_key text;
  v_saved uuid[] := array[]::uuid[];
  v_missing uuid[] := array[]::uuid[];
  v_ids uuid[] := array[]::uuid[];
  v_new jsonb := '[]'::jsonb;
  v_id uuid;
  v_name text;
  v_created integer := 0;
  v_version uuid;
  v_episode uuid;
  v_number integer;
  v_target uuid;
  v_location text;
  v_time text;
  v_n integer;
  v_inserted integer := 0;
  v_kept integer := 0;
  v_dropped integer := 0;
  v_result jsonb;
begin
  if p_user_id is null or p_run_id is null
     or jsonb_typeof(p_new_locations) is distinct from 'array'
     or jsonb_typeof(p_scenes) is distinct from 'array' then
    raise exception 'media_apply_location_extraction: malformed input'
      using errcode = 'P0001', hint = 'media_location_apply_input';
  end if;
  -- Every scene the answer covers is either mapped (p_scenes) or unplaced:
  -- together at most a story's scenes, so the stored result's counts always
  -- fit the service's result schema (validated again on read).
  if jsonb_array_length(p_new_locations) > v_new_max
     or jsonb_array_length(p_scenes) > v_scenes_max
     or p_unplaced_scenes is null or p_unplaced_scenes < 0
     or p_unplaced_scenes > v_scenes_max - jsonb_array_length(p_scenes) then
    raise exception 'media_apply_location_extraction: malformed input'
      using errcode = 'P0001', hint = 'media_location_apply_input';
  end if;
  v_new_count := jsonb_array_length(p_new_locations);

  -- The run, locked: a concurrent apply of the same run waits and then replays.
  select r.id, r.user_id, r.story_id, r.kind, r.status, r.result, r.episode_versions
    into v_run
    from public.visual_bible_runs r
   where r.id = p_run_id
     for update;
  if not found or v_run.user_id <> p_user_id or v_run.kind <> 'locations' then
    raise exception 'run % is not a locations run of this user', p_run_id
      using errcode = 'P0001', hint = 'media_location_apply_run';
  end if;
  if v_run.status = 'completed' then
    return jsonb_build_object('replayed', true, 'result', v_run.result);
  end if;
  if v_run.status <> 'processing' then
    raise exception 'run % is settled', p_run_id
      using errcode = 'P0001', hint = 'media_location_apply_settled';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('public.media_locations:' || v_run.story_id::text, 0));

  -- The new locations' shape.
  for v_entry in select e from jsonb_array_elements(p_new_locations) e loop
    if jsonb_typeof(v_entry) is distinct from 'object'
       or jsonb_typeof(v_entry -> 'name') is distinct from 'string'
       or jsonb_typeof(v_entry -> 'description') is distinct from 'string'
       or jsonb_typeof(v_entry -> 'dayNotes') is distinct from 'string'
       or jsonb_typeof(v_entry -> 'nightNotes') is distinct from 'string' then
      raise exception 'media_apply_location_extraction: malformed new location'
        using errcode = 'P0001', hint = 'media_location_apply_input';
    end if;
  end loop;

  -- The scenes' shape, their versions (pinned by the run) and their targets.
  for v_scene in select s from jsonb_array_elements(p_scenes) s loop
    v_has_saved := coalesce(jsonb_typeof(v_scene -> 'locationId'), 'null') <> 'null';
    v_has_new := coalesce(jsonb_typeof(v_scene -> 'newLocationIndex'), 'null') <> 'null';
    -- Types first (the casts below rely on them).
    if jsonb_typeof(v_scene) is distinct from 'object'
       or jsonb_typeof(v_scene -> 'episodeVersionId') is distinct from 'string'
       or jsonb_typeof(v_scene -> 'sceneNumber') is distinct from 'number'
       or v_has_saved = v_has_new
       or (v_has_saved and jsonb_typeof(v_scene -> 'locationId') <> 'string')
       or (v_has_new and jsonb_typeof(v_scene -> 'newLocationIndex') <> 'number') then
      raise exception 'media_apply_location_extraction: malformed scene'
        using errcode = 'P0001', hint = 'media_location_apply_input';
    end if;
    if not ((v_scene ->> 'episodeVersionId') ~* v_uuid)
       or (v_scene ->> 'sceneNumber')::numeric not between 1 and 12
       or (v_scene ->> 'sceneNumber')::numeric <> floor((v_scene ->> 'sceneNumber')::numeric)
       or (v_has_saved and not coalesce((v_scene ->> 'locationId') ~* v_uuid, false))
       or (v_has_new and ((v_scene ->> 'newLocationIndex')::numeric <> floor((v_scene ->> 'newLocationIndex')::numeric)
                          or (v_scene ->> 'newLocationIndex')::numeric < 0
                          or (v_scene ->> 'newLocationIndex')::numeric >= v_new_count)) then
      raise exception 'media_apply_location_extraction: malformed scene'
        using errcode = 'P0001', hint = 'media_location_apply_input';
    end if;
    v_version := (v_scene ->> 'episodeVersionId')::uuid;
    if not exists (
         select 1 from jsonb_array_elements(v_run.episode_versions) p
          where (p ->> 'episodeVersionId')::uuid = v_version
       ) then
      raise exception 'media_apply_location_extraction: run % did not read script version %', p_run_id, v_version
        using errcode = 'P0001', hint = 'media_location_apply_input';
    end if;
    v_key := v_version::text || ':' || ((v_scene ->> 'sceneNumber')::integer)::text;
    if v_key = any (v_seen) then
      raise exception 'media_apply_location_extraction: scene % listed twice', v_key
        using errcode = 'P0001', hint = 'media_location_apply_input';
    end if;
    v_seen := v_seen || v_key;
    if v_has_saved and not ((v_scene ->> 'locationId')::uuid = any (v_saved)) then
      v_saved := v_saved || (v_scene ->> 'locationId')::uuid;
    end if;
  end loop;

  -- Saved locations: of this story and user (anything else is a caller's
  -- bug), locked against removal until this commits; one removed meanwhile
  -- is missing, and its scenes stay unmapped.
  if exists (
       select 1 from public.media_locations l
        where l.id = any (v_saved) and (l.story_id <> v_run.story_id or l.user_id <> p_user_id)
     ) then
    raise exception 'media_apply_location_extraction: a location of another story'
      using errcode = 'P0001', hint = 'media_location_apply_input';
  end if;
  perform 1 from public.media_locations l
   where l.id = any (v_saved) and l.story_id = v_run.story_id
     for key share of l;
  select coalesce(array_agg(x), array[]::uuid[]) into v_missing
    from unnest(v_saved) x
   where not exists (select 1 from public.media_locations l where l.id = x);

  -- New locations (a name the story already has: that location, unchanged).
  -- The one found is locked like the saved ones: one being removed meanwhile
  -- is waited for and then not found (a new one is made) instead of failing
  -- the scene rows' foreign key.
  for v_entry in select e from jsonb_array_elements(p_new_locations) e loop
    v_key := lower(btrim(v_entry ->> 'name'));
    select l.id into v_id
      from public.media_locations l
     where l.story_id = v_run.story_id and l.name_key = v_key
       for key share of l;
    if not found then
      insert into public.media_locations
        (user_id, story_id, name, description, day_notes, night_notes, origin, extracted_by_run_id)
      values (p_user_id, v_run.story_id, v_entry ->> 'name', v_entry ->> 'description', v_entry ->> 'dayNotes',
              v_entry ->> 'nightNotes', 'extracted', p_run_id)
      returning id, name into v_id, v_name;
      v_created := v_created + 1;
      v_new := v_new || jsonb_build_array(jsonb_build_object('id', v_id, 'name', v_name));
    end if;
    v_ids := v_ids || v_id;
  end loop;

  -- The mappings (the snapshot from the pinned version's content; the guard
  -- checks it all again), in (script version, scene) order — the order a
  -- carry-over inserts in, so two writers of the same scenes never wait for
  -- each other's rows in a cycle. (Every entry was validated above.)
  for v_scene in
    select s from jsonb_array_elements(p_scenes) s
     order by (s ->> 'episodeVersionId')::uuid, (s ->> 'sceneNumber')::integer
  loop
    v_version := (v_scene ->> 'episodeVersionId')::uuid;
    v_number := (v_scene ->> 'sceneNumber')::integer;
    if coalesce(jsonb_typeof(v_scene -> 'locationId'), 'null') <> 'null' then
      v_target := (v_scene ->> 'locationId')::uuid;
      if v_target = any (v_missing) then
        v_dropped := v_dropped + 1;
        continue;
      end if;
    else
      v_target := v_ids[(v_scene ->> 'newLocationIndex')::integer + 1];
    end if;

    select (p ->> 'episodeId')::uuid into v_episode
      from jsonb_array_elements(v_run.episode_versions) p
     where (p ->> 'episodeVersionId')::uuid = v_version
     limit 1;
    select s ->> 'location', s ->> 'timeOfDay' into v_location, v_time
      from public.episode_versions ev
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(ev.content -> 'scenes') = 'array' then ev.content -> 'scenes' else '[]'::jsonb end
           ) s
     where ev.id = v_version
       and jsonb_typeof(s) = 'object'
       and s ->> 'number' = v_number::text
     limit 1;

    insert into public.media_location_scenes
      (user_id, story_id, episode_id, episode_version_id, scene_number, source_location, source_time_of_day,
       location_id, assigned_by, run_id)
    values (p_user_id, v_run.story_id, v_episode, v_version, v_number, v_location, v_time, v_target, 'ai', p_run_id)
    on conflict (episode_version_id, scene_number) do nothing;
    get diagnostics v_n = row_count;
    v_inserted := v_inserted + v_n;
    v_kept := v_kept + 1 - v_n;
  end loop;

  v_result := jsonb_build_object(
    'newLocations', v_new,
    'mappedScenes', v_inserted,
    'unplacedScenes', p_unplaced_scenes + v_dropped,
    'keptScenes', v_kept
  );

  -- processing → completed through the run's guard.
  update public.visual_bible_runs r
     set status = 'completed',
         result = v_result,
         model = coalesce(p_model, r.model),
         input_tokens = p_input_tokens,
         output_tokens = p_output_tokens,
         latency_ms = p_latency_ms
   where r.id = p_run_id
     and r.status = 'processing';

  return jsonb_build_object(
    'replayed', false,
    'result', v_result,
    'locationIds', to_jsonb(v_ids),
    'createdLocations', v_created,
    'rowsInserted', v_inserted,
    'rowsKept', v_kept,
    'rowsDropped', v_dropped
  );
end;
$$;

comment on function public.media_apply_location_extraction(uuid, uuid, jsonb, jsonb, integer, text, integer, integer, integer) is
  'Service-only: stores a locations run''s validated answer (new locations, ai scene mappings, ON CONFLICT DO NOTHING) and completes the run, in one transaction; idempotent by run id; never changes a saved location''s text.';

revoke all on function public.media_apply_location_extraction(uuid, uuid, jsonb, jsonb, integer, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.media_apply_location_extraction(uuid, uuid, jsonb, jsonb, integer, text, integer, integer, integer)
  to service_role;


-- -----------------------------------------------------------------------------
-- media_merge_locations — merges location A (the source) into location B (the
-- target) in one transaction (service-role only): every scene row of A, in
-- every script version, points at B afterwards (who assigned it stays as it
-- was), then A is deleted. B's name, text and revision don't change.
--
--   p_user_id          the session user (both locations must be theirs)
--   p_source_id        A, removed
--   p_target_id        B, kept
--   p_source_revision  A's revision as the page showed it
--
-- Returns jsonb { "sourceId": uuid, "targetId": uuid, "movedScenes": int }.
-- Refusals (P0001): media_location_merge_input (a missing argument, or A = B),
-- media_location_not_found (A or B isn't a location of this user),
-- media_location_merge_story (A and B are in different stories),
-- media_location_changed (A's revision isn't the one shown: a stale page —
-- the service's LOCATION_CHANGED). Locks A (FOR UPDATE) and B (FOR KEY
-- SHARE) in id order and takes no advisory lock (see the body).
-- -----------------------------------------------------------------------------

create or replace function public.media_merge_locations(
  p_user_id          uuid,
  p_source_id        uuid,
  p_target_id        uuid,
  p_source_revision  integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source record;
  v_target record;
  v_moved integer;
begin
  if p_user_id is null or p_source_id is null or p_target_id is null or p_source_revision is null
     or p_source_id = p_target_id then
    raise exception 'media_merge_locations: two different locations are merged'
      using errcode = 'P0001', hint = 'media_location_merge_input';
  end if;

  -- The two rows, in id order (two merges of one pair in opposite directions
  -- wait for each other instead of deadlocking): the source FOR UPDATE (it
  -- is deleted), the target FOR KEY SHARE (rows move to it; an extraction
  -- holds the same lock on the locations it maps to). No advisory lock: a
  -- rename locks its row before it takes the story's location lock, so a
  -- merge waiting for that row while holding the lock would deadlock with it.
  if p_source_id < p_target_id then
    select l.id, l.story_id, l.revision into v_source
      from public.media_locations l
     where l.id = p_source_id and l.user_id = p_user_id
       for update;
    select l.id, l.story_id into v_target
      from public.media_locations l
     where l.id = p_target_id and l.user_id = p_user_id
       for key share;
  else
    select l.id, l.story_id into v_target
      from public.media_locations l
     where l.id = p_target_id and l.user_id = p_user_id
       for key share;
    select l.id, l.story_id, l.revision into v_source
      from public.media_locations l
     where l.id = p_source_id and l.user_id = p_user_id
       for update;
  end if;
  if v_source.id is null then
    raise exception 'location % not found', p_source_id
      using errcode = 'P0001', hint = 'media_location_not_found';
  end if;
  if v_target.id is null then
    raise exception 'location % not found', p_target_id
      using errcode = 'P0001', hint = 'media_location_not_found';
  end if;
  if v_target.story_id <> v_source.story_id then
    raise exception 'locations % and % belong to different stories', p_source_id, p_target_id
      using errcode = 'P0001', hint = 'media_location_merge_story';
  end if;
  if v_source.revision <> p_source_revision then
    raise exception 'location % changed (revision %, shown %)', p_source_id, v_source.revision, p_source_revision
      using errcode = 'P0001', hint = 'media_location_changed';
  end if;

  update public.media_location_scenes m
     set location_id = p_target_id
   where m.location_id = p_source_id
     and m.story_id = v_source.story_id;
  get diagnostics v_moved = row_count;

  delete from public.media_locations l where l.id = p_source_id;

  return jsonb_build_object('sourceId', p_source_id, 'targetId', p_target_id, 'movedScenes', v_moved);
end;
$$;

comment on function public.media_merge_locations(uuid, uuid, uuid, integer) is
  'Service-only: merges a location into another of the same story (repoints its scene rows in every version, keeping who assigned them, then deletes it); compare-and-swap on the source''s revision.';

revoke all on function public.media_merge_locations(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.media_merge_locations(uuid, uuid, uuid, integer) to service_role;


-- -----------------------------------------------------------------------------
-- Access: users read their own locations and mappings (every column); every
-- write is server-only.
-- -----------------------------------------------------------------------------

alter table public.media_locations enable row level security;
alter table public.media_location_scenes enable row level security;
revoke all on table public.media_locations from public, anon, authenticated;
revoke all on table public.media_location_scenes from public, anon, authenticated;

grant select, insert, update, delete on table public.media_locations to service_role;
grant select, insert, update, delete on table public.media_location_scenes to service_role;

-- user_id is the reader's own id: readable so reads can filter by the session
-- user as well as RLS.
grant select (
  id, user_id, story_id, name, name_key, description, day_notes, night_notes, origin, extracted_by_run_id, revision,
  created_at, updated_at
) on public.media_locations to authenticated;

grant select (
  user_id, story_id, episode_id, episode_version_id, scene_number, source_location, source_time_of_day, location_id,
  assigned_by, run_id, created_at, updated_at
) on public.media_location_scenes to authenticated;

create policy "Users can read their own locations"
  on public.media_locations for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own location scenes"
  on public.media_location_scenes for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- The anonymous-session guard (20261009150000_anonymous_guard.sql), the same
-- condition on every table authenticated can reach.
create policy "Anonymous sessions have no access"
  on public.media_locations
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

create policy "Anonymous sessions have no access"
  on public.media_location_scenes
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));
