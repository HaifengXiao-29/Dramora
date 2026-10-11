import "server-only";

import { getAIConfig } from "@/lib/ai/config";
import {
  getExpectBillingLive,
  getExpectedStripeMode,
  getExpectedStripeModeSource,
  getStripeKeyMode,
  getStripeModeProblem,
  getWebhookSecret,
  isBillingConfigured,
  type ExpectedStripeModeSource,
} from "@/lib/billing/config";
import { purchasablePlanKeys } from "@/lib/billing/plans";
import { getPublicAppUrl, getSupabaseConfig, parseRequirePublicAppUrl } from "@/lib/env";
import { getServiceRoleKey } from "@/lib/env.server";
import { logger } from "@/lib/logger";
import {
  getMediaConfig,
  getMediaImageProviderKind,
  getMediaRetention,
  getMediaVideoProviderKind,
  isKlingTermsConfirmed,
  type MediaImageProviderKind,
  type MediaUnavailableReason,
  type MediaVideoProviderKind,
} from "@/lib/media/config";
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
  /**
   * The Stripe mode this deployment must use (live | test): STRIPE_EXPECTED_MODE,
   * or when it is unset on Vercel the VERCEL_ENV default (production → live,
   * otherwise test); "unset" (no check, off Vercel only) or "invalid".
   */
  stripeExpectedMode: "test" | "live" | "unset" | "invalid";
  /** Where stripeExpectedMode comes from: "set" (STRIPE_EXPECTED_MODE), "vercel_env" (default) or "none". */
  stripeExpectedModeSource: ExpectedStripeModeSource;
  /** False when the expected mode is invalid or doesn't match the key (billing is then off). */
  stripeModeOk: boolean;
  webhookSecret: boolean;
  /** Paid plans with a valid STRIPE_*_PRICE_ID. */
  purchasablePlans: number;
  /** EXPECT_BILLING_LIVE build guard: "true" | "false" | "unset", or "invalid" (fails the build). */
  expectBillingLive: "true" | "false" | "unset" | "invalid";
  aiConfigured: boolean;
  aiModel: string | null;
  /** NEXT_PUBLIC_APP_URL is a canonical public https origin (not localhost, no path, query or fragment). */
  appUrlPublicHttps: boolean;
  /** REQUIRE_PUBLIC_APP_URL is on ("1"/"true", or any unrecognised value): the public-URL guard outside Vercel production. */
  requirePublicAppUrl: boolean;
  /** CRON_SECRET set (≥ 16 characters): the maintenance cron refuses to run without it. */
  cronSecret: boolean;
  /** RATE_LIMIT_SALT set (otherwise rate-limit subjects are salted with the service-role key). */
  rateLimitSalt: boolean;
  /** Names (only) of FORBIDDEN_ANTHROPIC_ENV variables that are set. */
  anthropicEnvOverrides: string[];
  /**
   * Image and video generation (lib/media/config.ts): whether it is
   * available and why not, whether all four MEDIA_SPEND_* caps are valid
   * (never their amounts), whether any provider adapter is wired in, which
   * image provider ("gemini" with GEMINI_API_KEY, "simulated" — the local
   * development simulator, which wins over a key — or "none"), which video
   * provider ("kling" with KLING_API_KEY and KLING_RESULT_HOSTS, "simulated"
   * or "none"), whether Kling's commercial terms are confirmed
   * (KLING_COMMERCIAL_TERMS_CONFIRMED exactly "true"; until then Kling clips
   * are for video testers only), and the retention rules
   * (MEDIA_RETENTION_UNAPPROVED_DAYS / MEDIA_RETENTION_APPROVED_DAYS: on or
   * off and the days — nothing is deleted while both are off, the default).
   */
  media: {
    enabled: boolean;
    reason: MediaUnavailableReason | null;
    spendCapsConfigured: boolean;
    providers: "none" | "configured";
    imageProvider: MediaImageProviderKind;
    videoProvider: MediaVideoProviderKind;
    klingTermsConfirmed: boolean;
    retention: { enabled: boolean; unapprovedDays: number | null; approvedDays: number | null };
  };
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

function expectBillingLiveStatus(): ConfigStatus["expectBillingLive"] {
  const value = getExpectBillingLive();
  return value === null ? "unset" : value === "invalid" ? "invalid" : value ? "true" : "false";
}

function mediaStatus(): ConfigStatus["media"] {
  const media = getMediaConfig();
  return {
    enabled: media.enabled,
    reason: media.reason ?? null,
    spendCapsConfigured: media.spendCaps !== null,
    providers: media.providers.image || media.providers.video ? "configured" : "none",
    imageProvider: getMediaImageProviderKind(),
    videoProvider: getMediaVideoProviderKind(),
    klingTermsConfirmed: isKlingTermsConfirmed(),
    retention: retentionStatus(),
  };
}

function retentionStatus(): ConfigStatus["media"]["retention"] {
  const { unapprovedDays, approvedDays } = getMediaRetention();
  return { enabled: unapprovedDays !== null || approvedDays !== null, unapprovedDays, approvedDays };
}

export function getConfigStatus(): ConfigStatus {
  const ai = probe(() => getAIConfig(), null);
  return {
    nodeEnv: process.env.NODE_ENV ?? "unset",
    vercelEnv: process.env.VERCEL_ENV?.trim() || "unset",
    supabasePublicConfig: probe(() => getSupabaseConfig() !== null, false),
    serviceRoleKey: probe(() => getServiceRoleKey() !== null, false),
    billingConfigured: probe(() => isBillingConfigured(), false),
    stripeKeyMode: probe(() => getStripeKeyMode() ?? "none", "none"),
    stripeExpectedMode: probe(() => getExpectedStripeMode() ?? "unset", "invalid"),
    stripeExpectedModeSource: probe(() => getExpectedStripeModeSource(), "none"),
    stripeModeOk: probe(() => getStripeModeProblem() === null, false),
    webhookSecret: probe(() => getWebhookSecret() !== null, false),
    purchasablePlans: probe(() => purchasablePlanKeys().length, 0),
    expectBillingLive: probe(expectBillingLiveStatus, "invalid"),
    aiConfigured: ai !== null,
    aiModel: ai?.model ?? null,
    appUrlPublicHttps: probe(() => getPublicAppUrl() !== null, false),
    requirePublicAppUrl: parseRequirePublicAppUrl(process.env.REQUIRE_PUBLIC_APP_URL),
    cronSecret: probe(() => getCronSecret() !== null, false),
    rateLimitSalt: isSet("RATE_LIMIT_SALT"),
    anthropicEnvOverrides: FORBIDDEN_ANTHROPIC_ENV.filter((name) => isSet(name)),
    media: probe(mediaStatus, {
      enabled: false,
      reason: "disabled",
      spendCapsConfigured: false,
      providers: "none",
      imageProvider: "none",
      videoProvider: "none",
      klingTermsConfirmed: false,
      retention: probe(retentionStatus, { enabled: false, unapprovedDays: null, approvedDays: null }),
    }),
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
