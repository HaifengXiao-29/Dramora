import "server-only";

import { createHash } from "node:crypto";

import { RATE_LIMITS, type RateLimitName } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Server-side rate limiting on the rate_limit_counters table (service role).
 *
 * - Subjects are user ids, or salted hashes of a client address / email
 *   (`hashSubject`) — raw IPs and emails are never stored. Counters are pruned
 *   after two days (prune_rate_limits, run by the maintenance sweep).
 * - Fails OPEN: if the database can't be reached the request is allowed and
 *   the failure is logged — a limiter outage must not lock users out (the
 *   paid paths are still bounded by credits and the one-run-at-a-time rules).
 * - consumeRateLimitStrict / isRateLimitedStrict are the fail-CLOSED variants
 *   for a caller that must refuse when the limit can't be checked (the media
 *   quota, lib/media/quota.ts — review item R-7): the same counters and log
 *   lines (rate_limit.unavailable with failClosed: true), but an unreachable
 *   limiter or an answer that isn't one throws RateLimitUnavailableError
 *   instead of allowing the request. consumeRateLimit and isRateLimited stay
 *   fail-open; every other caller uses them.
 */

const SUBJECT_PREFIX: Record<string, string> = { user: "u:", client: "c:", email: "e:" };

/** A stable, non-reversible subject for a client address or an email (normalized). */
export function hashSubject(kind: "client" | "email", value: string): string {
  const salt = process.env.RATE_LIMIT_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || "dramora-rate-limits";
  const normalized = kind === "email" ? value.trim().toLowerCase() : value.trim();
  const digest = createHash("sha256").update(`${salt}\u0000${kind}\u0000${normalized}`).digest("hex").slice(0, 40);
  return `${SUBJECT_PREFIX[kind]}${digest}`;
}

export function userSubject(userId: string): string {
  return `${SUBJECT_PREFIX.user}${userId}`;
}

/**
 * The client's address as the hosting proxy reports it (Vercel sets
 * x-forwarded-for / x-real-ip; the first x-forwarded-for entry is the client).
 * Only ever used hashed, as a rate-limit subject.
 */
export function clientAddress(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

function bucketName(name: RateLimitName): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/** Counts one use (or `cost`) if the limit allows it. True = allowed. */
export async function consumeRateLimit(name: RateLimitName, subject: string, cost = 1): Promise<boolean> {
  const { limit, windowSeconds } = RATE_LIMITS[name];
  try {
    const { data, error } = await createAdminClient().rpc("consume_rate_limit", {
      p_bucket: bucketName(name),
      p_subject: subject,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_cost: cost,
    });
    if (error) throw error;
    if (data === false) logger.warn("rate_limit.exceeded", { limit: name });
    return data !== false;
  } catch (error) {
    logger.error("rate_limit.unavailable", { limit: name, error });
    return true;
  }
}

/** Whether the subject has used up the limit in the current window (nothing counted). */
export async function isRateLimited(name: RateLimitName, subject: string): Promise<boolean> {
  const { limit, windowSeconds } = RATE_LIMITS[name];
  try {
    const { data, error } = await createAdminClient().rpc("rate_limit_used", {
      p_bucket: bucketName(name),
      p_subject: subject,
      p_window_seconds: windowSeconds,
    });
    if (error) throw error;
    return (data ?? 0) >= limit;
  } catch (error) {
    logger.error("rate_limit.unavailable", { limit: name, error });
    return false;
  }
}

/** A strict limiter check couldn't be answered (the caller refuses: fail closed). */
export class RateLimitUnavailableError extends Error {
  readonly limit: RateLimitName;

  constructor(limit: RateLimitName, options?: { cause?: unknown }) {
    super(`rate limit ${limit} unavailable`, options);
    this.name = "RateLimitUnavailableError";
    this.limit = limit;
  }
}

function unavailable(name: RateLimitName, fields: { error?: unknown; reason?: string }): RateLimitUnavailableError {
  logger.error("rate_limit.unavailable", { limit: name, failClosed: true, ...fields });
  return new RateLimitUnavailableError(name, fields.error === undefined ? undefined : { cause: fields.error });
}

/**
 * consumeRateLimit, failing CLOSED: true = counted, false = the limit is used
 * up (nothing counted); throws RateLimitUnavailableError when the limiter
 * can't be reached or answers anything but a boolean.
 */
export async function consumeRateLimitStrict(name: RateLimitName, subject: string, cost = 1): Promise<boolean> {
  const { limit, windowSeconds } = RATE_LIMITS[name];
  let data: unknown;
  try {
    const answer = await createAdminClient().rpc("consume_rate_limit", {
      p_bucket: bucketName(name),
      p_subject: subject,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_cost: cost,
    });
    if (answer.error) throw answer.error;
    data = answer.data;
  } catch (error) {
    throw unavailable(name, { error });
  }
  if (typeof data !== "boolean") throw unavailable(name, { reason: "invalid_answer" });
  if (!data) logger.warn("rate_limit.exceeded", { limit: name });
  return data;
}

/**
 * isRateLimited, failing CLOSED: whether the window's uses reached the limit;
 * throws RateLimitUnavailableError when the limiter can't be reached or
 * answers anything but a non-negative whole number.
 */
export async function isRateLimitedStrict(name: RateLimitName, subject: string): Promise<boolean> {
  const { limit, windowSeconds } = RATE_LIMITS[name];
  let data: unknown;
  try {
    const answer = await createAdminClient().rpc("rate_limit_used", {
      p_bucket: bucketName(name),
      p_subject: subject,
      p_window_seconds: windowSeconds,
    });
    if (answer.error) throw answer.error;
    data = answer.data;
  } catch (error) {
    throw unavailable(name, { error });
  }
  if (typeof data !== "number" || !Number.isSafeInteger(data) || data < 0) throw unavailable(name, { reason: "invalid_answer" });
  return data >= limit;
}

/** Deletes old windows; returns how many rows went. For the maintenance sweep. */
export async function pruneRateLimits(): Promise<number> {
  const { data, error } = await createAdminClient().rpc("prune_rate_limits");
  if (error) throw error;
  return data ?? 0;
}
