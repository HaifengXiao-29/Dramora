import "server-only";

import { getAppUrl, getPublicAppUrl } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Stripe secrets and settings. Server-only: importing this from a Client
 * Component fails the build, so these values can never reach the browser.
 *
 * Every getter fails closed: a missing, malformed or mismatched value makes
 * billing unavailable (logged once per process), never half-configured.
 *
 *   getStripeKey()       key usable in this environment: enough for webhooks
 *   getStripeSettings()  everything user-facing billing (Checkout, portal,
 *                        plan changes) needs — including the webhook secret,
 *                        because webhooks are what sync subscriptions and
 *                        grant credits
 */

export type StripeMode = "test" | "live";

export type StripeKey = {
  secretKey: string;
  mode: StripeMode;
};

export type StripeSettings = StripeKey & {
  /**
   * Billing Portal configuration created by scripts/stripe-setup.mts. Required:
   * Stripe's default portal configuration could allow plan switching or
   * immediate prorated cancellation, which this app's credit policy forbids.
   */
  portalConfigurationId: string;
};

const STRIPE_KEY_PATTERN = /^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/;

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/** Problems already logged by this process (config is static, so once is enough). */
const logged = new Set<string>();

function logOnce(event: string, context: Record<string, unknown>) {
  const key = `${event}:${JSON.stringify(context)}`;
  if (logged.has(key)) return;
  logged.add(key);
  logger.error(event, context);
}

/** The mode of STRIPE_SECRET_KEY from its prefix, or null if missing/malformed. Ignores STRIPE_EXPECTED_MODE. */
export function getStripeKeyMode(): StripeMode | null {
  const match = env("STRIPE_SECRET_KEY")?.match(STRIPE_KEY_PATTERN);
  return match ? (match[1] as StripeMode) : null;
}

/**
 * STRIPE_EXPECTED_MODE (server-only): the Stripe mode this deployment must
 * run in — "live" in Production, "test" everywhere else. Null when unset;
 * "invalid" for any other value (which fails closed).
 */
export function getExpectedStripeMode(): StripeMode | "invalid" | null {
  const value = env("STRIPE_EXPECTED_MODE");
  if (!value) return null;
  return value === "live" || value === "test" ? value : "invalid";
}

/**
 * Why the configured key must not be used in this environment, or null.
 * Never contains the key itself.
 */
export function getStripeModeProblem(): string | null {
  const expected = getExpectedStripeMode();
  if (expected === null) return null;
  if (expected === "invalid") return "STRIPE_EXPECTED_MODE must be live or test";
  const actual = getStripeKeyMode();
  if (actual && actual !== expected) {
    return `STRIPE_EXPECTED_MODE=${expected} but STRIPE_SECRET_KEY is a ${actual}-mode key`;
  }
  return null;
}

/**
 * The Stripe API key, or null if missing/malformed or of the wrong mode for
 * this environment (STRIPE_EXPECTED_MODE). Enough for webhook processing.
 */
export function getStripeKey(): StripeKey | null {
  const secretKey = env("STRIPE_SECRET_KEY");
  const mode = getStripeKeyMode();
  if (!secretKey || !mode) return null;
  if (getStripeModeProblem()) {
    logOnce("billing.mode_mismatch", { expectedMode: getExpectedStripeMode(), keyMode: mode });
    return null;
  }
  return { secretKey, mode };
}

/** The webhook signing secret (whsec_…), or null when not configured. */
export function getWebhookSecret(): string | null {
  const secret = env("STRIPE_WEBHOOK_SECRET");
  return secret && /^whsec_[A-Za-z0-9]+$/.test(secret) ? secret : null;
}

/**
 * Whether links users follow back from Stripe (Checkout success/cancel, the
 * portal's return URL) must point at a public https origin: in any production
 * build or server (NODE_ENV / VERCEL_ENV), with REQUIRE_PUBLIC_APP_URL=1 (the
 * same switch as the SEO guard in lib/seo.ts), and always with a live key.
 */
export function requiresPublicAppUrl(mode: StripeMode): boolean {
  return (
    mode === "live" ||
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.REQUIRE_PUBLIC_APP_URL === "1"
  );
}

/** Everything user-facing billing needs, or null when billing is not (safely) configured. */
export function getStripeSettings(): StripeSettings | null {
  const key = getStripeKey();
  const portal = env("STRIPE_PORTAL_CONFIGURATION_ID");
  if (!key || !portal || !/^bpc_[A-Za-z0-9]+$/.test(portal)) return null;

  // Without the webhook secret every webhook fails (503): payments would be
  // taken but never synced or credited. Don't open Checkout then.
  if (!getWebhookSecret()) {
    logOnce("billing.not_configured", { missing: "STRIPE_WEBHOOK_SECRET" });
    return null;
  }

  // Stripe would send paying customers back to localhost (or a typo).
  if (requiresPublicAppUrl(key.mode) && !getPublicAppUrl()) {
    logOnce("billing.app_url_invalid", { appUrl: getAppUrl(), mode: key.mode });
    return null;
  }

  return { ...key, portalConfigurationId: portal };
}

export function isBillingConfigured(): boolean {
  return getStripeSettings() !== null;
}

/**
 * Whether a stored billing row (stripe_customers / subscriptions `livemode`)
 * belongs to the Stripe mode this deployment uses. Rows of unknown mode
 * (null: recorded before modes were tracked) count as current, and so does
 * every row while no usable key is configured.
 */
export function isCurrentStripeMode(livemode: boolean | null): boolean {
  const mode = getStripeKey()?.mode;
  return livemode === null || mode === undefined || livemode === (mode === "live");
}
