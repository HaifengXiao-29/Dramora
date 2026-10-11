-- =============================================================================
-- Milestone 11, Phase 1.2 — invite-only media access
--
--   media_access   one row per user who may use media generation (character
--                  references now; keyframes and clips later). Server-only:
--                  the media service reads it with the service role
--                  (lib/media/repository.ts hasMediaAccess) and fails closed
--                  — no row, or a failed lookup, means no access. Operators
--                  grant and revoke access with SQL (or Studio); users can't
--                  read or write it, not even their own row.
--
-- Deleting the account removes its row. Additive: a new table, no existing
-- table, column, function or row changes.
-- =============================================================================

create table public.media_access (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  granted_at  timestamptz not null default now(),
  -- Who granted it (an operator's note, e.g. an initial or a ticket id; never an email).
  granted_by  text check (char_length(granted_by) <= 80)
);

comment on table public.media_access is
  'Server-only: users invited to media generation (no row = no access; the media service fails closed).';

-- Server-only: RLS on with no policies, nothing for the API roles, explicit
-- service_role grants.
alter table public.media_access enable row level security;

revoke all on table public.media_access from public, anon, authenticated;

grant select, insert, update, delete on table public.media_access to service_role;
