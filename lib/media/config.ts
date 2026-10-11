import "server-only";

import { logger } from "@/lib/logger";
import type { MediaProviders } from "@/lib/media/providers/types";

/**
 * Media generation configuration (M11). Server-only: spending caps, provider
 * wiring and timings never reach the browser, and clients can't choose a
 * provider, model or cost.
 *
 *   MEDIA_ENABLED                   "true" | "false" (trimmed, case-insensitive);
 *                                   unset or any other value → media off
 *   MEDIA_SPEND_USER_DAILY_USD      spending caps in decimal US dollars
 *   MEDIA_SPEND_USER_MONTHLY_USD    (> 0, ≤ MAX_SPEND_CAP_USD, at most six
 *   MEDIA_SPEND_GLOBAL_DAILY_USD     decimals); all four are required — one
 *   MEDIA_SPEND_GLOBAL_MONTHLY_USD   missing or invalid → media off (fail closed)
 *
 * Media is available only when it is enabled, all four caps are valid and a
 * provider is wired in. P1.1 ships no provider adapter (decision D-1), so
 * getMediaConfig() reports `no_provider` even with MEDIA_ENABLED=true. The
 * providers are dependencies of the media service, not settings: tests pass
 * fakes (tests/support/fake-media.ts) through `getMediaConfig({ providers })`,
 * and no environment variable can select a fake provider.
 */

/**
 * Every tunable timing of media generation (decision record D-2/D-3; defaults
 * to tune after the paid spike): the job engine, its provider and storage
 * call timeouts, and the media routes' timeouts. Nothing else defines one
 * (protocol constants, like the Standard Webhooks ± 5 min window in
 * lib/media/callbacks.ts, stay with their protocol code).
 */
export const MEDIA_TIMINGS = {
  /** A worker's lease on a job it is processing. */
  leaseSeconds: 120,
  /** A worker tick stops starting provider work after this (the route's maxDuration is 300 s). */
  workerBudgetMs: 150_000,
  /**
   * A tick finishes every job it started by this (the routes' maxDuration is
   * 300 s): a job is started only if its worst case (every call it may make
   * running into its timeout) still fits before it.
   */
  workerDeadlineMs: 280_000,
  /** Kept free in a job's worst case for the database writes around its calls. */
  workerMarginMs: 10_000,
  /** One synchronous image call is aborted after this. */
  imageCallTimeoutMs: 120_000,
  /** A video submit, status or lookup call is aborted after this (no answer → that call's own rule). */
  providerCallTimeoutMs: 30_000,
  /** Downloading one provider result. */
  resultFetchTimeoutMs: 120_000,
  /** A storage read or signed URL (an input image, a provider's first frame, removing files). */
  storageCallTimeoutMs: 30_000,
  /** Uploading one validated file (≤ 50 MiB). */
  storageUploadTimeoutMs: 60_000,
  /** Pause between the in-tick attempts to store an image result (× the attempt number; the bytes are held only in this tick). */
  saveRetryDelayMs: 1_000,
  /**
   * Storing a clip result that failed is retried on later ticks with
   * min(cap, base·2^n)·(0.5 + 0.5·random): saveMaxAttempts attempts over
   * about an hour (the provider keeps the result fetchable for days).
   */
  saveRetryBaseMs: 5 * 60_000,
  saveRetryCapMs: 40 * 60_000,
  /** A clip without a terminal provider status this long after submission is reconciled. */
  videoDeadlineMs: 75 * 60_000,
  /** Reconciliation keeps looking a task up until this long after submission, then fails as EXPIRED (refunded). */
  reconcileHorizonMs: 24 * 3_600_000,
  /** "No charge to refund" is final only for jobs claimed at least this long ago (createSettlement). */
  chargeSettledAfterMs: 10 * 60_000,
  /** Polling backoff: min(cap, base·2^n)·(0.5 + 0.5·random). */
  pollBaseMs: 20_000,
  pollCapMs: 120_000,
  /** Attempts for errors before a provider task exists, then PROVIDER_UNAVAILABLE (refunded). */
  submitMaxAttempts: 4,
  /** Attempts to store a validated result, then SAVE_FAILED (refunded). */
  saveMaxAttempts: 5,
  /** Two lookups by job id this far apart that find no task → resubmit with the same job id. */
  reconcileLookupGapMs: 60_000,
  /** A `claimed` job (never charged or never queued) older than this is settled by the sweep. */
  claimedStaleMs: 10 * 60_000,
  /** Signed storage URLs used by the server itself, and those handed to a provider (input images). */
  signedUrlServerSeconds: 300,
  signedUrlProviderSeconds: 3_600,
  /** Reading a provider callback's body (≤ 64 KiB). */
  callbackBodyReadTimeoutMs: 10_000,
  /** GET /api/media/assets/[id]: storage's first answer for a file. */
  assetStorageResponseTimeoutMs: 15_000,
} as const;

