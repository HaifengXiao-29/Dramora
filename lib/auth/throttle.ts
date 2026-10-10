import "server-only";

import { isIPv4, isIPv6 } from "node:net";

import { headers } from "next/headers";

import { RATE_LIMIT_CHECK_DEADLINE_MS, withDeadline } from "@/lib/auth/deadline";
import { logger } from "@/lib/logger";
import { clientAddress, consumeRateLimit, hashSubject } from "@/lib/rate-limit";

/**
 * App-level throttles in front of Supabase Auth (sign in, sign up, password
 * reset requests, auth email links and session refreshes). Every Supabase
 * Auth call runs on this server, so Supabase's own per-IP limits count the
 * server's IP, shared by all users; these count the actual client. Each is
 * consumed BEFORE Supabase is called, counts every attempt (successful or
 * not), and stores only salted hashes (lib/rate-limit). Limits:
 * lib/config/rate-limits.ts.
 *
 * - Client: the address the hosting proxy reports (first x-forwarded-for
 *   entry; Vercel overwrites that header, so it can't be spoofed there). An
 *   IPv6 client counts per /64, the block one subscriber usually gets. When
 *   no address is known, per-client limits are skipped rather than shared by
 *   everyone.
 * - Sign-in and reset emails count per client AND per client+email: one
 *   client can't try many passwords for an address or flood it with reset
 *   emails, and nobody else can lock that address out or hold back its
 *   owner's reset emails.
 * - The limiter fails open (a limiter outage must not lock users out).
 */

/** Sign in: false when this client (or this client for this email) has used up its attempts. */
export async function allowLoginAttempt(email: string): Promise<boolean> {
  const client = await requestClientKey();
  if (client && !(await consumeRateLimit("loginPerClient", hashSubject("client", client)))) return false;
  return consumeRateLimit("loginPerEmail", clientEmailSubject(client, email));
}

/** Sign up: false when this client has used up its sign-ups. */
export async function allowSignupAttempt(): Promise<boolean> {
  const client = await requestClientKey();
  if (!client) return true;
  return consumeRateLimit("signupPerClient", hashSubject("client", client));
}

export type ResetRequestThrottle = "allowed" | "client_limited" | "email_limited";

/**
 * Password reset request. "client_limited" may be shown (it doesn't depend
 * on the address); "email_limited" must be answered exactly like a sent
 * email, or the form would reveal which addresses are being reset. The
 * per-address budget is this client's own: another client's requests for
 * the same address never use it up.
 */
export async function checkResetRequest(email: string): Promise<ResetRequestThrottle> {
  const client = await requestClientKey();
  if (client && !(await consumeRateLimit("resetPerClient", hashSubject("client", client)))) return "client_limited";
  if (!(await consumeRateLimit("resetPerEmail", clientEmailSubject(client, email)))) return "email_limited";
  return "allowed";
}

/**
 * /auth/callback, before a link's code or token hash is sent to Supabase:
 * false when this client has used up its link checks. Not about any one
 * address, so the caller may answer it like any unusable link.
 */
export async function allowCallbackAttempt(): Promise<boolean> {
  const client = await requestClientKey();
  if (!client) return true;
  return consumeRateLimit("callbackPerClient", hashSubject("client", client));
}

/**
 * The request proxy, before Supabase is asked to refresh a session cookie
 * that is about to expire: false when this client has used up its
 * refreshes. Takes the request's headers (the proxy has no `headers()`).
 * Bounded by RATE_LIMIT_CHECK_DEADLINE_MS: a limiter that doesn't answer in
 * time fails open (logged like any limiter outage), so the proxy still has
 * time to verify the session.
 */
export async function allowSessionRefresh(requestHeaders: Headers): Promise<boolean> {
  const client = clientKeyFrom(requestHeaders);
  if (!client) return true;
  const result = await withDeadline(
    () => consumeRateLimit("sessionRefreshPerClient", hashSubject("client", client)),
    RATE_LIMIT_CHECK_DEADLINE_MS,
  );
  if (result.timedOut) {
    logger.error("rate_limit.unavailable", {
      limit: "sessionRefreshPerClient",
      reason: "timeout",
      timeoutMs: RATE_LIMIT_CHECK_DEADLINE_MS,
    });
    return true;
  }
  return result.value;
}

/** The subject of a per client+email limit (an unknown client counts as one client, "unknown"). */
function clientEmailSubject(client: string | null, email: string): string {
  return `${hashSubject("client", client ?? "unknown")}:${hashSubject("email", email)}`;
}

async function requestClientKey(): Promise<string | null> {
  let requestHeaders: Headers;
  try {
    requestHeaders = await headers();
  } catch (error) {
    // Outside a request (never in a server action): count no client.
    logger.warn("auth.client_address_unavailable", { error });
    return null;
  }
  return clientKeyFrom(requestHeaders);
}

function clientKeyFrom(requestHeaders: Headers): string | null {
  const key = clientRateLimitKey(clientAddress(requestHeaders));
  if (!key) logger.warn("auth.client_address_unknown");
  return key;
}

/**
 * The rate-limit key for a client address: IPv4 as is (also when IPv6-mapped
 * or given with a port), IPv6 as its /64 prefix, anything else verbatim
 * (bounded). Null when there is no address.
 */
export function clientRateLimitKey(address: string): string | null {
  let value = address.trim().toLowerCase();
  if (!value || value === "unknown") return null;

  // "[v6]:port", "[v6]", "v4:port", "v6%zone".
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracketed) value = bracketed[1];
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(value);
  if (withPort) value = withPort[1];
  value = value.replace(/%.*$/, "");

  if (isIPv4(value)) return value;
  if (isIPv6(value)) {
    const groups = ipv6Groups(value);
    const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
    if (mapped) {
      return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".");
    }
    return `${groups
      .slice(0, 4)
      .map((group) => group.toString(16))
      .join(":")}::/64`;
  }
  return value.slice(0, 128);
}

/** The eight 16-bit groups of a valid IPv6 address (`isIPv6` checked first). */
function ipv6Groups(address: string): number[] {
  let text = address;
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length > 1 ? 8 - head.length - tail.length : 0;
  return [...head, ...Array<string>(fill).fill("0"), ...tail].map((group) => Number.parseInt(group, 16));
}
