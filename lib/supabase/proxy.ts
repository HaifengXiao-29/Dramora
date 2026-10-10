import { createServerClient } from "@supabase/ssr";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { signedInUserId } from "@/lib/auth/claims";
import { AUTH_CHECK_DEADLINE_MS, fetchWithSignal, withDeadline } from "@/lib/auth/deadline";
import {
  ROUTES,
  isAuthPage,
  isProtectedPath,
  safeRedirectPath,
  sameOriginUrl,
} from "@/lib/auth/redirect";
import {
  SESSION_UNVERIFIED_HEADER,
  inspectStoredSession,
  sessionCookieName,
  unverifiedSession,
  type UnverifiedSession,
} from "@/lib/auth/stored-session";
import { allowSessionRefresh } from "@/lib/auth/throttle";
import { getSupabaseConfig } from "@/lib/env";
import { logger } from "@/lib/logger";
import { authCookieOptions } from "@/lib/supabase/cookies";
import type { Database } from "@/types/database";

/**
 * Refreshes the Supabase session cookie on every matched request and applies
 * coarse route gating. This is an optimistic check only — pages, server
 * actions and RLS all re-verify the user before touching data.
 *
 * Before Supabase is asked, the session cookie is read locally
 * (lib/auth/stored-session.ts):
 * - no cookie, or a session that isn't about to expire: verified as usual
 *   (the fast path — no database call);
 * - a session auth-js would refresh now (or may by the time it checks): this
 *   client's refresh budget is counted first (lib/auth/throttle.ts;
 *   Supabase's own refresh limit counts this server's IP for every user).
 *   Over budget, the request counts as signed out without asking Supabase;
 * - not a session at all (forged or corrupted): signed out, without asking
 *   Supabase.
 * The whole check is bounded by AUTH_CHECK_DEADLINE_MS (lib/auth/deadline.ts);
 * past it the request counts as signed out. The budget check has its own
 * shorter bound inside it and fails open (lib/auth/throttle.ts).
 *
 * Whenever the request counts as signed out without Supabase's answer
 * (malformed, over budget, timed out), it is passed on marked with
 * SESSION_UNVERIFIED_HEADER (lib/auth/stored-session.ts): the page, action or
 * route counts it as signed out without asking Supabase again, yet still
 * sees the session cookies, so whatever replaces or ends the session there
 * removes all of them (sign-in, sign-out, Cancel on the reset page). No
 * cookie is deleted or rewritten here in that case. On protected routes such
 * a request is sent to sign-in like any signed-out one, except a Server
 * Action call, which runs (and re-checks the user itself) so that signing
 * out still works.
 */
