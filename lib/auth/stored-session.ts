import { AUTH_CHECK_DEADLINE_MS } from "@/lib/auth/deadline";

/**
 * What the Supabase session cookie of a request would make auth-js do, read
 * without calling Supabase — so the request proxy can decide whether asking
 * Supabase is needed (and allowed) first.
 *
 * Mirrors @supabase/ssr and auth-js:
 * - the cookie is `sb-<first label of the Supabase host>-auth-token`, or its
 *   chunks `.0`, `.1`, … when it's large; a value starting with `base64-` is
 *   base64url-encoded JSON, anything else is the JSON itself;
 * - a session is an object with `access_token`, `refresh_token` and
 *   `expires_at`; auth-js refreshes it (a call to Supabase Auth) when it
 *   expires within REFRESH_MARGIN_MS (its EXPIRY_MARGIN_MS).
 *
 * "malformed" is anything else: no real session cookie looks like that
 * (auth-js writes numeric `expires_at` and string tokens), so it is treated
 * as signed out without asking Supabase. tests/proxy-refresh.test.ts pins
 * this against the real libraries.
 */

export type StoredSession =
  /** No session cookie: nothing for Supabase to check. */
  | "none"
  /** A session that doesn't need a refresh yet (verified as usual). */
  | "current"
  /**
   * A session auth-js would refresh now — a call to Supabase Auth — or may
   * by the time it checks (within REFRESH_BUDGET_MARGIN_MS of expiring).
   */
  | "expiring"
  /** Not a session auth-js could use. */
  | "malformed";

/** auth-js EXPIRY_MARGIN_MS (3 ticks of 30 s): it refreshes a session that expires sooner than this. */
export const REFRESH_MARGIN_MS = 90_000;

/**
 * "expiring" starts this much before auth-js's own margin. auth-js decides
 * with its own clock reading, taken after the proxy's, so a cookie read as
 * "current" just outside REFRESH_MARGIN_MS could otherwise still be
 * refreshed without being counted. For a cookie read as "current" that gap
 * is only the time to create the client and read the cookie, with no I/O in
 * between (well under a millisecond); this slack covers it many times over,
 * and the check is over within AUTH_CHECK_DEADLINE_MS anyway (later calls
 * are aborted, lib/auth/deadline.ts). The cost: a limiter call for the few
 * requests in a session's last AUTH_CHECK_DEADLINE_MS before the refresh
 * window. tests/proxy-refresh.test.ts sweeps that edge with a clock that
 * moves on at every reading.
 */
export const REFRESH_BUDGET_MARGIN_MS = REFRESH_MARGIN_MS + AUTH_CHECK_DEADLINE_MS;

/**
 * Request header the proxy sets on a request it passes on without having
 * verified its session; its value says why (UnverifiedSession). The page,
 * action or route behind it counts the request as signed out without asking
 * Supabase about that session (getAuthContext, logout, Cancel on the reset
 * page, the confirmation link check; the server client hides it from
 * auth-js, lib/supabase/server.ts), but still sees every session cookie, so
 * code that replaces or ends the session (sign-in, sign-up, sign-out, auth
 * links) removes all of its old chunks. The proxy deletes any copy the
 * client sent.
 */
export const SESSION_UNVERIFIED_HEADER = "x-auth-session-unverified";

export type UnverifiedSession =
  /** The cookie isn't a session (stored session "malformed"). */
  | "malformed"
  /** The session needed a refresh and this client is over its refresh budget. */
  | "throttled"
  /** Supabase Auth didn't answer within AUTH_CHECK_DEADLINE_MS. */
  | "timeout";

const UNVERIFIED_SESSIONS: readonly UnverifiedSession[] = ["malformed", "throttled", "timeout"];

/** Why the proxy passed this request on unverified (SESSION_UNVERIFIED_HEADER), or null. Any other value counts as "timeout". */
export function unverifiedSession(requestHeaders: Pick<Headers, "get">): UnverifiedSession | null {
  const value = requestHeaders.get(SESSION_UNVERIFIED_HEADER);
  if (value === null) return null;
  return UNVERIFIED_SESSIONS.find((reason) => reason === value) ?? "timeout";
}

const BASE64_PREFIX = "base64-";

type Cookie = { name: string; value: string };

/** The session cookie's name for this Supabase URL (as @supabase/ssr names it). */
export function sessionCookieName(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}

/** The session cookie itself or one of its chunks — not the PKCE verifier cookies. */
export function isSessionCookie(name: string, sessionCookie: string): boolean {
  return name === sessionCookie || (name.startsWith(`${sessionCookie}.`) && /^(?:0|[1-9]\d*)$/.test(name.slice(sessionCookie.length + 1)));
}

export function inspectStoredSession(
  cookies: readonly Cookie[],
  sessionCookie: string,
  now: number = Date.now(),
): StoredSession {
  const raw = combinedValue(cookies, sessionCookie);
  if (raw === null) return "none";

  let json: string;
  if (raw.startsWith(BASE64_PREFIX)) {
    const decoded = decodeBase64Url(raw.slice(BASE64_PREFIX.length));
    if (decoded === null) return "malformed";
    json = decoded;
  } else {
    json = raw;
  }

  let session: unknown;
  try {
    session = JSON.parse(json);
  } catch {
    return "malformed";
  }
  if (typeof session !== "object" || session === null || Array.isArray(session)) return "malformed";

  const { access_token: accessToken, refresh_token: refreshToken, expires_at: expiresAt } = session as Record<
    string,
    unknown
  >;
  if (typeof accessToken !== "string" || accessToken.length === 0) return "malformed";
  if (typeof refreshToken !== "string" || refreshToken.length === 0) return "malformed";
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= 0) return "malformed";

  return expiresAt * 1000 - now < REFRESH_BUDGET_MARGIN_MS ? "expiring" : "current";
}

/** The cookie's value, or its chunks joined (as @supabase/ssr combines them); null without one. */
function combinedValue(cookies: readonly Cookie[], sessionCookie: string): string | null {
  const byName = new Map(cookies.map(({ name, value }) => [name, value]));
  const whole = byName.get(sessionCookie);
  if (whole) return whole;

  const chunks: string[] = [];
  for (let index = 0; ; index += 1) {
    const chunk = byName.get(`${sessionCookie}.${index}`);
    if (!chunk) break;
    chunks.push(chunk);
  }
  return chunks.length > 0 ? chunks.join("") : null;
}

/**
 * Base64url to UTF-8 as @supabase/ssr decodes it (whitespace and "=" are
 * skipped, leftover bits dropped); null for any other character or invalid
 * UTF-8.
 */
function decodeBase64Url(value: string): string | null {
  let digits = value.replace(/[ \t\n\r=]/g, "");
  if (!/^[A-Za-z0-9_-]*$/.test(digits)) return null;
  // A lone last character holds fewer than 8 bits: no byte.
  if (digits.length % 4 === 1) digits = digits.slice(0, -1);
  const base64 = digits.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(digits.length / 4) * 4, "=");
  try {
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
