import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Authorization for scheduled jobs (app/api/cron/*). Vercel Cron sends
 * `Authorization: Bearer <CRON_SECRET>` when the CRON_SECRET environment
 * variable is set on the project; nothing else is accepted (no query
 * parameters, no session, no user-agent checks).
 */

/** Shorter secrets are treated as not configured (Vercel recommends ≥ 16 random characters). */
export const MIN_CRON_SECRET_LENGTH = 16;

/**
 * CRON_SECRET (server-only), or null when unset, too short or containing
 * whitespace (it could never match a `Bearer <token>` header).
 */
export function getCronSecret(): string | null {
  const secret = process.env.CRON_SECRET?.trim();
  return secret && secret.length >= MIN_CRON_SECRET_LENGTH && !/\s/.test(secret) ? secret : null;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * True only for exactly `Bearer <secret>`. Compares fixed-length digests in
 * constant time, so neither the secret's content nor its length leaks
 * through timing.
 */
export function isAuthorizedCronRequest(authorization: string | null, secret: string): boolean {
  if (!authorization || !secret) return false;
  const match = /^Bearer ([^\s]+)$/.exec(authorization);
  const presented = match?.[1] ?? "";
  // Always compare (even for a malformed header) so timing doesn't reveal the format check.
  const equal = timingSafeEqual(digest(presented), digest(secret));
  return Boolean(match) && equal;
}
