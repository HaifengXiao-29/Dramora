import "server-only";

/**
 * Server-only secrets. Importing this module from a Client Component fails the
 * build (server-only), so these values can never reach the browser bundle.
 */

/** The Supabase service-role key, or null when it is not configured. */
export function getServiceRoleKey(): string | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return key ? key : null;
}
