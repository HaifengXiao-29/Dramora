-- =============================================================================
-- Milestone 11, Phase 1.3 — video testers and versioned shots
--
--   media_access.video_tester   whether an invited user may make video clips
--                               with a provider whose commercial-use terms
--                               aren't confirmed in writing yet (Kling, until
--                               KLING_COMMERCIAL_TERMS_CONFIRMED is "true";
--                               decision record D-1). Server-only like the
--                               rest of media_access: operators set it with
--                               SQL, users can't read or write it. The media
--                               service reads it (lib/media/repository.ts
--                               getMediaAccess) and fails closed.
--   media_shots.revision        counts the edits of a shot's direction: the
--                               shots guard bumps it whenever the prompt, the
--                               duration or the audio mode changes (and owns
--                               it — a writer can't set or rewind it). A
--                               keyframe or clip start takes the revision the
--                               page showed and is refused when it moved on
--                               (SHOT_CHANGED): a clip is never priced or
--                               generated from a direction the user didn't
--                               see. Readable by the owner (like every other
--                               shot column).
--
-- Additive: two columns with defaults (existing users are not video testers,
-- existing shots are at revision 1), one column grant, and the shots guard
-- re-created with the revision rule (create or replace: the trigger keeps
-- pointing at it). Nothing is deleted or rewritten.
-- =============================================================================

alter table public.media_access
  add column video_tester boolean not null default false;

comment on column public.media_access.video_tester is
  'Server-only: may make video clips with a provider whose commercial-use terms are not confirmed yet (Kling). Default false.';

alter table public.media_shots
  add column revision integer not null default 1 check (revision >= 1);

comment on column public.media_shots.revision is
  'Bumped by media_shots_guard whenever prompt, duration_seconds or audio_mode changes; starts compare it with the revision the page showed.';

-- The owner reads every shot column (RLS: own rows; the anonymous guard
-- applies), the revision included: the page sends it back with a start.
grant select (revision) on public.media_shots to authenticated;

-- Shots: pinned to a completed, generated (not edited) script version of the
-- user's own episode of this story, for a scene that version has; at most 60
-- per version (inserts for one version serialize on an advisory lock). The
-- pin, owner, story, episode and scene never change. The first frame and the
-- selected take are ready assets of this shot of the right kind. The
-- revision starts at 1 and goes up by one with every update that changes the
-- prompt, the duration or the audio mode; whatever a writer puts in it is
-- ignored (a stale page's compare-and-swap can't be made to match again).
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
       or new.audio_mode is distinct from old.audio_mode then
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
