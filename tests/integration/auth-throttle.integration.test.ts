/**
 * Auth throttles (lib/auth/throttle.ts) against a running Supabase stack:
 * the real limiter (lib/rate-limit → consume_rate_limit) with the limits in
 * lib/config/rate-limits.ts. Each run uses fresh random client addresses and
 * emails, and deletes its counters afterwards.
 *
 * Run with: npm run test:integration   (reads .env.local; local URLs only)
 */
import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ address: "" }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": client.address }),
}));

import {
  allowCallbackAttempt,
  allowLoginAttempt,
  allowSessionRefresh,
  allowSignupAttempt,
  checkResetRequest,
  clientRateLimitKey,
} from "@/lib/auth/throttle";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { hashSubject } from "@/lib/rate-limit";
import type { Database } from "@/types/database";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function isLocalUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const { hostname } = new URL(value);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

const runnable = Boolean(url && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY && serviceKey) && isLocalUrl(url);

/** A random documentation-range (2001:db8::/32) client; each /64 is its own client. */
const randomAddress = () => `2001:db8:${randomBytes(2).toString("hex")}:${randomBytes(2).toString("hex")}::1`;

describe.skipIf(!runnable)("auth throttles (local Supabase)", () => {
  const subjects = new Set<string>();
  const clientSubject = () => hashSubject("client", clientRateLimitKey(client.address) ?? "unknown");

  /** Switches to a fresh client and remembers every counter it may write, for cleanup. */
  function newClient(...emails: string[]) {
    client.address = randomAddress();
    subjects.add(clientSubject());
    for (const email of emails) {
      subjects.add(hashSubject("email", email));
      subjects.add(`${clientSubject()}:${hashSubject("email", email)}`);
    }
  }

  afterAll(async () => {
    if (!runnable || subjects.size === 0) return;
    const admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false } });
    const { error } = await admin.from("rate_limit_counters").delete().in("subject", [...subjects]);
    expect(error).toBeNull();
  });

  it("refuses sign-ups from one client after the limit, but not from another", async () => {
    newClient();
    const { limit } = RATE_LIMITS.signupPerClient;
    const results: boolean[] = [];
    for (let attempt = 0; attempt <= limit; attempt += 1) results.push(await allowSignupAttempt());
    expect(results.slice(0, limit).every(Boolean)).toBe(true);
    expect(results[limit]).toBe(false);

    // Another interface id in the same /64 is the same client.
    client.address = client.address.replace(/::1$/, "::2");
    expect(await allowSignupAttempt()).toBe(false);

    newClient();
    expect(await allowSignupAttempt()).toBe(true);
  });

  it("limits sign-in attempts per client and email", async () => {
    const email = `throttle-${randomUUID()}@example.com`;
    const other = `other-${randomUUID()}@example.com`;
    newClient(email, other);
    const { limit } = RATE_LIMITS.loginPerEmail;
    const results: boolean[] = [];
    for (let attempt = 0; attempt <= limit; attempt += 1) results.push(await allowLoginAttempt(email));
    expect(results.slice(0, limit).every(Boolean)).toBe(true);
    expect(results[limit]).toBe(false);

    // Another address from this client, and this address from another client, still work.
    expect(await allowLoginAttempt(other)).toBe(true);
    newClient(email);
    expect(await allowLoginAttempt(email)).toBe(true);
  });

  it("holds back reset emails per client and address, never another client's", async () => {
    const email = `reset-${randomUUID()}@example.com`;
    const other = `reset-other-${randomUUID()}@example.com`;
    newClient(email, other);
    const { limit } = RATE_LIMITS.resetPerEmail;
    const results: string[] = [];
    for (let attempt = 0; attempt <= limit; attempt += 1) results.push(await checkResetRequest(email));
    expect(results.slice(0, limit)).toEqual(Array(limit).fill("allowed"));
    expect(results[limit]).toBe("email_limited");

    // Another address from this client still works, and so does the owner from
    // their own client: someone else's requests can't hold back their email.
    expect(await checkResetRequest(other)).toBe("allowed");
    newClient(email);
    expect(await checkResetRequest(email)).toBe("allowed");
  });

  it("refuses auth links from one client after the limit, but not from another", async () => {
    newClient();
    const { limit } = RATE_LIMITS.callbackPerClient;
    const results: boolean[] = [];
    for (let attempt = 0; attempt <= limit; attempt += 1) results.push(await allowCallbackAttempt());
    expect(results.slice(0, limit).every(Boolean)).toBe(true);
    expect(results[limit]).toBe(false);

    newClient();
    expect(await allowCallbackAttempt()).toBe(true);
  });

  it("refuses session refreshes from one client after the limit, but not from another", async () => {
    newClient();
    const requestHeaders = () => new Headers({ "x-forwarded-for": client.address });
    const { limit } = RATE_LIMITS.sessionRefreshPerClient;
    const results: boolean[] = [];
    for (let attempt = 0; attempt <= limit; attempt += 1) results.push(await allowSessionRefresh(requestHeaders()));
    expect(results.slice(0, limit).every(Boolean)).toBe(true);
    expect(results[limit]).toBe(false);

    newClient();
    expect(await allowSessionRefresh(requestHeaders())).toBe(true);
  });
});
