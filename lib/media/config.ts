import "server-only";

import { getPublicAppUrl } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isUsableWebhookSecret } from "@/lib/media/callbacks";
import { createGeminiImageProvider, type GeminiThinkingLevel } from "@/lib/media/providers/gemini";
import { KLING_MAX_API_KEY_CHARS, KLING_PROVIDER_NAME, createKlingVideoProvider } from "@/lib/media/providers/kling";
import { createSimulatedImageProvider } from "@/lib/media/providers/simulated-image";
import { createSimulatedVideoProvider } from "@/lib/media/providers/simulated-video";
import type { ImageProvider, MediaProviders, VideoProvider } from "@/lib/media/providers/types";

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
 *   GEMINI_API_KEY                  the image provider's key (SECRET; read only
 *                                   here): set → the Gemini adapter is wired in
 *   KLING_API_KEY                   the video provider's key (SECRET; read only
 *                                   here; printable ASCII, no whitespace, ≤ 512)
 *   KLING_RESULT_HOSTS              comma-separated host names Kling's result
 *                                   URLs may be fetched from; the Kling adapter
 *                                   is wired in only with a valid key AND a
 *                                   valid, non-empty list (fail closed)
 *   KLING_WEBHOOK_SECRET            optional (SECRET): Kling's "whsec_…" callback
 *                                   signing secret; with it AND a public https
 *                                   NEXT_PUBLIC_APP_URL, tasks call back to
 *                                   /api/media/callback/kling (else polling only)
 *   KLING_CONCURRENCY               concurrent Kling tasks (1–20, default 1; ≤ the
 *                                   account's package limit: trial 5, packages 20)
 *   KLING_COMMERCIAL_TERMS_CONFIRMED  exactly "true" once Kling's commercial-use
 *                                   terms are confirmed in writing; until then
 *                                   Kling clips are for video testers only
 *                                   (isKlingTermsConfirmed; anything else → not
 *                                   confirmed, and a value that isn't empty is logged)
 *   MEDIA_DEV_SIMULATED             "true" wires the local image AND video
 *                                   simulators instead, but only on a developer
 *                                   machine (see below); set where they can't run
 *                                   → no provider at all
 *   MEDIA_RETENTION_UNAPPROVED_DAYS / MEDIA_RETENTION_APPROVED_DAYS
 *                                   retention (getMediaRetention): off unless set
 *                                   (7–3650 days; a Product Owner decision)
 *
 * Media is available only when it is enabled, all four caps are valid and a
 * provider is wired in. getMediaProviders() builds the providers from these
 * settings: the local simulators (exact gate in simulatedGate()), else
 * Gemini when GEMINI_API_KEY is set and Kling when KLING_API_KEY and
 * KLING_RESULT_HOSTS are valid, else none — except that a MEDIA_DEV_SIMULATED
 * the simulators can't honour (their gate fails, or a value other than
 * "true" / "false") wires no provider at all: asking for the simulators never
 * falls through to paid Gemini or Kling calls. The providers are dependencies
 * of the media service, not settings a request can pick: tests pass fakes
 * (tests/support/fake-media.ts) through `getMediaConfig({ providers })`, and
 * no environment variable can select a fake provider.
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
  /** The wired providers (getMediaProviders, or injected), with their callback secrets and result hosts. */
  providers: MediaProviders;
};

/** Largest accepted spending cap, in US dollars (a typo guard, not a business limit). */
export const MAX_SPEND_CAP_USD = 100_000;

const MICROS_PER_USD = 1_000_000;

/** Concurrent tasks for a video provider wired in without a slot count: the safe minimum. */
export const DEFAULT_VIDEO_PROVIDER_SLOTS = 1;
/** Largest accepted slot count (the video provider's account limit is 5–20). */
export const MAX_VIDEO_PROVIDER_SLOTS = 100;

/** No providers: what the app runs with when no adapter is configured. */
export const NO_MEDIA_PROVIDERS: MediaProviders = Object.freeze({
  image: null,
  video: null,
  callbackSecrets: Object.freeze({}),
  resultHosts: Object.freeze({}),
});

/**
 * The Gemini image adapter's server settings (spec §8; provisional defaults
 * recorded in the decision record): the API host (the adapter appends
 * /v1beta/interactions), the cheapest thinking level (thinking can't be turned
 * off) and the token allowances its spend estimate assumes until staging
 * measures them.
 */
export const GEMINI_IMAGE_CONFIG = Object.freeze({
  baseUrl: "https://generativelanguage.googleapis.com",
  thinkingLevel: "minimal" satisfies GeminiThinkingLevel,
  textTokensAllowance: 2_000,
  thoughtTokensAllowance: 4_000,
});

