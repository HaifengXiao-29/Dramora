-- =============================================================================
-- Milestone 9 — Rate limits
--
--   rate_limit_counters   fixed-window counters per (bucket, subject, window).
--                         A subject is a user id or an app-side salted hash of
--                         an IP address or email — never the raw value.
--   consume_rate_limit()  atomically counts one use (or `p_cost`) if the
--                         window's limit allows it; returns whether it did.
--   rate_limit_used()     how much of the current window is used (no count).
--   prune_rate_limits()   deletes windows older than two days.
--
-- Server-only (service_role): limits are decided and enforced by the server
-- (lib/rate-limit, limits in lib/config/rate-limits.ts).
-- =============================================================================

create table public.rate_limit_counters (
  bucket       text not null check (bucket ~ '^[a-z][a-z0-9_]{0,63}$'),
  subject      text not null check (char_length(subject) between 1 and 128),
  window_start timestamptz not null,
  count        integer not null check (count >= 0),
  primary key (bucket, subject, window_start)
);

comment on table public.rate_limit_counters is
  'Fixed-window rate limit counters (server-only). Subjects are user ids or salted hashes, never raw IPs or emails.';

create index rate_limit_counters_window_idx on public.rate_limit_counters (window_start);

alter table public.rate_limit_counters enable row level security;
revoke all on table public.rate_limit_counters from public, anon, authenticated;
grant select, insert, update, delete on table public.rate_limit_counters to service_role;

-- The start of the current window of `p_window_seconds` (aligned to the epoch).
create or replace function public.rate_limit_window(p_window_seconds integer)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select to_timestamp(floor(extract(epoch from now()) / greatest(p_window_seconds, 1)) * greatest(p_window_seconds, 1));
$$;

-- Counts `p_cost` uses for the subject in the current window if that keeps it
-- within `p_limit`; returns true when counted, false when the limit is reached
-- (nothing counted). Concurrent calls serialize on the counter row.
create or replace function public.consume_rate_limit(
  p_bucket         text,
  p_subject        text,
  p_limit          integer,
  p_window_seconds integer,
  p_cost           integer default 1
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_cost < 1 or p_limit < 1 or p_cost > p_limit or p_window_seconds < 1 then
    return false;
  end if;

  insert into public.rate_limit_counters as c (bucket, subject, window_start, count)
  values (p_bucket, p_subject, public.rate_limit_window(p_window_seconds), p_cost)
  on conflict (bucket, subject, window_start) do update
    set count = c.count + p_cost
    where c.count + p_cost <= p_limit
  returning c.count into v_count;

  return v_count is not null;
end;
$$;

-- How many uses the subject has in the current window (0 when none).
create or replace function public.rate_limit_used(
  p_bucket         text,
  p_subject        text,
  p_window_seconds integer
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select c.count from public.rate_limit_counters c
     where c.bucket = p_bucket
       and c.subject = p_subject
       and c.window_start = public.rate_limit_window(p_window_seconds)
  ), 0);
$$;

-- Deletes windows that ended long ago (call from the maintenance sweep).
create or replace function public.prune_rate_limits()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.rate_limit_counters where window_start < now() - interval '2 days';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.rate_limit_window(integer) from public, anon, authenticated;
revoke all on function public.consume_rate_limit(text, text, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.rate_limit_used(text, text, integer) from public, anon, authenticated;
revoke all on function public.prune_rate_limits() from public, anon, authenticated;

grant execute on function public.rate_limit_window(integer) to service_role;
grant execute on function public.consume_rate_limit(text, text, integer, integer, integer) to service_role;
grant execute on function public.rate_limit_used(text, text, integer) to service_role;
grant execute on function public.prune_rate_limits() to service_role;