/** Why media is unavailable. */
export type MediaUnavailableReason = "disabled" | "no_spend_caps" | "invalid_spend_caps" | "no_provider";

/** Spending caps in integer micro-dollars (1 USD = 1,000,000), checked by media_reserve_spend. */
export type MediaSpendCaps = {
  userDayMicros: number;
  userMonthMicros: number;
  globalDayMicros: number;
  globalMonthMicros: number;
};

export type MediaConfig = {
  enabled: boolean;
  /** Set exactly when `enabled` is false. */
  reason?: MediaUnavailableReason;
  /** Null when any cap is missing or invalid (media is then off). */
  spendCaps: MediaSpendCaps | null;
  /** Concurrent provider tasks allowed per video provider name (media_claim_jobs p_slots). */
  providerSlots: Record<string, number>;
  /** The wired providers (none in P1.1), with their callback secrets and result hosts. */
  providers: MediaProviders;
};

/** Largest accepted spending cap, in US dollars (a typo guard, not a business limit). */
export const MAX_SPEND_CAP_USD = 100_000;

const MICROS_PER_USD = 1_000_000;

/** Concurrent tasks for a video provider wired in without a slot count: the safe minimum. */
export const DEFAULT_VIDEO_PROVIDER_SLOTS = 1;
/** Largest accepted slot count (the video provider's account limit is 5–20). */
export const MAX_VIDEO_PROVIDER_SLOTS = 100;

/** No providers: what the app runs with in P1.1. */
export const NO_MEDIA_PROVIDERS: MediaProviders = Object.freeze({
  image: null,
  video: null,
  callbackSecrets: Object.freeze({}),
  resultHosts: Object.freeze({}),
});

/**
 * The providers the app runs with. P1.1 ships no adapter, so there are none;
 * the real adapters (P1.2 image, P1.3 video) are built here from their own
 * server-only settings. Never returns a fake.
 */
export function getMediaProviders(): MediaProviders {
  return NO_MEDIA_PROVIDERS;
}

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/** "true" / "false" (case-insensitive), null when unset, "invalid" for anything else (media stays off). */
export function parseMediaEnabled(value: string | null): boolean | null | "invalid" {
  if (value === null) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return normalized === "" ? null : "invalid";
}

/** Plain decimal dollars only: no sign, exponent, hex, separators or more than six decimals. */
const USD = /^(\d{1,6})(?:\.(\d{1,6}))?$/;

/**
 * Decimal US dollars → integer micro-dollars, or null unless the value is a
 * plain decimal > 0 and ≤ MAX_SPEND_CAP_USD. Parsed digit by digit, so no
 * floating-point rounding (e.g. "0.000001" → 1, "20" → 20,000,000).
 */
export function parseUsdMicros(value: string): number | null {
  const match = USD.exec(value.trim());
  if (!match) return null;
  const micros = Number(match[1]) * MICROS_PER_USD + Number((match[2] ?? "").padEnd(6, "0"));
  return micros > 0 && micros <= MAX_SPEND_CAP_USD * MICROS_PER_USD ? micros : null;
}

type CapsResult =
  | { caps: MediaSpendCaps }
  | { caps: null; reason: "no_spend_caps" | "invalid_spend_caps"; variables: string[] };