/** Which image provider the app runs with (config.status, the media page's banner). */
export type MediaImageProviderKind = "none" | "gemini" | "simulated";

/** Which video provider the app runs with (config.status, the media page's banner and video gate). */
export type MediaVideoProviderKind = "none" | "kling" | "simulated";

/** Concurrent Kling tasks: KLING_CONCURRENCY within these bounds (the account's package allows 5 or 20). */
export const KLING_CONCURRENCY_DEFAULT = DEFAULT_VIDEO_PROVIDER_SLOTS;
export const KLING_CONCURRENCY_MAX = 20;

/** Where Kling's task callbacks are sent, under the public app URL. */
export const KLING_CALLBACK_PATH = `/api/media/callback/${KLING_PROVIDER_NAME}`;

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/** A plausible API key: printable ASCII without whitespace, at least 20 characters (Google's are 39). */
const GEMINI_KEY = /^[\x21-\x7e]{20,}$/;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** True for an http(s) URL whose host is exactly 127.0.0.1, localhost or [::1]. */
export function isLoopbackUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** The simulator gate's failed conditions, by variable name (never values). */
type SimulatorGate = { requested: boolean; invalidFlag: boolean; failed: string[] };

/**
 * The local simulators (image and video) may be wired in only when ALL of
 * these hold (Product Owner amendment of D-1, 2026-10-11; the video
 * simulator under the same gate, P1.3):
 *   - MEDIA_DEV_SIMULATED is "true" (trimmed, case-insensitive);
 *   - NODE_ENV is "development" — read literally, so Next.js inlines it and
 *     every `next build` / `next start` bundle ("production") can't take
 *     this branch;
 *   - VERCEL_ENV is unset or empty (no Vercel deployment, preview or
 *     `vercel dev`);
 *   - NEXT_PUBLIC_SUPABASE_URL is a loopback URL, so simulated files only
 *     ever land in a local Storage bucket.
 */
function simulatedGate(): SimulatorGate {
  const flag = env("MEDIA_DEV_SIMULATED")?.toLowerCase() ?? null;
  const requested = flag === "true";
  const failed: string[] = [];
  if (process.env.NODE_ENV !== "development") failed.push("NODE_ENV");
  if (process.env.VERCEL_ENV?.trim()) failed.push("VERCEL_ENV");
  if (!isLoopbackUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)) failed.push("NEXT_PUBLIC_SUPABASE_URL");
  return { requested, invalidFlag: flag !== null && flag !== "true" && flag !== "false", failed };
}

/** Kling's API key format isn't documented: printable ASCII without whitespace, at most 512 characters (our guard). */
const KLING_KEY = new RegExp(`^[\\x21-\\x7e]{1,${KLING_MAX_API_KEY_CHARS}}$`);

/** A DNS host name: lower-case labels of letters, digits and inner hyphens; at least two labels; not an IP literal. */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const MAX_RESULT_HOSTS = 32;

function isHostName(value: string): boolean {
  if (value.length > 253 || IPV4.test(value)) return false;
  const labels = value.split(".");
  return labels.length >= 2 && labels.every((label) => HOST_LABEL.test(label)) && !/^\d+$/.test(labels[labels.length - 1]);
}

/**
 * KLING_RESULT_HOSTS: comma-separated host names (case-insensitive; no
 * scheme, port, path or wildcard). Empty entries are ignored; any other
 * entry that isn't a host name makes the whole list invalid (fail closed).
 */
export function parseResultHosts(value: string | null): { hosts: string[] } | { hosts: null; reason: "kling_no_result_hosts" | "invalid_kling_result_hosts" } {
  const entries = (value ?? "").split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  if (entries.length === 0) return { hosts: null, reason: "kling_no_result_hosts" };
  if (entries.length > MAX_RESULT_HOSTS || !entries.every(isHostName)) return { hosts: null, reason: "invalid_kling_result_hosts" };
  return { hosts: [...new Set(entries)] };
}

/** KLING_CONCURRENCY: an integer 1–20; unset → the default; anything else → null (the default, logged). */
export function parseKlingConcurrency(value: string | null): number | null {
  if (value === null) return KLING_CONCURRENCY_DEFAULT;
  if (!/^\d{1,2}$/.test(value)) return null;
  const slots = Number(value);
  return slots >= 1 && slots <= KLING_CONCURRENCY_MAX ? slots : null;
}

