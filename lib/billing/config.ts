import "server-only";

/**
 * Stripe secrets and settings. Server-only: importing this from a Client
 * Component fails the build, so these values can never reach the browser.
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

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/** The Stripe API key, or null if missing/malformed. Enough for webhook processing. */
export function getStripeKey(): StripeKey | null {
  const secretKey = env("STRIPE_SECRET_KEY");
  const match = secretKey?.match(/^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/);
  return secretKey && match ? { secretKey, mode: match[1] as StripeMode } : null;
}

/** Everything user-facing billing needs, or null when billing is not configured. */
export function getStripeSettings(): StripeSettings | null {
  const key = getStripeKey();
  const portal = env("STRIPE_PORTAL_CONFIGURATION_ID");
  if (!key || !portal || !/^bpc_[A-Za-z0-9]+$/.test(portal)) return null;
  return { ...key, portalConfigurationId: portal };
}

/** The webhook signing secret (whsec_…), or null when not configured. */
export function getWebhookSecret(): string | null {
  const secret = env("STRIPE_WEBHOOK_SECRET");
  return secret && /^whsec_[A-Za-z0-9]+$/.test(secret) ? secret : null;
}

export function isBillingConfigured(): boolean {
  return getStripeSettings() !== null;
}
