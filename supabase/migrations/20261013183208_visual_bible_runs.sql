-- =============================================================================
-- Review item R-15, Phase 1 — the visual bible's AI runs (character looks)
--
--   visual_bible_runs       one row per paid visual-bible request: a draft of
--                           the whole cast's looks (cast_looks) or a redraft
--                           of one character's look (character_look). It pins
--                           what the run read — the story version whose bible
--                           it used and the generated script versions its
--                           digest read — and keeps the validated drafts as
--                           its result. Drafts are suggestions: they reach a
--                           character's profile (media_characters) only when
--                           the user moves them into the profile form and
--                           saves (saveCharacterProfile's profile_revision
--                           compare-and-swap); no run ever writes a profile.
--                           Phase 2 adds the kind 'locations' in its own
--                           migration.
--   ops_unsettled_users()   gains a `visual_bible` count (interrupted and
--                           refund-pending runs) for the maintenance sweep
--                           (lib/ops/maintenance.ts → the visual-bible
--                           service's settleUnfinished(userId)).
--   ops_unsettled_runs,     gain the visual-bible runs (tool 'visual_bible'),
--   ops_ai_failures_daily   with the same columns as before.
--
-- Writes are server-only (service_role, lib/visual-bible/repository.ts): the
-- server decides the user, the story version, the cost and the model. Users
-- read their own runs (not the request id, inputs, provider, model, prompt or
-- schema versions, tokens or latency). Credits move only through the credit
-- service (reference "visual_bible:{run id}").
--
-- Additive (expand): a new table, its trigger functions, policies and grants;
-- ops_unsettled_users is dropped and created again with one more output
-- column (CREATE OR REPLACE can't change a return type) — same arguments,
-- defaults, SECURITY DEFINER, empty search_path, null guard and grants, and
-- every other tool's rows counted exactly as in 20261010134800_media_ops.sql
-- (the deployed code reads its columns by name). The two views are replaced
-- with the same columns. No existing table, column or row changes. While this
-- file runs (one transaction) a sweep would wait or fail its lookup once.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- visual_bible_runs
-- -----------------------------------------------------------------------------

create table public.visual_bible_runs (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users (id) on delete cascade,
  story_id          uuid not null,
  -- Client-generated per submission: a retried or double-submitted request
  -- finds the existing run instead of charging again.
  request_id        uuid not null,
  kind              text not null,
  -- character_look only: lower(trim()) of the bible name it redrafts (the key
  -- media_characters.name_key uses), computed by the server.
  target_name_key   text,
  -- The story version whose bible the run read (a completed version of this
  -- story, checked on insert).
  story_version_id  uuid not null,
  -- The generated script versions the run's digest read, frozen at the claim:
  -- [{ "episodeNumber": 1–20, "episodeId": uuid, "episodeVersionId": uuid }].
  episode_versions  jsonb not null default '[]',
  -- The user's optional direction (a redraft's).
  direction         text check (direction is null or char_length(direction) <= 500),
  status            text not null default 'processing'
                    check (status in ('processing', 'completed', 'failed')),
  -- The validated drafts (the service's stored result schema; validated
  -- again on read).
  result            jsonb,
  error_code        text check (error_code is null or char_length(error_code) <= 64),
  credits_charged   integer not null default 0 check (credits_charged >= 0),
  -- True once a failed run's charge has been refunded (or there was none).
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

  constraint visual_bible_runs_request_unique unique (user_id, request_id),
  constraint visual_bible_runs_story_owner_fk
    foreign key (story_id, user_id) references public.stories (id, user_id) on delete cascade,
  -- Cascade: a run is meaningless without the bible it read, and the version
  -- is a completed one (checked on insert), which is only ever deleted with
  -- its story or account — whose deletion removes the run anyway. (Set null
  -- would need a nullable pin.)
  constraint visual_bible_runs_story_version_fk
    foreign key (story_version_id, story_id) references public.story_versions (id, story_id) on delete cascade,
  constraint visual_bible_runs_kind_check
    check (kind in ('cast_looks', 'character_look')),
  constraint visual_bible_runs_target_matches_kind
    check ((kind = 'character_look') = (target_name_key is not null)),
  constraint visual_bible_runs_target_name_key_check
    -- A bible name is ≤ 80 characters; lower-casing can lengthen it (İ → i̇), so its key gets twice that.
    check (target_name_key is null or (char_length(target_name_key) between 1 and 160 and btrim(target_name_key) <> '')),
  constraint visual_bible_runs_episode_versions_shape
    check (
      case when jsonb_typeof(episode_versions) = 'array' then
        jsonb_array_length(episode_versions) <= 20
        and pg_column_size(episode_versions) <= 8192
        and not jsonb_path_exists(episode_versions, 'strict $[*] ? (@.type() != "object")')
        and not jsonb_path_exists(episode_versions,
          'lax $[*] ? (!exists(@.episodeNumber) || !exists(@.episodeId) || !exists(@.episodeVersionId)
                       || @.episodeNumber.type() != "number" || @.episodeId.type() != "string"
                       || @.episodeVersionId.type() != "string"
                       || @.episodeNumber < 1 || @.episodeNumber > 20 || @.episodeNumber.floor() != @.episodeNumber
                       || !(@.episodeId like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" flag "i")
                       || !(@.episodeVersionId like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" flag "i"))')
      else false end
    ),
  constraint visual_bible_runs_completed_has_result
    check (status <> 'completed' or (result is not null and jsonb_typeof(result) = 'object')),
  constraint visual_bible_runs_failed_has_error
    check (status <> 'failed' or (error_code is not null and result is null)),
  constraint visual_bible_runs_result_size
    check (result is null or pg_column_size(result) <= 65536)
);

comment on table public.visual_bible_runs is
  'Visual bible AI runs (character looks): one row per paid request; drafts are suggestions in the result; server-only writes; credits via the credit service.';

-- One visual-bible run at a time per story (all kinds): a second concurrent
-- request is refused (unique violation) instead of racing on the same story.
create unique index visual_bible_runs_one_processing_idx
  on public.visual_bible_runs (story_id)
  where status = 'processing';

-- The story page's latest runs (and the story's foreign-key lookups).
create index visual_bible_runs_story_created_idx
  on public.visual_bible_runs (story_id, created_at desc);

-- The latest completed drafts of a story.
create index visual_bible_runs_story_completed_idx
  on public.visual_bible_runs (story_id, completed_at desc)
  where status = 'completed';

-- Recovery scans for interrupted runs and unrefunded failures (and the quota's
-- count of runs in progress).
create index visual_bible_runs_unsettled_idx
  on public.visual_bible_runs (user_id, updated_at)
  where status = 'processing' or (status = 'failed' and not credits_refunded);

-- The lookup the story version's foreign key runs when a version is deleted.
create index visual_bible_runs_story_version_idx
  on public.visual_bible_runs (story_version_id);

create trigger visual_bible_runs_set_updated_at
  before update on public.visual_bible_runs
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- Run lifecycle (enforced for every writer, including the service role).
-- Rule violations raise P0001 with a hint naming the rule — not
-- check_violation, which the repositories treat as a content rejection.
--
--   insert   a run starts processing: no result, no error, not refunded, not
--            completed; the story version it pins is a completed version of
--            its story (hint visual_bible_run_story_version)
--   always   owner, story, request id, kind, target, the pinned story version
--            and script versions, the direction and created_at never change
--            (hint visual_bible_run_immutable)
--   update   processing → processing | completed | failed only; completing
--            needs an unrefunded run (never refund a run that completed:
--            hint visual_bible_run_transition), clears the error and stamps
--            completed_at; failing clears the result and stamps completed_at
--   settled  a completed run never changes again; a failed run changes only
--            its refund flag, false → true (hint visual_bible_run_settled)
-- -----------------------------------------------------------------------------

create or replace function public.visual_bible_runs_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_free constant text[] := array['credits_refunded', 'updated_at'];
begin
  if tg_op = 'INSERT' then
    if not exists (
         select 1 from public.story_versions v
          where v.id = new.story_version_id
            and v.story_id = new.story_id
            and v.status = 'completed'
       ) then
      raise exception 'a visual bible run reads a completed version of its own story'
        using errcode = 'P0001', hint = 'visual_bible_run_story_version';
    end if;
    new.status := 'processing';
    new.result := null;
    new.error_code := null;
    new.credits_refunded := false;
    new.completed_at := null;
    return new;
  end if;

  if new.user_id is distinct from old.user_id
     or new.story_id is distinct from old.story_id
     or new.request_id is distinct from old.request_id
     or new.kind is distinct from old.kind
     or new.target_name_key is distinct from old.target_name_key
     or new.story_version_id is distinct from old.story_version_id
     or new.episode_versions is distinct from old.episode_versions
     or new.direction is distinct from old.direction
     or new.created_at is distinct from old.created_at then
    raise exception 'visual bible run %: owner, story, request, kind, target and inputs never change', old.id
      using errcode = 'P0001', hint = 'visual_bible_run_immutable';
  end if;

  if old.status <> 'processing' then
    if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free)
       or (old.status = 'completed' and new.credits_refunded is distinct from old.credits_refunded)
       or (old.credits_refunded and not new.credits_refunded) then
      raise exception 'visual bible run % is settled and cannot change', old.id
        using errcode = 'P0001', hint = 'visual_bible_run_settled';
    end if;
    return new;
  end if;

  if new.status = 'completed' then
    if new.credits_refunded then
      raise exception 'visual bible run % completes only unrefunded', old.id
        using errcode = 'P0001', hint = 'visual_bible_run_transition';
    end if;
    new.error_code := null;
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status = 'failed' then
    new.result := null;
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  return new;
end;
$$;

create trigger visual_bible_runs_guard
  before insert or update on public.visual_bible_runs
  for each row execute function public.visual_bible_runs_guard();

revoke all on function public.visual_bible_runs_guard() from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- Access: users read their own runs (only the columns the story page needs);
-- every write is server-only.
-- -----------------------------------------------------------------------------

alter table public.visual_bible_runs enable row level security;
revoke all on table public.visual_bible_runs from public, anon, authenticated;

grant select, insert, update, delete on table public.visual_bible_runs to service_role;

-- Not the request id, the inputs (episode versions, direction), provider,
-- model, prompt or schema versions, tokens or latency. user_id is the reader's
-- own id: readable so reads can filter by the session user as well as RLS.
grant select (
  id, user_id, story_id, kind, target_name_key, story_version_id, status, result, error_code, credits_charged,
  credits_refunded, created_at, updated_at, completed_at
) on public.visual_bible_runs to authenticated;

create policy "Users can read their own visual bible runs"
  on public.visual_bible_runs for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- The anonymous-session guard (20261009150000_anonymous_guard.sql), the same
-- condition on every table authenticated can reach.
create policy "Anonymous sessions have no access"
  on public.visual_bible_runs
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));