/** A Standard Webhooks secret as Kling's console shows it: "whsec_" + base64 of a 16–128-byte key. */
function isKlingWebhookSecret(value: string): boolean {
  return value.startsWith("whsec_") && isUsableWebhookSecret(value);
}

type ResolvedProviders = {
  snapshot: string;
  providers: MediaProviders;
  kind: MediaImageProviderKind;
  videoKind: MediaVideoProviderKind;
  /** Concurrency slots of the wired video provider (KLING_CONCURRENCY), when configured. */
  slots: Record<string, number>;
};
let resolved: ResolvedProviders | null = null;

/** Logs once per process that the simulators are in use (and whether they shadow a Gemini / Kling key). */
let simulatorNoticeLogged = false;
let videoSimulatorNoticeLogged = false;

type KlingWiring = { video: VideoProvider; callbackSecret: string | null; resultHosts: string[]; slots: number };

/**
 * The Kling adapter, when its settings allow (spec §10.7, P1.3 contract):
 * a plausible key AND a valid, non-empty KLING_RESULT_HOSTS (no result host
 * is documented, so none is guessed: without the list every paid result
 * would be refused — fail closed instead). The callback URL is sent only
 * with a valid KLING_WEBHOOK_SECRET and a public https app URL (Kling sends
 * unsigned callbacks without a secret, which the route refuses). Whether
 * users may run Kling clips (the commercial-terms flag, video testers) is
 * decided per user by the media service, not here.
 */
function buildKling(key: string): KlingWiring | null {
  if (!KLING_KEY.test(key)) {
    warnOnce("invalid_kling_key", ["KLING_API_KEY"]);
    return null;
  }
  const hosts = parseResultHosts(env("KLING_RESULT_HOSTS"));
  if (hosts.hosts === null) {
    warnOnce(hosts.reason, ["KLING_RESULT_HOSTS"]);
    return null;
  }
  const rawSecret = env("KLING_WEBHOOK_SECRET");
  const callbackSecret = rawSecret !== null && isKlingWebhookSecret(rawSecret) ? rawSecret : null;
  if (rawSecret !== null && callbackSecret === null) warnOnce("invalid_kling_webhook_secret", ["KLING_WEBHOOK_SECRET"]);
  let callbackUrl: string | null = null;
  if (callbackSecret !== null) {
    const appUrl = getPublicAppUrl();
    if (appUrl === null) warnOnce("kling_callback_url_not_public", ["NEXT_PUBLIC_APP_URL"]);
    else callbackUrl = `${appUrl}${KLING_CALLBACK_PATH}`;
  }
  const concurrency = parseKlingConcurrency(env("KLING_CONCURRENCY"));
  if (concurrency === null) warnOnce("invalid_kling_concurrency", ["KLING_CONCURRENCY"]);
  try {
    const video = createKlingVideoProvider({ apiKey: key, fetch: (input, init) => fetch(input, init), callbackUrl });
    return { video, callbackSecret, resultHosts: hosts.hosts, slots: concurrency ?? KLING_CONCURRENCY_DEFAULT };
  } catch {
    warnOnce("invalid_kling_key", ["KLING_API_KEY"]);
    return null;
  }
}

