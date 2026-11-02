-- =============================================================================
-- Review item R-15, Phase 4 — a shot's location
--
-- A shot (media_shots, P1.3) gets the location it takes place in (the visual
-- bible's media_locations, Phase 2): the page preselects it from the scene's
-- mapping and the user may change it or leave it empty. A keyframe then
-- includes the location's description (and the notes for the scene's time
-- of day) and, when the location has an approved reference image (Phase 3),
-- that image as one more reference (lib/media/service.ts planKeyframe).
--
--   media_shots.location_id  null (no location) or a location of the shot's
--                            story (a composite key); deferred and refusing
--                            the delete, like the jobs' keys: a location a
--                            shot uses can't be merged away or removed (the
--                            service refuses first, LOCATION_IN_USE)
--   media_shots_guard()      the revision also moves when the location
--                            changes — a keyframe start's compare-and-swap on
--                            the revision the page showed then covers the
--                            location too (SHOT_CHANGED). Its latest body
--                            (20261011120806_media_video.sql) with only that
--                            added; CREATE OR REPLACE keeps the trigger.
--
-- Additive (expand): one nullable column (no rewrite), one key, one index,
-- one column grant. The deployed code never writes the column and reads only
-- the columns it names.
-- =============================================================================

alter table public.media_shots
  add column location_id uuid;

comment on column public.media_shots.location_id is
  'The location the shot takes place in (a media_locations row of its story), or null; changing it moves the revision (media_shots_guard).';

-- Deferred (checked at commit), like media_jobs' subject keys: a location a
-- shot uses can't be deleted on its own, while deleting the story or the
-- account removes both whatever the cascade order.
alter table public.media_shots
  add constraint media_shots_location_fk
  foreign key (location_id, story_id) references public.media_locations (id, story_id)
  deferrable initially deferred;

create index media_shots_location_idx
  on public.media_shots (location_id)
  where location_id is not null;

grant select (location_id) on public.media_shots to authenticated;


-- -----------------------------------------------------------------------------
-- media_shots_guard() — see 20261011120806_media_video.sql. Changed: the
-- revision moves when the location changes too.
-- -----------------------------------------------------------------------------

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

    new.revision := 1;
  else
    if new.user_id is distinct from old.user_id
       or new.story_id is distinct from old.story_id
       or new.episode_id is distinct from old.episode_id
       or new.episode_version_id is distinct from old.episode_version_id
       or new.scene_number is distinct from old.scene_number then
      raise exception 'media shot %: its script version, scene, episode, story and owner never change', old.id
        using errcode = 'P0001', hint = 'media_shot_immutable';
    end if;

    if new.prompt is distinct from old.prompt
       or new.duration_seconds is distinct from old.duration_seconds
       or new.audio_mode is distinct from old.audio_mode
       or new.location_id is distinct from old.location_id then
      new.revision := old.revision + 1;
    else
      new.revision := old.revision;
    end if;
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
