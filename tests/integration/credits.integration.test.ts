/**
 * Credit service integration tests against a running Supabase stack
 * (`npx supabase start`). Exercises the real service → PostgREST → Postgres
 * path, including concurrency and RLS from a signed-in user's session.
 *
 * Run with: npm run test:integration   (reads .env.local)
 * Creates throwaway users and deletes them afterwards. Refuses to run against
 * a non-local Supabase URL unless ALLOW_REMOTE_INTEGRATION=1 is set, because
 * it uses the service-role key to create and delete users.
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { CreditError } from "@/lib/credits/errors";
import {
  deductCredits,
  getBalance,
  getTransactions,
  grantCredits,
  initializeCredits,
  refundCredits,
} from "@/lib/credits/service";
import type { Database } from "@/types/database";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anonKey && serviceKey);

function isLocalUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const { hostname } = new URL(value);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

const runnable = configured && (isLocalUrl(url) || process.env.ALLOW_REMOTE_INTEGRATION === "1");

type TestUser = { id: string; email: string; password: string };

describe.skipIf(!runnable)("credits integration (local Supabase)", () => {
  // Created in beforeAll so a skipped suite never touches the environment.
  let admin: SupabaseClient<Database>;
  const created: TestUser[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });

  async function createUser(): Promise<TestUser> {
    const email = `credits-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    const user = { id: data.user.id, email, password };
    created.push(user);
    return user;
  }

  async function signedInClient(user: TestUser): Promise<SupabaseClient<Database>> {
    const client = createClient<Database>(url!, anonKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw error;
    return client;
  }

  async function balanceOf(userId: string) {
    return (await getBalance(userId))?.balance;
  }

  afterAll(async () => {
    for (const user of created) await admin.auth.admin.deleteUser(user.id);
  });

  it("initializes signup credits exactly once under 10 concurrent calls", async () => {
    const user = await createUser();
    const results = await Promise.all(Array.from({ length: 10 }, () => initializeCredits(user.id)));

    expect(results.filter((r) => r.applied)).toHaveLength(1);
    expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
    const page = await getTransactions({ userId: user.id });
    expect(page.transactions.filter((t) => t.type === "initial_grant")).toHaveLength(1);
  });

  it("lets only one of two over-budget deductions succeed (never negative)", async () => {
    const user = await createUser();
    await initializeCredits(user.id);
    const cost = Math.ceil(FREE_SIGNUP_CREDITS * 0.8);

    const outcomes = await Promise.allSettled([
      deductCredits({ userId: user.id, amount: cost, referenceId: `a-${user.id}` }),
      deductCredits({ userId: user.id, amount: cost, referenceId: `b-${user.id}` }),
    ]);

    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const failure = outcomes.find((o) => o.status === "rejected") as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(CreditError);
    expect(failure.reason.code).toBe("INSUFFICIENT_CREDITS");
    expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - cost);
  });

  it("never overdraws under a burst of 12 concurrent deductions", async () => {
    const user = await createUser();
    await initializeCredits(user.id);
    const cost = Math.max(1, Math.floor(FREE_SIGNUP_CREDITS / 7));

    const outcomes = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        deductCredits({ userId: user.id, amount: cost, referenceId: `burst-${i}-${user.id}` }),
      ),
    );

    const expectedWins = Math.min(12, Math.floor(FREE_SIGNUP_CREDITS / cost));
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(expectedWins);
    expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - expectedWins * cost);
  });

  it("charges a retried deduction once and refunds it once", async () => {
    const user = await createUser();
    await initializeCredits(user.id);
    const referenceId = `job-${randomUUID()}`;

    const charges = await Promise.all(
      Array.from({ length: 5 }, () => deductCredits({ userId: user.id, amount: 30, referenceId })),
    );
    expect(charges.filter((r) => r.applied)).toHaveLength(1);
    expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - 30);

    const refunds = await Promise.all(
      Array.from({ length: 5 }, () => refundCredits({ userId: user.id, referenceId })),
    );
    expect(refunds.filter((r) => r.applied)).toHaveLength(1);
    expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);

    const page = await getTransactions({ userId: user.id });
    expect(page.transactions.map((t) => t.type)).toEqual(["refund", "generation", "initial_grant"]);
  });

  it("leaves the balance unchanged when credits are insufficient", async () => {
    const user = await createUser();
    await initializeCredits(user.id);
    await expect(
      deductCredits({ userId: user.id, amount: FREE_SIGNUP_CREDITS + 1, referenceId: `big-${user.id}` }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
    expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
  });

  it("refuses to reuse a grant reference for a different user", async () => {
    const [first, second] = [await createUser(), await createUser()];
    const referenceId = `sub-${randomUUID()}`;
    await grantCredits({ userId: first.id, amount: 50, type: "subscription_grant", referenceId });
    await expect(
      grantCredits({ userId: second.id, amount: 50, type: "subscription_grant", referenceId }),
    ).rejects.toMatchObject({ code: "CREDIT_TRANSACTION_ALREADY_EXISTS" });
  });

  it("lets users read only their own credits and never write them", async () => {
    const [owner, other] = [await createUser(), await createUser()];
    await initializeCredits(owner.id);
    await initializeCredits(other.id);
    const client = await signedInClient(owner);

    const own = await client.from("credit_balances").select("user_id, balance");
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ user_id: owner.id, balance: FREE_SIGNUP_CREDITS }]);

    const ownHistory = await client.from("credit_transactions").select("type, amount");
    expect(ownHistory.error).toBeNull();
    expect(ownHistory.data).toEqual([{ type: "initial_grant", amount: FREE_SIGNUP_CREDITS }]);

    const theirs = await client.from("credit_transactions").select("id").eq("user_id", other.id);
    expect(theirs.data).toEqual([]);

    const internals = await client.from("credit_transactions").select("metadata, reference_id");
    expect(internals.error?.code).toBe("42501");

    const update = await client.from("credit_balances").update({ balance: 1_000_000 }).eq("user_id", owner.id);
    expect(update.error?.code).toBe("42501");

    const insert = await client.from("credit_transactions").insert({
      user_id: owner.id,
      amount: 1_000_000,
      balance_after: 1_000_000,
      type: "admin_grant",
      reference_id: `self-${owner.id}`,
    });
    expect(insert.error?.code).toBe("42501");

    const remove = await client.from("credit_transactions").delete().eq("user_id", owner.id);
    expect(remove.error?.code).toBe("42501");

    const grant = await client.rpc("grant_credits", {
      p_user_id: owner.id,
      p_amount: 1_000_000,
      p_type: "admin_grant",
      p_reference_id: `self-rpc-${owner.id}`,
    });
    expect(grant.error?.code).toBe("42501");

    for (const attempt of [
      client.rpc("deduct_credits", { p_user_id: other.id, p_amount: 10, p_reference_id: `grief-${other.id}` }),
      client.rpc("refund_credits", { p_user_id: owner.id, p_reference_id: "anything" }),
      client.rpc("initialize_user_credits", { p_user_id: owner.id, p_amount: 1_000_000 }),
    ]) {
      expect((await attempt).error?.code).toBe("42501");
    }

    expect(await balanceOf(owner.id)).toBe(FREE_SIGNUP_CREDITS);
  });
});
