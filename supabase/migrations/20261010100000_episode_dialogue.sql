-- =============================================================================
-- Milestone 7 — Episode Generator: dialogue regeneration
--
-- A script change can now rewrite only the dialogue of one scene (what the
-- characters say and how they say it; action, speakers, staging and the
-- scene's directions stay as they are). It is stored like a regenerated
-- scene: a new version holding the whole script, with the scene number as
-- its target.
--
--   episode_versions.kind      also accepts 'dialogue'
--   episode_versions.target    required for 'scene' and 'dialogue' (the scene
--                              number), still null for 'episode' and 'edit'
--
-- Additive: both CHECK constraints are dropped and re-added with the new
-- kind; every existing row ('episode', 'scene', 'edit') satisfies them
-- unchanged, and no data is touched. Nothing else enumerates the kinds: the
-- lifecycle triggers, the ops views (20261009140000_ops.sql, which only set
-- 'edit' apart) and the column grants work for any kind.
-- =============================================================================

alter table public.episode_versions
  drop constraint if exists episode_versions_kind_check;
alter table public.episode_versions
  add constraint episode_versions_kind_check
  check (kind in ('episode', 'scene', 'dialogue', 'edit'));

alter table public.episode_versions
  drop constraint if exists episode_versions_target_matches_kind;
alter table public.episode_versions
  add constraint episode_versions_target_matches_kind
  check ((kind in ('scene', 'dialogue')) = (target is not null));

comment on column public.episode_versions.kind is
  'What changed: a generated episode, one regenerated scene, the dialogue of one scene, or a user edit.';
comment on column public.episode_versions.target is
  'The scene number a scene or dialogue regeneration rewrote (null otherwise).';