function readSpendCaps(): CapsResult {
  const raw = {
    userDayMicros: ["MEDIA_SPEND_USER_DAILY_USD", env("MEDIA_SPEND_USER_DAILY_USD")],
    userMonthMicros: ["MEDIA_SPEND_USER_MONTHLY_USD", env("MEDIA_SPEND_USER_MONTHLY_USD")],
    globalDayMicros: ["MEDIA_SPEND_GLOBAL_DAILY_USD", env("MEDIA_SPEND_GLOBAL_DAILY_USD")],
    globalMonthMicros: ["MEDIA_SPEND_GLOBAL_MONTHLY_USD", env("MEDIA_SPEND_GLOBAL_MONTHLY_USD")],
  } as const satisfies Record<keyof MediaSpendCaps, readonly [string, string | null]>;

  const caps: Partial<MediaSpendCaps> = {};
  const invalid: string[] = [];
  const missing: string[] = [];
  for (const [key, [name, value]] of Object.entries(raw) as [keyof MediaSpendCaps, readonly [string, string | null]][]) {
    if (value === null) {
      missing.push(name);
      continue;
    }
    const micros = parseUsdMicros(value);
    if (micros === null) invalid.push(name);
    else caps[key] = micros;
  }
  if (invalid.length > 0) return { caps: null, reason: "invalid_spend_caps", variables: invalid };
  if (missing.length > 0) return { caps: null, reason: "no_spend_caps", variables: missing };
  return { caps: caps as MediaSpendCaps };
}

/** Slot counts for the wired video provider: a valid injected count, else the safe default. */
function slotsFor(providers: MediaProviders, slots: Record<string, number> | undefined): Record<string, number> {
  const video = providers.video;
  if (!video) return {};
  const given = slots && Object.hasOwn(slots, video.name) ? slots[video.name] : undefined;
  const valid = Number.isInteger(given) && (given as number) >= 1 && (given as number) <= MAX_VIDEO_PROVIDER_SLOTS;
  return { [video.name]: valid ? (given as number) : DEFAULT_VIDEO_PROVIDER_SLOTS };
}

/** Warn once per kind of rejected setting (getMediaConfig runs on every request). Names only, never values. */
const warned = new Set<string>();
function warnOnce(reason: "invalid_enabled" | "invalid_spend_caps" | "no_spend_caps", variables: string[]) {
  if (warned.has(reason)) return;
  warned.add(reason);
  logger.warn("media.config_invalid", { reason, variables });
}

/**
 * The media configuration. `providers` / `providerSlots` default to what the
 * app ships (getMediaProviders: none in P1.1); the media service's
 * dependencies pass others (tests: fakes). Never throws.
 */
export function getMediaConfig(
  options: { providers?: MediaProviders; providerSlots?: Record<string, number> } = {},
): MediaConfig {
  const providers = options.providers ?? getMediaProviders();
  const providerSlots = slotsFor(providers, options.providerSlots);
  const enabledSetting = parseMediaEnabled(env("MEDIA_ENABLED"));
  const capsResult = readSpendCaps();
  const spendCaps = capsResult.caps;

  if (enabledSetting === "invalid") warnOnce("invalid_enabled", ["MEDIA_ENABLED"]);
  if (capsResult.caps === null && capsResult.reason === "invalid_spend_caps") {
    warnOnce("invalid_spend_caps", capsResult.variables);
  }

  const off = (reason: MediaUnavailableReason): MediaConfig => ({ enabled: false, reason, spendCaps, providerSlots, providers });

  if (enabledSetting !== true) return off("disabled");
  if (capsResult.caps === null) {
    // Enabled without caps: an operator mistake worth a warning (unset caps alone are just "off").
    if (capsResult.reason === "no_spend_caps") warnOnce("no_spend_caps", capsResult.variables);
    return off(capsResult.reason);
  }
  if (!providers.image && !providers.video) return off("no_provider");
  return { enabled: true, spendCaps, providerSlots, providers };
}
