-- =============================================================================
-- Profile language preference (review item R-14, i18n Phase 1).
--
-- The signed-in app follows the user's chosen interface language on every
-- device: the server renders with profiles.locale when it is set, otherwise
-- with the NEXT_LOCALE cookie, otherwise English (lib/i18n/request.ts).
-- NULL means "never chosen". Only the owner can read it (the existing
-- owner-only select policy and the anonymous-session guard cover the new
-- column) and write it (a column-level UPDATE grant, like display_name).
--
-- Additive (expand): nullable, no default, no backfill — safe while code that
-- doesn't know the column is still deployed.
-- =============================================================================

alter table public.profiles
  add column locale text
  constraint profiles_locale_check check (locale in ('en', 'zh-CN'));

comment on column public.profiles.locale is
  'Interface language the user chose (en or zh-CN); NULL = not chosen. Not the language of AI output.';

grant update (locale) on table public.profiles to authenticated;
