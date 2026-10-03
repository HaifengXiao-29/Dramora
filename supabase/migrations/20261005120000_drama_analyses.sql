-- =============================================================================
-- Milestone 5 — AI Drama Analyzer
--
--   drama_analyses   one row per analysis request: the pasted source, the
--                    validated structured analysis (JSONB), status, the
--                    credits charged and the model/prompt/schema versions.
--
-- Writes are server-only (service_role, lib/analyzer/*): the server decides
-- the user, the cost and the model. Users can read their own analyses.
-- Credits move only through the credit service (reference "analysis:{id}").
-- =============================================================================


-- An analysis may belong to one of the user's projects. The composite key
-- below lets the database itself guarantee the project has the same owner.
alter table public.projects
  add constraint projects_id_user_id_key unique (id, user_id);


create table public.drama_analyses (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  project_id       uuid,
  -- Client-generated per submission: a retried or double-submitted request
  -- finds the existing analysis instead of charging again.
  request_id       uuid not null,
  title            text not null check (char_length(btrim(title)) between 1 and 120),
  source_kind      text not null default 'other'
                   check (source_kind in ('script', 'transcript', 'synopsis', 'other')),
  genre            text check (genre is null or char_length(genre) <= 50),
  source_text      text not null check (char_length(source_text) between 1 and 30000),
  -- For history lists, so they never load the full source.
  source_preview   text generated always as (left(regexp_replace(source_text, '\s+', ' ', 'g'), 160)) stored,
  source_chars     integer generated always as (char_length(source_text)) stored,
  status           text not null default 'processing'
                   check (status in ('processing', 'completed', 'failed')),
  analysis         jsonb,
  error_code       text check (error_code is null or char_length(error_code) <= 64),
  credits_charged  integer not null default 0 check (credits_charged >= 0),
  -- True once a failed analysis' charge has been refunded (or there was none).
  credits_refunded boolean not null default false,
  provider         text check (provider is null or char_length(provider) <= 40),
  model            text check (model is null or char_length(model) <= 100),
  prompt_version   text not null check (char_length(prompt_version) between 1 and 40),
  schema_version   text not null check (char_length(schema_version) between 1 and 40),
  input_tokens     integer check (input_tokens is null or input_tokens >= 0),
  output_tokens    integer check (output_tokens is null or output_tokens >= 0),
  latency_ms       integer check (latency_ms is null or latency_ms >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  completed_at     timestamptz,

  constraint drama_analyses_request_unique unique (user_id, request_id),
  constraint drama_analyses_project_owner_fk
    foreign key (project_id, user_id) references public.projects (id, user_id)
    on delete set null (project_id),
  constraint drama_analyses_completed_has_analysis
    check (status <> 'completed' or (analysis is not null and jsonb_typeof(analysis) = 'object')),
  constraint drama_analyses_failed_has_error
    check (status <> 'failed' or error_code is not null),
  constraint drama_analyses_analysis_size
    check (analysis is null or pg_column_size(analysis) <= 200000)
);

comment on table public.drama_analyses is
  'AI Drama Analyzer results. One row per request; server-only writes; credits via the credit service.';

create index drama_analyses_user_created_idx
  on public.drama_analyses (user_id, created_at desc, id desc);

create index drama_analyses_project_created_idx
  on public.drama_analyses (project_id, created_at desc)
  where project_id is not null;

-- Recovery scans for interrupted requests and unrefunded failures.
create index drama_analyses_unsettled_idx
  on public.drama_analyses (user_id, updated_at)
  where status = 'processing' or (status = 'failed' and not credits_refunded);

create trigger drama_analyses_set_updated_at
  before update on public.drama_analyses
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- Access: users read their own analyses (not the request id, provider, model
-- or token usage); every write is server-only.
-- -----------------------------------------------------------------------------

alter table public.drama_analyses enable row level security;
revoke all on table public.drama_analyses from anon, authenticated;

grant select (
  id, user_id, project_id, title, source_kind, genre, source_text, source_preview, source_chars, status,
  analysis, error_code, credits_charged, credits_refunded, created_at,
  updated_at, completed_at
) on public.drama_analyses to authenticated;

create policy "Users can read their own analyses"
  on public.drama_analyses for select
  to authenticated
  using ((select auth.uid()) = user_id);
