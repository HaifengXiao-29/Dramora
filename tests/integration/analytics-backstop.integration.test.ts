/**
 * The per-user analytics backstop against a running Supabase stack
 * (`npx supabase start`): track() stores a user's events only while the
 * user's daily analytics_events limit (RATE_LIMITS.analyticsEvents, counted by
 * the real consume_rate_limit) allows it; other users are unaffected.
 *
 * Run with: npm run test:integration   (reads .env.local)
 * Creates throwaway users and deletes them (and their counters) afterwards.
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { track } from "@/lib/analytics";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import type { Database } from "@/types/database";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

const runnable = Boolean(url && anonKey && serviceKey) && (isLocalUrl(url) || process.env.ALLOW_REMOTE_INTEGRATION === "1");

describe.skipIf(!runnable)("analytics backstop integration (local Supabase)", () => {
  let admin: SupabaseClient<Database>;
  const users: string[] = [];
  const { limit, windowSeconds } = RATE_LIMITS.analyticsEvents;

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  });

  afterAll(async () => {
    if (users.length > 0) {
      await admin
        .from("rate_limit_counters")
        .delete()
        .in(
          "subject",
          users.map((id) => `u:${id}`),
        );
    }
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  async function createUser(): Promise<string> {
    const { data, error } = await admin.auth.admin.createUser({
      email: `analytics-backstop-${randomUUID()}@integration.test`,
      password: randomUUID(),
      email_confirm: true,
    });
    if (error || !data.user) throw error;
    users.push(data.user.id);
    return data.user.id;
  }

  async function storedEvents(userId: string): Promise<number> {
    const { count, error } = await admin
      .from("analytics_events")
      .select("event", { count: "exact", head: true })
      .eq("user_id", userId);
    if (error) throw error;
    return count ?? 0;
  }

  it("stores a user's events up to the daily limit, then drops them; other users are unaffected", async () => {
    const heavy = await createUser();
    const other = await createUser();

    // Use all but one of the heavy user's events for today, as the database counts them.
    const { data: seeded, error } = await admin.rpc("consume_rate_limit", {
      p_bucket: "analytics_events",
      p_subject: `u:${heavy}`,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_cost: limit - 1,
    });
    expect(error).toBeNull();
    expect(seeded).toBe(true);

    await track("project_created", { userId: heavy }); // the limit-th event: stored
    await expect(track("project_created", { userId: heavy })).resolves.toBeUndefined(); // past it: dropped
    await track("project_created", { userId: other });

    expect(await storedEvents(heavy)).toBe(1);
    expect(await storedEvents(other)).toBe(1);
  });
});