-- -----------------------------------------------------------------------------
-- ops_unsettled_users — gains `visual_bible`: runs processing since before the
-- sweep's cutoff, or failed with the refund pending (the text tools' rule).
-- -----------------------------------------------------------------------------

drop function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid);

create function public.ops_unsettled_users(
  p_stale_before timestamptz,
  p_limit        integer     default 50,
  p_after_oldest timestamptz default null,
  p_after_user   uuid        default null
)
returns table (
  user_id       uuid,
  analyses      integer,
  stories       integer,
  episodes      integer,
  visual_bible  integer,
  media         integer,
  oldest_at     timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with runs as (
    select 'analyzer'::text as tool, a.user_id, a.updated_at
      from public.drama_analyses a
     where (a.status = 'processing' and a.updated_at < p_stale_before)
        or (a.status = 'failed' and not a.credits_refunded)
    union all
    select 'stories', v.user_id, v.updated_at
      from public.story_versions v
     where (v.status = 'processing' and v.updated_at < p_stale_before)
        or (v.status = 'failed' and not v.credits_refunded)
    union all
    select 'episodes', v.user_id, v.updated_at
      from public.episode_versions v
     where (v.status = 'processing' and v.updated_at < p_stale_before)
        or (v.status = 'failed' and not v.credits_refunded)
    union all
    select 'visual_bible', b.user_id, b.updated_at
      from public.visual_bible_runs b
     where (b.status = 'processing' and b.updated_at < p_stale_before)
        or (b.status = 'failed' and not b.credits_refunded)
    union all
    select 'media', j.user_id, j.updated_at
      from public.media_jobs j
     where (j.status = 'claimed' and j.created_at < now() - interval '10 minutes')
        or (j.status in ('failed', 'cancelled') and not j.credits_refunded
            and (j.created_at < now() - interval '10 minutes'
                 or exists (
                   select 1 from public.credit_transactions t
                    where t.type = 'generation' and t.reference_id = 'media_job:' || j.id::text
                 )))
  ),
  users as (
    select
      r.user_id,
      (count(*) filter (where r.tool = 'analyzer'))::integer     as analyses,
      (count(*) filter (where r.tool = 'stories'))::integer      as stories,
      (count(*) filter (where r.tool = 'episodes'))::integer     as episodes,
      (count(*) filter (where r.tool = 'visual_bible'))::integer as visual_bible,
      (count(*) filter (where r.tool = 'media'))::integer        as media,
      min(r.updated_at)                                          as oldest_at
    from runs r
    where p_stale_before is not null
    group by r.user_id
  )
  select u.user_id, u.analyses, u.stories, u.episodes, u.visual_bible, u.media, u.oldest_at
  from users u
  where p_after_oldest is null
     or (u.oldest_at, u.user_id)
        > (p_after_oldest, coalesce(p_after_user, '00000000-0000-0000-0000-000000000000'::uuid))
  order by u.oldest_at, u.user_id
  limit least(greatest(coalesce(p_limit, 50), 1), 500);
$$;

comment on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) is
  'Service-only: users with interrupted or refund-pending AI runs (and media jobs to settle), oldest first (keyset paging), for the maintenance sweep.';

