import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * Attributes of the Supabase session cookies (sb-<ref>-auth-token, its
 * chunks and the PKCE code verifier). Both server clients — Server
 * Components/Actions/Route Handlers (lib/supabase/server.ts) and the request
 * proxy (lib/supabase/proxy.ts) — must pass exactly these, or a cookie's
 * attributes would flip between proxy and page responses.
 *
 * - httpOnly: the cookies hold the access and refresh tokens, and no browser
 *   code reads them: every auth call (sign-in, sign-up, reset, code exchange,
 *   refresh) runs on the server. lib/supabase/client.ts (the browser client)
 *   has no users; it can't see an HttpOnly session, so it must not be used
 *   for anything that needs the signed-in user (tests/auth-cookies.test.ts
 *   keeps it unused).
 * - secure: on Vercel production and preview deployments (always https;
 *   `vercel env pull` gives local development VERCEL_ENV=development, which
 *   doesn't count), for an https app URL, and in production builds unless the
 *   app URL is plain-http loopback (`next start` on http://localhost for
 *   local testing). `next dev` on http://localhost keeps working.
 * - sameSite lax: Stripe Checkout/Portal returns and auth email links are
 *   top-level cross-site GET navigations that must carry the session.
 * - maxAge is left to @supabase/ssr (it always uses its own 400 days).
 */
export function authCookieOptions(): CookieOptionsWithName {
  return {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: secureCookies(),
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" && (LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost"))
    );
  } catch {
    return false;
  }
}

/**
 * Whether cookies this app sets should carry the Secure attribute (the
 * Supabase session cookies and the password-recovery marker). Read at call
 * time (NEXT_PUBLIC_APP_URL and NODE_ENV are inlined at build; VERCEL_ENV is
 * set by the platform at build and run time).
 */
export function secureCookies(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  if (vercelEnv === "production" || vercelEnv === "preview") return true;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() ?? "";
  if (appUrl.toLowerCase().startsWith("https://")) return true;
  if (process.env.NODE_ENV !== "production") return false;
  // Production without an https app URL: Secure, except a plain-http loopback build.
  return !isLoopbackHttpUrl(appUrl);
}
