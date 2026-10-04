/**
 * Per-user row caps the database enforces (client-safe).
 *
 * The values are enforced by BEFORE INSERT triggers
 * (public.projects_enforce_user_limit / public.stories_enforce_user_limit,
 * supabase/migrations/20261009120000_hardening.sql), which raise P0001 with
 * the hints below. This module is the app's single copy of the numbers: the
 * user-facing messages (lib/errors.ts) are built from it, and
 * tests/db-limits.test.ts fails if it drifts from the migration. Changing a
 * cap means a new migration plus a change here.
 */

export const USER_ROW_LIMITS = {
  /** Projects per user. Users can delete projects to make room. */
  projects: 500,
  /** Stories per user (including briefs never generated). */
  stories: 1_000,
} as const;

/** Hints of the errors the cap triggers raise (mapped in lib/db/*). */
export const USER_ROW_LIMIT_HINTS = {
  projects: "project_limit",
  stories: "story_limit",
} as const;

/** "500", "1,000": how the caps appear in copy. */
export function formatRowLimit(limit: number): string {
  return limit.toLocaleString("en-US");
}