function buildProviders(): Omit<ResolvedProviders, "snapshot"> {
  const gate = simulatedGate();
  const key = env("GEMINI_API_KEY");
  const klingKey = env("KLING_API_KEY");
  // The simulators were asked for (or the flag holds something other than true / false) but can't run here.
  const refused = gate.invalidFlag || (gate.requested && gate.failed.length > 0);
  if (gate.invalidFlag) refuseSimulatorOnce("invalid_simulated_flag", ["MEDIA_DEV_SIMULATED"], key !== null, klingKey !== null);
  if (gate.requested && gate.failed.length > 0) refuseSimulatorOnce("simulated_outside_dev", gate.failed, key !== null, klingKey !== null);

  let image: ImageProvider | null = null;
  let kind: MediaImageProviderKind = "none";
  let video: VideoProvider | null = null;
  let videoKind: MediaVideoProviderKind = "none";
  const callbackSecrets: Record<string, string> = {};
  const resultHosts: Record<string, readonly string[]> = {};
  const slots: Record<string, number> = {};
  if (gate.requested && gate.failed.length === 0) {
    image = createSimulatedImageProvider();
    kind = "simulated";
    video = createSimulatedVideoProvider();
    videoKind = "simulated";
    if (!simulatorNoticeLogged) {
      simulatorNoticeLogged = true;
      logger.warn("media.simulated_image_provider", { geminiKeyIgnored: key !== null });
    }
    if (!videoSimulatorNoticeLogged) {
      videoSimulatorNoticeLogged = true;
      logger.info("media.simulated_video_provider", { klingKeyIgnored: klingKey !== null });
    }
  } else if (refused) {
    // Fail closed: whoever set the flag wanted no real provider calls (e.g. `next start` locally, where
    // NODE_ENV is "production") — never fall through to the paid Gemini or Kling adapters. No provider at all.
  } else {
    if (key !== null) {
      if (!GEMINI_KEY.test(key)) {
        warnOnce("invalid_gemini_key", ["GEMINI_API_KEY"]);
      } else {
        try {
          image = createGeminiImageProvider({ ...GEMINI_IMAGE_CONFIG, apiKey: key, fetch: (input, init) => fetch(input, init) });
          kind = "gemini";
        } catch {
          warnOnce("invalid_gemini_key", ["GEMINI_API_KEY"]);
        }
      }
    }
    const kling = klingKey !== null ? buildKling(klingKey) : null;
    if (kling) {
      video = kling.video;
      videoKind = "kling";
      resultHosts[kling.video.name] = Object.freeze([...kling.resultHosts]);
      if (kling.callbackSecret !== null) callbackSecrets[kling.video.name] = kling.callbackSecret;
      slots[kling.video.name] = kling.slots;
    }
  }
  const providers: MediaProviders =
    image || video
      ? Object.freeze({ image, video, callbackSecrets: Object.freeze(callbackSecrets), resultHosts: Object.freeze(resultHosts) })
      : NO_MEDIA_PROVIDERS;
  return { providers, kind, videoKind, slots: Object.freeze(slots) };
}

/** Everything the provider choice depends on (kept only in memory, never logged). */
function providerSnapshot(): string {
  return JSON.stringify([
    process.env.MEDIA_DEV_SIMULATED ?? null,
    process.env.NODE_ENV ?? null,
    process.env.VERCEL_ENV ?? null,
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? null,
    process.env.NEXT_PUBLIC_APP_URL ?? null,
    process.env.GEMINI_API_KEY ?? null,
    process.env.KLING_API_KEY ?? null,
    process.env.KLING_RESULT_HOSTS ?? null,
    process.env.KLING_WEBHOOK_SECRET ?? null,
    process.env.KLING_CONCURRENCY ?? null,
  ]);
}

function resolveProviders(): ResolvedProviders {
  const snapshot = providerSnapshot();
  if (resolved?.snapshot !== snapshot) resolved = { snapshot, ...buildProviders() };
  return resolved;
}

/**
 * The providers the app runs with, built from server-only settings and
 * memoized per settings snapshot: the local simulators (only behind their
 * gate; they win over a Gemini or Kling key), else — unless
 * MEDIA_DEV_SIMULATED is set but refused (then none: fail closed) — the
 * Gemini adapter when GEMINI_API_KEY is a plausible key and the Kling adapter
 * when KLING_API_KEY is plausible and KLING_RESULT_HOSTS valid (with its
 * result hosts and, when KLING_WEBHOOK_SECRET is valid, its callback secret),
 * else none. Never returns a fake.
 */
export function getMediaProviders(): MediaProviders {
  return resolveProviders().providers;
}

/** Which image provider getMediaProviders() wires in: "simulated", "gemini" or "none". */
export function getMediaImageProviderKind(): MediaImageProviderKind {
  return resolveProviders().kind;
}

/** Which video provider getMediaProviders() wires in: "simulated", "kling" or "none". */
export function getMediaVideoProviderKind(): MediaVideoProviderKind {
  return resolveProviders().videoKind;
}

/**
 * Whether Kling's commercial-use terms are confirmed in writing (decision
 * record D-1; P1.3 safeguard 1): KLING_COMMERCIAL_TERMS_CONFIRMED is exactly
 * "true" (not trimmed, case-sensitive). Until then Kling clips are only for
 * users marked as video testers (media_access.video_tester; the media
 * service decides). Unset or empty → false; any other value → false and
 * logged once (media.config_invalid, the name only). The simulator isn't
 * Kling and needs no flag.
 */
export function isKlingTermsConfirmed(): boolean {
  const raw = process.env.KLING_COMMERCIAL_TERMS_CONFIRMED;
  if (raw === undefined || raw.trim() === "") return false;
  if (raw === "true") return true;
  warnOnce("invalid_kling_terms_flag", ["KLING_COMMERCIAL_TERMS_CONFIRMED"]);
  return false;
}

