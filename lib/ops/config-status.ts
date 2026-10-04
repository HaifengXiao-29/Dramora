import "server-only";

import { getAIConfig } from "@/lib/ai/config";
import {
  getExpectedStripeMode,
  getStripeKeyMode,
  getStripeModeProblem,
  getWebhookSecret,
  isBillingConfigured,
} from "@/lib/billing/config";
import { purchasablePlanKeys } from "@/lib/billing/plans";
import { getPublicAppUrl, getSupabaseConfig } from "@/lib/env";
import { getServiceRoleKey } from "@/lib/env.server";
import { logger } from "@/lib/logger";
import { getCronSecret } from "@/lib/ops/cron-auth";

/**
 * A startup summary of the server configuration: booleans, counts and modes
 * only — never a key, secret, URL or other value (the AI model id is the one
 * free-form field; it is not secret and must be one of SUPPORTED_MODELS).
 * Logged once per server instance from instrumentation.ts register() as
 * `config.status`, so a deploy with a missing or malformed variable is
 * visible in the logs instead of only showing up as "unavailable" features.
 */

/**
 * Variables the Anthropic SDK reads implicitly (base URL, auth token, custom
 * headers, debug logging of request bodies). They must stay unset in every
 * deployed environment; only their names are ever logged.
 */
export const FORBIDDEN_ANTHROPIC_ENV = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_LOG",
] as const;

export type ConfigStatus = {
  nodeEnv: string;
  /** Vercel's VERCEL_ENV (production | preview | development), or "unset" off Vercel. */
  vercelEnv: string;
  /** NEXT_PUBLIC_SUPABASE_URL (valid URL) + NEXT_PUBLIC_SUPABASE_ANON_KEY. */
  supabasePublicConfig: boolean;
  /** SUPABASE_SERVICE_ROLE_KEY: credits, AI runs, webhooks, rate limits, the maintenance cron. */
  serviceRoleKey: boolean;
  /** Everything user-facing billing needs (key of the expected mode, portal configuration, webhook secret, public app URL). */
  billingConfigured: boolean;
  /** Mode of STRIPE_SECRET_KEY from its prefix ("none" when missing or malformed). */
  stripeKeyMode: "test" | "live" | "none";
  /** STRIPE_EXPECTED_MODE as set (live | test), "unset", or "invalid". */
  stripeExpectedMode: "test" | "live" | "unset" | "invalid";
  /** False when STRIPE_EXPECTED_MODE is invalid or doesn't match the key (billing is then off). */
  stripeModeOk: boolean;
  webhookSecret: boolean;
  /** Paid plans with a valid STRIPE_*_PRICE_ID. */
  purchasablePlans: number;
  /** EXPECT_BILLING_LIVE build guard: "true" | "false" | "unset" (other values are ignored by the guard). */
  expectBillingLive: "true" | "false" | "unset";
  aiConfigured: boolean;
  aiModel: string | null;
  /** NEXT_PUBLIC_APP_URL is a public https origin (not localhost, no path). */
  appUrlPublicHttps: boolean;
  /** REQUIRE_PUBLIC_APP_URL=1 (the public-URL guard outside Vercel production). */
  requirePublicAppUrl: boolean;
  /** CRON_SECRET set (≥ 16 characters): the maintenance cron refuses to run without it. */
  cronSecret: boolean;
  /** RATE_LIMIT_SALT set (otherwise rate-limit subjects are salted with the service-role key). */
  rateLimitSalt: boolean;
  /** Names (only) of FORBIDDEN_ANTHROPIC_ENV variables that are set. */
  anthropicEnvOverrides: string[];
};

function isSet(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

/** Runs one probe; a getter that throws counts as "not configured". */
function probe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

export function getConfigStatus(): ConfigStatus {
  const expectBillingLive = process.env.EXPECT_BILLING_LIVE;
  const ai = probe(() => getAIConfig(), null);
  return {
    nodeEnv: process.env.NODE_ENV ?? "unset",
    vercelEnv: process.env.VERCEL_ENV?.trim() || "unset",
    supabasePublicConfig: probe(() => getSupabaseConfig() !== null, false),
    serviceRoleKey: probe(() => getServiceRoleKey() !== null, false),
    billingConfigured: probe(() => isBillingConfigured(), false),
    stripeKeyMode: probe(() => getStripeKeyMode() ?? "none", "none"),
    stripeExpectedMode: probe(() => getExpectedStripeMode() ?? "unset", "invalid"),
    stripeModeOk: probe(() => getStripeModeProblem() === null, false),
    webhookSecret: probe(() => getWebhookSecret() !== null, false),
    purchasablePlans: probe(() => purchasablePlanKeys().length, 0),
    expectBillingLive: expectBillingLive === "true" || expectBillingLive === "false" ? expectBillingLive : "unset",
    aiConfigured: ai !== null,
    aiModel: ai?.model ?? null,
    appUrlPublicHttps: probe(() => getPublicAppUrl() !== null, false),
    requirePublicAppUrl: process.env.REQUIRE_PUBLIC_APP_URL === "1",
    cronSecret: probe(() => getCronSecret() !== null, false),
    rateLimitSalt: isSet("RATE_LIMIT_SALT"),
    anthropicEnvOverrides: FORBIDDEN_ANTHROPIC_ENV.filter((name) => isSet(name)),
  };
}

/** Logs `config.status` (info), plus a warning when forbidden Anthropic variables are set. Never throws. */
export function logConfigStatus(): void {
  try {
    const status = getConfigStatus();
    logger.info("config.status", status);
    if (status.anthropicEnvOverrides.length > 0) {
      logger.warn("config.anthropic_env_overrides", { names: status.anthropicEnvOverrides });
    }
  } catch {
    // Startup diagnostics must never fail the server.
  }
}
