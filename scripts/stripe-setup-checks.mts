/**
 * Pure checks used by scripts/stripe-setup.mts (kept separate so they can be
 * unit-tested without running the script or calling Stripe).
 */

export type StripeKeyMode = "test" | "live";

/** Same key pattern as lib/billing/config.ts: secret (sk_) or restricted (rk_) keys. */
const STRIPE_KEY_PATTERN = /^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/;

/** The mode of a Stripe secret or restricted key, or null if it isn't one. */
export function stripeKeyMode(key: string): StripeKeyMode | null {
  const match = key.match(STRIPE_KEY_PATTERN);
  return match ? (match[1] as StripeKeyMode) : null;
}

/** The parts of a Billing Portal configuration the default-portal check reads. */
export type PortalConfigurationLike = {
  id: string;
  features: {
    subscription_update: { enabled: boolean };
    subscription_cancel: { enabled: boolean; mode: string };
  };
  login_page: { enabled: boolean };
};

/**
 * What is wrong with the account's DEFAULT portal configuration (the one
 * edited under Settings → Billing → Customer portal). The app always passes
 * its own configuration, but the default one serves the no-code login link
 * and portal links handed out from the Dashboard: plan switching or
 * immediate/prorated cancellation there would allow refunded downgrades
 * followed by credit-earning upgrades.
 */
export function defaultPortalProblems(configuration: PortalConfigurationLike): string[] {
  const { subscription_update: update, subscription_cancel: cancel } = configuration.features;
  return [
    update.enabled && "customers can switch plans (turn plan switching off)",
    // Proration applies only to immediate cancellation.
    cancel.enabled && cancel.mode !== "at_period_end" && `cancellation mode is ${cancel.mode} (use at end of billing period)`,
    configuration.login_page.enabled && "the portal login link is active (deactivate it)",
  ].filter((problem): problem is string => typeof problem === "string");
}

/**
 * Where the printed env vars go. Live values (price ids, portal id,
 * STRIPE_EXPECTED_MODE=live) belong in the Vercel Production environment
 * only: pasted into .env.local they would point local development (test
 * key) at live objects and fail the STRIPE_EXPECTED_MODE guard.
 */
export function envDestination(mode: StripeKeyMode): string[] {
  return mode === "live"
    ? [
        "LIVE mode: add these to your Vercel Production environment ONLY.",
        "Do not put them in .env.local or in Preview/Development: those use test-mode values (STRIPE_EXPECTED_MODE=test).",
      ]
    : ["Add these to .env.local (and your Vercel Preview/Development environment):"];
}