/**
 * Media retention (P1.4; decision record D-18). OFF unless the Product Owner
 * sets a number of days — no retention policy is approved yet, so nothing is
 * ever deleted by default:
 *
 *   MEDIA_RETENTION_UNAPPROVED_DAYS  files nothing points at (not an approved
 *                                    reference, keyframe or selected take),
 *                                    older than this many days
 *   MEDIA_RETENTION_APPROVED_DAYS    approved references, keyframes and
 *                                    selected takes older than this many days
 *
 * Each an integer MEDIA_RETENTION_MIN_DAYS–MEDIA_RETENTION_MAX_DAYS (plain
 * digits, trimmed); unset or empty → that rule is off; anything else → off,
 * logged once (media.config_invalid "invalid_retention_days", names only).
 * Read by the maintenance sweep's retention step (lib/media/retention.ts);
 * the database refuses cutoffs younger than 7 days as well.
 */
export const MEDIA_RETENTION_MIN_DAYS = 7;
export const MEDIA_RETENTION_MAX_DAYS = 3_650;

export type MediaRetentionConfig = {
  /** Days after which unapproved files are deleted; null = the rule is off. */
  unapprovedDays: number | null;
  /** Days after which approved files are deleted; null = the rule is off. */
  approvedDays: number | null;
};

/** A retention day count: digits only, MEDIA_RETENTION_MIN_DAYS–MAX; null when unset or empty; "invalid" otherwise. */
export function parseRetentionDays(value: string | null | undefined): number | null | "invalid" {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return null;
  if (!/^\d{1,4}$/.test(trimmed)) return "invalid";
  const days = Number(trimmed);
  return days >= MEDIA_RETENTION_MIN_DAYS && days <= MEDIA_RETENTION_MAX_DAYS ? days : "invalid";
}

/** The retention rules (both off unless configured). Never throws. */
export function getMediaRetention(): MediaRetentionConfig {
  const unapproved = parseRetentionDays(process.env.MEDIA_RETENTION_UNAPPROVED_DAYS);
  const approved = parseRetentionDays(process.env.MEDIA_RETENTION_APPROVED_DAYS);
  const invalid = [
    ...(unapproved === "invalid" ? ["MEDIA_RETENTION_UNAPPROVED_DAYS"] : []),
    ...(approved === "invalid" ? ["MEDIA_RETENTION_APPROVED_DAYS"] : []),
  ];
  if (invalid.length > 0) warnOnce("invalid_retention_days", invalid);
  return {
    unapprovedDays: unapproved === "invalid" ? null : unapproved,
    approvedDays: approved === "invalid" ? null : approved,
  };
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
type ConfigWarning =
  | "invalid_enabled"
  | "invalid_spend_caps"
  | "no_spend_caps"
  | "invalid_gemini_key"
  | "invalid_kling_key"
  | "kling_no_result_hosts"
  | "invalid_kling_result_hosts"
  | "invalid_kling_webhook_secret"
  | "kling_callback_url_not_public"
  | "invalid_kling_concurrency"
  | "invalid_kling_terms_flag"
  | "invalid_retention_days";
function warnOnce(reason: ConfigWarning, variables: string[]) {
  if (warned.has(reason)) return;
  warned.add(reason);
  logger.warn("media.config_invalid", { reason, variables });
}

/**
 * A refused simulator flag turns media generation off (no provider at all,
 * whatever GEMINI_API_KEY or KLING_API_KEY say): an error, logged once per
 * reason. Names and booleans only, never values.
 */
function refuseSimulatorOnce(
  reason: "invalid_simulated_flag" | "simulated_outside_dev",
  variables: string[],
  geminiKeyIgnored: boolean,
  klingKeyIgnored: boolean,
) {
  if (warned.has(reason)) return;
  warned.add(reason);
  // klingKeyIgnored only when a Kling key is set (the line stays as P1.2 defined it otherwise).
  logger.error("media.config_invalid", { reason, variables, geminiKeyIgnored, ...(klingKeyIgnored ? { klingKeyIgnored } : {}) });
}

/**
 * The media configuration. `providers` / `providerSlots` default to what the
 * app runs with (getMediaProviders, with KLING_CONCURRENCY's slots); the
 * media service's dependencies pass others (tests: fakes). Never throws.
 */
export function getMediaConfig(
  options: { providers?: MediaProviders; providerSlots?: Record<string, number> } = {},
): MediaConfig {
  const wired = options.providers ? null : resolveProviders();
  const providers = options.providers ?? (wired as ResolvedProviders).providers;
  const providerSlots = slotsFor(providers, options.providerSlots ?? wired?.slots);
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