revoke all on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.ops_unsettled_users(timestamptz, integer, timestamptz, uuid) to service_role;


-- -----------------------------------------------------------------------------
-- ops_unsettled_runs and ops_ai_failures_daily: the visual-bible runs too
-- (tool 'visual_bible', kind = the run kind, reference "visual_bible:{id}").
-- Same columns, options and grants (CREATE OR REPLACE keeps the grants); the
-- other tools' rows are unchanged (20261009140000_ops.sql).
-- -----------------------------------------------------------------------------

create or replace view public.ops_unsettled_runs
with (security_invoker = true)
as
with runs as (
  select 'analyzer'::text as tool, 'analysis'::text as kind, a.id, a.user_id, a.status, a.error_code,
         a.credits_charged, a.created_at, a.updated_at, 'analysis:' || a.id::text as credit_reference
    from public.drama_analyses a
   where a.status = 'processing' or (a.status = 'failed' and not a.credits_refunded)
  union all
  select 'stories', v.kind, v.id, v.user_id, v.status, v.error_code,
         v.credits_charged, v.created_at, v.updated_at, 'story:' || v.id::text
    from public.story_versions v
   where v.status = 'processing' or (v.status = 'failed' and not v.credits_refunded)
  union all
  select 'episodes', v.kind, v.id, v.user_id, v.status, v.error_code,
         v.credits_charged, v.created_at, v.updated_at, 'episode:' || v.id::text
    from public.episode_versions v
   where v.status = 'processing' or (v.status = 'failed' and not v.credits_refunded)
  union all
  select 'visual_bible', b.kind, b.id, b.user_id, b.status, b.error_code,
         b.credits_charged, b.created_at, b.updated_at, 'visual_bible:' || b.id::text
    from public.visual_bible_runs b
   where b.status = 'processing' or (b.status = 'failed' and not b.credits_refunded)
)
select
  r.tool,
  r.kind,
  r.id as run_id,
  r.user_id,
  r.status,
  case when r.status = 'processing' then 'interrupted' else 'refund_pending' end as problem,
  r.error_code,
  r.credits_charged,
  r.credit_reference,
  exists (
    select 1 from public.credit_transactions t
     where t.type = 'generation' and t.reference_id = r.credit_reference
  ) as charged_in_ledger,
  exists (
    select 1 from public.credit_transactions t
     where t.type = 'refund' and t.reference_id = r.credit_reference
  ) as refunded_in_ledger,
  r.created_at,
  r.updated_at,
  now() - r.updated_at as age
