import type { NextConfig } from "next";

/**
 * Security headers for every route (tests/security-headers.test.ts).
 *
 * Content-Security-Policy, header-only (no nonces: '/', '/signup', '/tools'
 * and '/tools/*' are statically prerendered, and nonces would force dynamic
 * rendering). What the app loads, checked in the code:
 *   - scripts: Next.js chunks from 'self' plus its inline bootstrap/flight
 *     scripts and our JSON-LD → 'self' 'unsafe-inline' ('unsafe-eval' only in
 *     development, where React uses eval for debugging);
 *   - styles: Tailwind CSS from 'self' and inline style attributes;
 *   - fonts: next/font/google self-hosts at build time → 'self';
 *   - images: same-origin icons/OG images (no next/image, no remote images);
 *   - connections: same-origin only (server actions, the /api/analytics
 *     beacon). The browser Supabase client (lib/supabase/client.ts) is unused
 *     — every auth and data call runs on the server — so the Supabase origin
 *     is not allowed; add its https and wss origins if that ever changes;
 *   - no iframes, workers, objects or third-party scripts;
 *   - form-action: server-action forms post to 'self' and may redirect to
 *     Stripe-hosted pages (Checkout, Billing Portal, and the hosted invoice for
 *     an upgrade that needs payment; lib/billing/actions.ts). A custom Stripe
 *     Checkout domain would have to be added here.
 *
 * HSTS (two years, includeSubDomains; no preload — that is hard to undo) and
 * upgrade-insecure-requests apply to production builds only, except a local
 * build whose NEXT_PUBLIC_APP_URL is plain-http loopback (`next start` on
 * http://localhost for local testing; the same hosts as the Secure-cookie
 * exception in lib/supabase/cookies.ts). A deployment that must be public —
 * Vercel production or preview (always https), or REQUIRE_PUBLIC_APP_URL on
 * (the guard in lib/seo.ts) — never gets the exception, whatever the app URL
 * says. REQUIRE_PUBLIC_APP_URL is parsed like parseRequirePublicAppUrl in
 * lib/env.ts ("1"/"true" on, unset/"0"/"false" off, anything else on); this
 * file can't import app modules, so the parse is repeated here and
 * tests/security-headers.test.ts checks that the two agree. Values are read
 * when Next evaluates headers() at build time.
 */

const STRIPE_HOSTED_PAGES = ["https://checkout.stripe.com", "https://billing.stripe.com", "https://invoice.stripe.com"];

function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".localhost"))
    );
  } catch {
    return false;
  }
}

/** REQUIRE_PUBLIC_APP_URL, parsed exactly like parseRequirePublicAppUrl (lib/env.ts): a typo fails closed. */
function requirePublicAppUrl(): boolean {
  const value = process.env.REQUIRE_PUBLIC_APP_URL?.trim().toLowerCase() ?? "";
  return value !== "" && value !== "0" && value !== "false";
}

/**
 * Whether this build is deployed publicly over https: Vercel production and
 * preview deployments, and any build that turns REQUIRE_PUBLIC_APP_URL on
 * (lib/seo.ts refuses a localhost app URL for the same builds).
 */
function isPublicDeployment(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  return vercelEnv === "production" || vercelEnv === "preview" || requirePublicAppUrl();
}

/** HSTS and upgrade-insecure-requests: production builds, except a local plain-http loopback build. */
function isHttpsOnly(): boolean {
  if (process.env.NODE_ENV !== "production") return false;
  if (isPublicDeployment()) return true;
  return !isLoopbackHttpUrl(process.env.NEXT_PUBLIC_APP_URL?.trim() ?? "");
}

function securityHeaders(): { key: string; value: string }[] {
  const development = process.env.NODE_ENV === "development";
  const httpsOnly = isHttpsOnly();

  const csp = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self' ${STRIPE_HOSTED_PAGES.join(" ")}`,
    "frame-ancestors 'none'",
    ...(httpsOnly ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  return [
    { key: "Content-Security-Policy", value: csp },
    ...(httpsOnly ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ];
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // One root layout per shell (public English, public Chinese, app) keeps each
  // page's <html lang> right without making the static public pages dynamic;
  // unmatched URLs then render app/global-not-found.tsx (review item R-14).
  experimental: { globalNotFound: true },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders() }];
  },
};

export default nextConfig;
