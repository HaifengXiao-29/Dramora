import "server-only";

import { getAppUrl, getPublicAppUrl, parseRequirePublicAppUrl } from "@/lib/env";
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

function logOnce(event: string, context: Record<string, unknown>, level: "warn" | "error" = "error") {
  const key = `${event}:${JSON.stringify(context)}`;
  if (logged.has(key)) return;
  logged.add(key);
  logger[level](event, context);
}

/** The mode of STRIPE_SECRET_KEY from its prefix, or null if missing/malformed. Ignores STRIPE_EXPECTED_MODE. */
export function getStripeKeyMode(): StripeMode | null {
  const match = env("STRIPE_SECRET_KEY")?.match(STRIPE_KEY_PATTERN);
  return match ? (match[1] as StripeMode) : null;
}

/**
 * Where the expected Stripe mode comes from: STRIPE_EXPECTED_MODE ("set"),
 * the VERCEL_ENV default ("vercel_env"), or nowhere ("none": no check).
 */
export type ExpectedStripeModeSource = "set" | "vercel_env" | "none";

type ExpectedStripeMode = { mode: StripeMode | "invalid"; source: "set" | "vercel_env" };

/**
 * STRIPE_EXPECTED_MODE when set ("invalid" for any value other than live or
 * test). When it is unset on Vercel (VERCEL_ENV set), the mode is derived so a
 * forgotten variable fails closed: production → live, any other Vercel
 * environment (preview, development — also `vercel env pull`) → test. Off
 * Vercel (local development, tests, CI) unset means no check.
 */
function expectedStripeMode(): ExpectedStripeMode | null {
  const value = env("STRIPE_EXPECTED_MODE");
  if (value) return { mode: value === "live" || value === "test" ? value : "invalid", source: "set" };
  const vercelEnv = env("VERCEL_ENV");
  if (!vercelEnv) return null;
  return { mode: vercelDefaultMode(vercelEnv), source: "vercel_env" };
}

/** The Stripe mode a Vercel environment expects by default: production → live, anything else → test. */
function vercelDefaultMode(vercelEnv: string): StripeMode {
  return vercelEnv === "production" ? "live" : "test";
}

/**
 * An explicit STRIPE_EXPECTED_MODE wins over the VERCEL_ENV default (e.g. a
 * staging project's Production running in test mode), but never silently:
 * copying .env.example's STRIPE_EXPECTED_MODE=test into Vercel Production
 * would otherwise open test-mode billing there with no trace. Warns once,
 * with modes and Vercel's environment name only. EXPECT_BILLING_LIVE=true is
 * what actually stops it (lib/billing/public-pricing.ts).
 */
function warnOnExpectedModeOverride() {
  const expected = expectedStripeMode();
  const vercelEnv = env("VERCEL_ENV");
  if (!vercelEnv || expected?.source !== "set" || expected.mode === "invalid") return;
  const defaultMode = vercelDefaultMode(vercelEnv);
  if (expected.mode === defaultMode) return;
  logOnce(
    "billing.expected_mode_override",
    {
      expectedMode: expected.mode,
      defaultMode,
      vercelEnv: ["production", "preview", "development"].includes(vercelEnv) ? vercelEnv : "other",
    },
    "warn",
  );
}

/**
 * The Stripe mode this deployment must run in — "live" in Production, "test"
 * everywhere else: STRIPE_EXPECTED_MODE, or its VERCEL_ENV default (see
 * expectedStripeMode). Null when there is no check (unset off Vercel);
 * "invalid" for an unrecognised STRIPE_EXPECTED_MODE (which fails closed).
 */
export function getExpectedStripeMode(): StripeMode | "invalid" | null {
  return expectedStripeMode()?.mode ?? null;
}

export function getExpectedStripeModeSource(): ExpectedStripeModeSource {
  return expectedStripeMode()?.source ?? "none";
}

/**
 * Why the configured key must not be used in this environment, or null.
 * Never contains the key itself.
 */
export function getStripeModeProblem(): string | null {
  const expected = expectedStripeMode();
  if (expected === null) return null;
  if (expected.mode === "invalid") return "STRIPE_EXPECTED_MODE must be live or test";
  const actual = getStripeKeyMode();
  if (!actual || actual === expected.mode) return null;
  if (expected.source === "vercel_env") {
    const deployment = expected.mode === "live" ? "Vercel Production" : "a Vercel Preview/Development deployment";
    return `STRIPE_EXPECTED_MODE is unset, so ${deployment} expects a ${expected.mode}-mode key, but STRIPE_SECRET_KEY is a ${actual}-mode key`;
  }
  return `STRIPE_EXPECTED_MODE=${expected.mode} but STRIPE_SECRET_KEY is a ${actual}-mode key`;
}

/**
 * The Stripe API key, or null if missing/malformed or of the wrong mode for
 * this environment (getExpectedStripeMode). Enough for webhook processing.
 */
export function getStripeKey(): StripeKey | null {
  const secretKey = env("STRIPE_SECRET_KEY");
  const mode = getStripeKeyMode();
  if (!secretKey || !mode) return null;
  if (getStripeModeProblem()) {
    const derived = getExpectedStripeModeSource() === "vercel_env";
    logOnce("billing.mode_mismatch", {
      expectedMode: getExpectedStripeMode(),
      keyMode: mode,
      // Modes and the source only: never the key.
      ...(derived ? { expectedModeFrom: "VERCEL_ENV" } : {}),
    });
    return null;
  }
  warnOnExpectedModeOverride();
  return { secretKey, mode };
}

/** The webhook signing secret (whsec_…), or null when not configured. */
export function getWebhookSecret(): string | null {
  const secret = env("STRIPE_WEBHOOK_SECRET");
  return secret && /^whsec_[A-Za-z0-9]+$/.test(secret) ? secret : null;
}

/**
 * EXPECT_BILLING_LIVE, the build guard in lib/billing/public-pricing.ts:
 * true / false (trimmed, case-insensitive), null when unset, and "invalid"
 * for any other value — which fails the build instead of silently switching
 * the guard off.
 */
export function getExpectBillingLive(): boolean | "invalid" | null {
  const value = env("EXPECT_BILLING_LIVE")?.toLowerCase();
  if (!value) return null;
  if (value === "true") return true;
  if (value === "false") return false;
  return "invalid";
}

/**
 * Whether links users follow back from Stripe (Checkout success/cancel, the
 * portal's return URL) must point at a public https origin: in any production
 * build or server (NODE_ENV / VERCEL_ENV), with REQUIRE_PUBLIC_APP_URL on (the
 * same switch and parse as the SEO guard in lib/seo.ts), and always with a
 * live key.
 */
export function requiresPublicAppUrl(mode: StripeMode): boolean {
  return (
    mode === "live" ||
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    parseRequirePublicAppUrl(process.env.REQUIRE_PUBLIC_APP_URL)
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
