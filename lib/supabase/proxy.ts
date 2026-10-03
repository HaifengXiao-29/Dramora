import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import {
  ROUTES,
  isAuthPage,
  isProtectedPath,
  safeRedirectPath,
} from "@/lib/auth/redirect";
import { getSupabaseConfig } from "@/lib/env";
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

  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(config.url, config.anonKey, {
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
  const { data } = await supabase.auth.getClaims();
  const isSignedIn = Boolean(data?.claims?.sub);

  if (!isSignedIn && isProtectedPath(pathname)) {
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

function redirectTo(request: NextRequest, path: string) {
  return NextResponse.redirect(new URL(path, request.url));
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
