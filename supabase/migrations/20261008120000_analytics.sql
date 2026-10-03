-- =============================================================================
-- Milestone 8 — Product analytics (first-party, provider-neutral)
--
--   analytics_events        one row per product event of a signed-in user
--                           (signup, project_created, analyzer_completed, …).
--                           Carries only the internal user id and small, typed,
--                           non-content properties validated by the server
--                           catalog (lib/analytics/events.ts). Never emails,
--                           names, titles, premises, scripts, IPs, user agents
--                           or cookies.
--   analytics_daily_counts  anonymous visitor traffic as aggregate daily counts
--                           per allow-listed public path. No identifiers at all.
--   analytics_funnel        service-only view: Visitor → Signup → Project →
--                           Analyzer → Story → Episode → Paid, by signup day.
--
-- Everything here is server-only (service_role, lib/analytics/*): users can't
-- read or write any of it. Events are deleted with the user (on delete cascade).
-- =============================================================================


create table public.analytics_events (
  id           uuid primary key default gen_random_uuid(),
  event        text not null check (event ~ '^[a-z][a-z0-9_]{1,63}$'),
  user_id      uuid references auth.users (id) on delete cascade,
  properties   jsonb not null default '{}'::jsonb,
  occurred_at  timestamptz not null default now(),

  constraint analytics_events_properties_object check (jsonb_typeof(properties) = 'object'),
  constraint analytics_events_properties_size check (octet_length(properties::text) <= 2048)
);

comment on table public.analytics_events is
  'First-party product events (server-only). No personal data or user content: user id + typed, bounded properties.';

create index analytics_events_event_occurred_at_idx on public.analytics_events (event, occurred_at);
create index analytics_events_user_id_occurred_at_idx on public.analytics_events (user_id, occurred_at);


create table public.analytics_daily_counts (
  day    date not null,
  event  text not null check (event ~ '^[a-z][a-z0-9_]{1,63}$'),
  path   text not null check (path ~ '^/[a-z0-9/-]{0,199}$'),
  count  bigint not null default 0 check (count >= 0),

  primary key (day, event, path)
);

comment on table public.analytics_daily_counts is
  'Anonymous visitor traffic: aggregate daily counts per allow-listed public path (UTC days). No identifiers.';


-- -----------------------------------------------------------------------------
-- increment_analytics_count: counts one anonymous event for today (UTC).
-- The exact list of countable pages lives in the application
-- (lib/analytics/pages.ts; lib/analytics/paths.ts is the browser's pre-filter);
-- this function re-checks the shape and caps the number of distinct paths per day
-- and event, so a flood of made-up paths can't grow the table without bound.
-- Returns whether the event was counted.
-- -----------------------------------------------------------------------------

create function public.increment_analytics_count(p_event text, p_path text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
begin
  if p_event is null or p_event !~ '^[a-z][a-z0-9_]{1,63}$' then
    raise exception 'invalid analytics event' using errcode = '22023';
  end if;
  if p_path is null or p_path !~ '^/[a-z0-9/-]{0,199}$' then
    raise exception 'invalid analytics path' using errcode = '22023';
  end if;

  update public.analytics_daily_counts
  set count = count + 1
  where day = v_day and event = p_event and path = p_path;
  if found then
    return true;
  end if;

  if (select count(*) from public.analytics_daily_counts where day = v_day and event = p_event) >= 500 then
    return false;
  end if;

  insert into public.analytics_daily_counts (day, event, path, count)
  values (v_day, p_event, p_path, 1)
  on conflict (day, event, path) do update set count = public.analytics_daily_counts.count + 1;
  return true;
end;
$$;


-- -----------------------------------------------------------------------------
-- analytics_funnel: per signup day (UTC), how far that day's new users got.
--   visits     anonymous public page views that day (not unique visitors)
--   signups    users whose first signup event was that day
--   with_*     of those users, how many have ever reached each step
-- -----------------------------------------------------------------------------

create view public.analytics_funnel
with (security_invoker = true)
as
with cohort as (
  select user_id, min((occurred_at at time zone 'utc')::date) as day
  from public.analytics_events
  where event = 'signup' and user_id is not null
  group by user_id
),
reached as (
  select
    e.user_id,
    bool_or(e.event = 'project_created')    as project,
    bool_or(e.event = 'analyzer_completed') as analysis,
    bool_or(e.event = 'story_generated')    as story,
    bool_or(e.event = 'episode_generated')  as episode,
    bool_or(e.event = 'checkout_started')   as checkout_started,
    bool_or(e.event = 'checkout_completed') as checkout_completed,
    -- "Paid": a subscription's first invoice was paid (subscription_paid,
    -- recorded when its credits are first granted — this also catches
    -- delayed payment methods, which complete checkout before paying), or the
    -- completed checkout's subscription was already active or trialing.
    bool_or(
      e.event = 'subscription_paid'
      or (e.event = 'checkout_completed' and e.properties ->> 'status' in ('active', 'trialing'))
    ) as paid
  from public.analytics_events e
  join cohort c on c.user_id = e.user_id
  group by e.user_id
),
visits as (
  select day, sum(count)::bigint as visits
  from public.analytics_daily_counts
  where event = 'page_viewed'
  group by day
),
days as (
  select day from visits
  union
  select day from cohort
)
select
  d.day,
  coalesce(v.visits, 0)::bigint                                            as visits,
  count(c.user_id)::bigint                                                 as signups,
  count(c.user_id) filter (where r.project)::bigint                        as with_project,
  count(c.user_id) filter (where r.analysis)::bigint                       as with_analysis,
  count(c.user_id) filter (where r.story)::bigint                          as with_story,
  count(c.user_id) filter (where r.episode)::bigint                        as with_episode,
  count(c.user_id) filter (where r.checkout_started)::bigint               as with_checkout_started,
  count(c.user_id) filter (where r.checkout_completed)::bigint             as with_checkout_completed,
  count(c.user_id) filter (where r.paid)::bigint                           as with_paid_subscription
from days d
left join visits v on v.day = d.day
left join cohort c on c.day = d.day
left join reached r on r.user_id = c.user_id
group by d.day, v.visits;

comment on view public.analytics_funnel is
  'Service-only funnel by signup day: visits → signups → project → analysis → story → episode → checkout → paid.';


-- -----------------------------------------------------------------------------
-- Access: server-only. RLS on (no policies) and no privileges for users.
-- -----------------------------------------------------------------------------

alter table public.analytics_events enable row level security;
alter table public.analytics_daily_counts enable row level security;

revoke all on table public.analytics_events from anon, authenticated;
revoke all on table public.analytics_daily_counts from anon, authenticated;
revoke all on table public.analytics_funnel from anon, authenticated;

grant select, insert on table public.analytics_events to service_role;
grant select on table public.analytics_daily_counts to service_role;
grant select on table public.analytics_funnel to service_role;

revoke all on function public.increment_analytics_count(text, text) from public, anon, authenticated;
grant execute on function public.increment_analytics_count(text, text) to service_role;
