-- Anonymous sessions get no Data API access to user data.
--
-- Supabase anonymous sign-ins (auth.signInAnonymously) mint JWTs with role
-- `authenticated` and the claim `is_anonymous: true`. They are off for this
-- project (supabase/config.toml `enable_anonymous_sign_ins = false`, and the
-- same in the hosted Auth settings), and the app treats such a session as
-- signed out (lib/auth/claims.ts). But the `to authenticated` policies don't
-- look at the claim: if anonymous sign-ins were ever turned on, anyone could
-- mint a throwaway user and, straight through PostgREST, create projects and
-- stories, edit the profile, pick episode versions, and read whatever the
-- signup trigger and the server wrote for that user.
--
-- A RESTRICTIVE policy is ANDed with the permissive ones, so this closes
-- every command for anonymous sessions on every table `authenticated` can
-- reach, without changing what accounts can do:
--   * writes (INSERT/UPDATE/DELETE) on the user-writable tables profiles,
--     projects, stories and episodes: INSERT fails the WITH CHECK (42501);
--     UPDATE/DELETE see no rows;
--   * reads on all ten user tables, too: an anonymous session isn't an
--     account and the app never serves one, so it has nothing to read. One
--     FOR ALL rule per table keeps the guard uniform and checkable.
--
-- Sessions without the claim (older tokens, service code using a user JWT)
-- count as not anonymous, exactly like `is_anonymous: false`. A claim that
-- isn't a boolean makes the cast fail, so the statement errors (fails
-- closed). The check is wrapped in a scalar subquery so PostgreSQL evaluates
-- it once per statement, not per row. service_role bypasses RLS and is
-- unaffected; server-side writes never run as an anonymous user.
--
-- Additive and re-runnable (each guard is dropped and recreated).
-- scripts/db/privileges-test.sql requires this guard on every table
-- `authenticated` has any privilege on; scripts/db/anonymous-test.sql tests
-- the behaviour.

drop policy if exists "Anonymous sessions have no access" on public.profiles;
create policy "Anonymous sessions have no access"
  on public.profiles
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.projects;
create policy "Anonymous sessions have no access"
  on public.projects
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.stories;
create policy "Anonymous sessions have no access"
  on public.stories
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.episodes;
create policy "Anonymous sessions have no access"
  on public.episodes
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

-- Read-only for users (written only by the server as service_role).

drop policy if exists "Anonymous sessions have no access" on public.credit_balances;
create policy "Anonymous sessions have no access"
  on public.credit_balances
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.credit_transactions;
create policy "Anonymous sessions have no access"
  on public.credit_transactions
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.subscriptions;
create policy "Anonymous sessions have no access"
  on public.subscriptions
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.drama_analyses;
create policy "Anonymous sessions have no access"
  on public.drama_analyses
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.story_versions;
create policy "Anonymous sessions have no access"
  on public.story_versions
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));

drop policy if exists "Anonymous sessions have no access" on public.episode_versions;
create policy "Anonymous sessions have no access"
  on public.episode_versions
  as restrictive
  for all
  to authenticated
  using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))
  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));