from runs r
where r.status = 'failed'
   or r.updated_at < now() - interval '6 minutes';

comment on view public.ops_unsettled_runs is
  'Service-only: AI runs still to settle (interrupted past 6 min, or failed with refund pending), with ledger state. Settled by the maintenance cron or the user''s next visit; never refund by hand.';

create or replace view public.ops_ai_failures_daily
with (security_invoker = true)
as
with failures as (
  select 'analyzer'::text as tool, a.error_code, a.credits_charged, a.credits_refunded,
         coalesce(a.completed_at, a.updated_at) as failed_at
    from public.drama_analyses a
   where a.status = 'failed'
  union all
  select 'stories', v.error_code, v.credits_charged, v.credits_refunded, coalesce(v.completed_at, v.updated_at)
    from public.story_versions v
   where v.status = 'failed'
  union all
  select 'episodes', v.error_code, v.credits_charged, v.credits_refunded, coalesce(v.completed_at, v.updated_at)
    from public.episode_versions v
   where v.status = 'failed' and v.kind <> 'edit'
  union all
  select 'visual_bible', b.error_code, b.credits_charged, b.credits_refunded, coalesce(b.completed_at, b.updated_at)
    from public.visual_bible_runs b
   where b.status = 'failed'
)
select
  (f.failed_at at time zone 'utc')::date              as day,
  f.tool,
  coalesce(f.error_code, 'unknown')                    as error_code,
  count(*)::bigint                                     as failures,
  count(*) filter (where f.credits_refunded)::bigint   as refunded,
  coalesce(sum(f.credits_charged), 0)::bigint          as credits_charged
from failures f
group by 1, 2, 3;

comment on view public.ops_ai_failures_daily is
  'Service-only: failed AI runs per UTC day, tool and error code (free episode edits excluded).';