export async function updateSession(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const config = getSupabaseConfig();
  // Only this proxy says a session is unverified: never pass on a client's copy.
  request.headers.delete(SESSION_UNVERIFIED_HEADER);

  // Without Supabase configured nobody can be signed in. Keep public pages
  // working and send protected routes to /login, which explains the problem.
  if (!config) {
    if (isProtectedPath(pathname)) {
      return redirectTo(request, ROUTES.login);
    }
    return NextResponse.next({ request });
  }

  const { url: supabaseUrl, anonKey } = config;
  const protectedRoute = isProtectedPath(pathname);
  const stored = inspectStoredSession(request.cookies.getAll(), sessionCookieName(supabaseUrl));
  let response = NextResponse.next({ request });

  // Once the deadline has passed this request has been answered without
  // Supabase: a late auth-js cookie write must change nothing, and its
  // remaining calls are aborted.
  let closed = false;
  const deadline = new AbortController();

  /**
   * Created only once Supabase may be asked: creating the client already
   * loads the stored session (auth-js emits INITIAL_SESSION when
   * createServerClient subscribes to auth events) and refreshes it when it
   * is about to expire, whether or not getClaims() is called afterwards.
   */
  function createProxyClient() {
    return createServerClient<Database>(supabaseUrl, anonKey, {
      // Same attributes as lib/supabase/server.ts (HttpOnly, Secure in production).
      cookieOptions: authCookieOptions(),
      global: { fetch: fetchWithSignal(deadline.signal) },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          if (closed) return;
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
          // Prevent CDNs from caching responses that carry session cookies.
          Object.entries(headers).forEach(([key, value]) =>
            response.headers.set(key, value),
          );
        },
      },
    });
  }

  /** Signed out for this request only, without Supabase's answer: the page is told so; the cookies stay as they are. */
  function passOnUnverified(reason: UnverifiedSession) {
    request.headers.set(SESSION_UNVERIFIED_HEADER, reason);
    // Keeps anything auth-js already wrote (a refreshed session) for the browser.
    response = withSessionCookies(NextResponse.next({ request }), response);
  }

  // Nothing between creating the client and getClaims(): getClaims validates
  // the JWT and waits for the token refresh that writes cookies. Any failure
  // counts as signed out (fail closed for protected routes), and so does an
  // anonymous session (lib/auth/claims.ts).
  let userId: string | null = null;
  if (stored === "malformed") {
    logger.warn("auth.proxy_session_malformed", { protectedRoute });
    passOnUnverified("malformed");
  } else {
    let stage: "rate_limit" | "get_claims" = "get_claims";
    const outcome = await withDeadline(
      async () => {
        if (stored === "expiring") {
          // Bounded on its own, failing open (lib/auth/throttle.ts).
          stage = "rate_limit";
          if (!(await allowSessionRefresh(request.headers))) return "throttled" as const;
          stage = "get_claims";
        }
        return verifiedUserId(createProxyClient(), protectedRoute);
      },
      AUTH_CHECK_DEADLINE_MS,
      () => {
        closed = true;
        deadline.abort();
      },
    );
    if (outcome.timedOut) {
      logger.warn("auth.proxy_get_claims_timeout", { protectedRoute, stage, deadlineMs: AUTH_CHECK_DEADLINE_MS });
      passOnUnverified("timeout");
    } else if (outcome.value === "throttled") {
      logger.warn("auth.proxy_refresh_throttled", { protectedRoute });
      passOnUnverified("throttled");
    } else {
      userId = outcome.value;
    }
  }
  const isSignedIn = userId !== null;

  if (!isSignedIn && protectedRoute) {
    // A Server Action on a page whose session couldn't be verified here still
    // runs, marked unverified: it checks the user itself (signed out, without
    // asking Supabase), and a sign-out (only offered on protected pages) must
    // still remove this browser's session cookies. Redirected, it never runs.
    if (unverifiedSession(request.headers) && isServerAction(request)) return response;
    const loginUrl = new URL(ROUTES.login, request.url);
    loginUrl.searchParams.set("next", safeRedirectPath(`${pathname}${search}`));
    return withSessionCookies(NextResponse.redirect(loginUrl), response);
  }

  if (isSignedIn && isAuthPage(pathname)) {
    const target = safeRedirectPath(request.nextUrl.searchParams.get("next"));
    return withSessionCookies(redirectTo(request, target), response);
  }

  return response;
}

type ProxyClient = ReturnType<typeof createServerClient<Database>>;

/** The signed-in user's id from getClaims (null: no session, anonymous, or a failure — logged). */
async function verifiedUserId(supabase: ProxyClient, protectedRoute: boolean): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.getClaims();
    // No cookies at all is "no session", not a failure.
    if (error && !isAuthSessionMissingError(error)) logClaimsFailure(error, protectedRoute);
    return signedInUserId(data?.claims);
  } catch (error) {
    logClaimsFailure(error, protectedRoute);
    return null;
  }
}

/**
 * One line per request (getClaims runs once), without PII — no cookies,
 * tokens, emails or paths — so auth outages, JWKS failures and refresh rate
 * limits (a 429 on refresh signs the user out) are visible in the logs.
 */
function logClaimsFailure(error: unknown, protectedRoute: boolean) {
  const { name, code, status } = (error ?? {}) as { name?: unknown; code?: unknown; status?: unknown };
  logger.warn("auth.proxy_get_claims_failed", {
    name: typeof name === "string" ? name : undefined,
    code: typeof code === "string" ? code : undefined,
    status: typeof status === "number" ? status : undefined,
    protectedRoute,
  });
}

/** A Server Action call (Next sends its id in this header; plain page requests never have it). */
function isServerAction(request: NextRequest): boolean {
  return request.method === "POST" && request.headers.has("next-action");
}

function redirectTo(request: NextRequest, path: string) {
  // Second layer: `path` is already sanitized; never leave this origin anyway.
  return NextResponse.redirect(sameOriginUrl(path, request.url));
}

/** Copies refreshed session cookies and cache headers onto another response. */
function withSessionCookies(target: NextResponse, source: NextResponse) {
  source.cookies.getAll().forEach((cookie) => target.cookies.set(cookie));
  const cacheControl = source.headers.get("cache-control");
  if (cacheControl) {
    target.headers.set("cache-control", cacheControl);
  }
  return target;
}
