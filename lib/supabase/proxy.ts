import { createServerClient } from "@supabase/ssr";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { signedInUserId } from "@/lib/auth/claims";
import {
  ROUTES,
  isAuthPage,
  isProtectedPath,
  safeRedirectPath,
  sameOriginUrl,
} from "@/lib/auth/redirect";
import { getSupabaseConfig } from "@/lib/env";
import { logger } from "@/lib/logger";
import { authCookieOptions } from "@/lib/supabase/cookies";
import type { Database } from "@/types/database";

/**
 * Refreshes the Supabase session cookie on every matched request and applies
 * coarse route gating. This is an optimistic check only — pages, server
 * actions and RLS all re-verify the user before touching data.
 */
export async function updateSession(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const config = getSupabaseConfig();

  // Without Supabase configured nobody can be signed in. Keep public pages
  // working and send protected routes to /login, which explains the problem.
  if (!config) {
    if (isProtectedPath(pathname)) {
      return redirectTo(request, ROUTES.login);
    }
    return NextResponse.next({ request });
  }

  const protectedRoute = isProtectedPath(pathname);
  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(config.url, config.anonKey, {
    // Same attributes as lib/supabase/server.ts (HttpOnly, Secure in production).
    cookieOptions: authCookieOptions(),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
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

  // Do not run code between createServerClient and getClaims(): getClaims
  // validates the JWT and triggers the token refresh that writes cookies.
  // Any failure counts as signed out (fail closed for protected routes), and
  // so does an anonymous session (lib/auth/claims.ts).
  let userId: string | null = null;
  try {
    const { data, error } = await supabase.auth.getClaims();
    // No cookies at all is "no session", not a failure.
    if (error && !isAuthSessionMissingError(error)) logClaimsFailure(error, protectedRoute);
    userId = signedInUserId(data?.claims);
  } catch (error) {
    logClaimsFailure(error, protectedRoute);
  }
  const isSignedIn = userId !== null;

  if (!isSignedIn && protectedRoute) {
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

function redirectTo(request: NextRequest, path: string) {
  // Second layer: `path` is already sanitized; never leave this origin anyway.
  return NextResponse.redirect(sameOriginUrl(path, request.url));
}

/** Copies refreshed session cookies and cache headers onto a redirect. */
function withSessionCookies(target: NextResponse, source: NextResponse) {
  source.cookies.getAll().forEach((cookie) => target.cookies.set(cookie));
  const cacheControl = source.headers.get("cache-control");
  if (cacheControl) {
    target.headers.set("cache-control", cacheControl);
  }
  return target;
}
