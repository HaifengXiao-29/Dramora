import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { BLOCKING_STATUSES, type SubscriptionStatus } from "@/lib/billing/types";
import type { PaidPlanId } from "@/lib/config/plans";
import type { Database } from "@/types/database";

/**
 * Billing persistence (service-role client). Billing tables are server-only:
 * users can read their own subscription through RLS (lib/db/billing.ts) but
 * every write happens here.
 */

export type ClaimResult = "claimed" | "already_processed" | "in_progress";

/** User-triggered operations that call Stripe; each has a cooldown and optionally a lock. */
export type BillingOperation = "checkout" | "checkout_sync" | "portal" | "subscription" | "refresh";

export type SubscriptionWrite = {
  userId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  stripeSubscriptionItemId: string | null;
  stripePriceId: string | null;
  planKey: PaidPlanId | null;
  status: SubscriptionStatus;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: Date | null;
  canceledAt: Date | null;
  endedAt: Date | null;
  scheduledPlanKey: PaidPlanId | null;
  scheduledChangeAt: Date | null;
  syncedAt: Date;
};

export type ActiveSubscriptionRef = {
  stripeSubscriptionId: string;
  stripeSubscriptionItemId: string | null;
  planKey: PaidPlanId | null;
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
};

export type BillingRepository = {
  findCustomerIdForUser(userId: string): Promise<string | null>;
  findUserIdForCustomer(customerId: string): Promise<string | null>;
  /** Inserts the mapping unless one already exists (first insert wins; duplicates are ignored). */
  insertCustomerMapping(userId: string, customerId: string): Promise<void>;
  upsertSubscription(row: SubscriptionWrite): Promise<{ written: boolean; status: string; planKey: string | null }>;
  /** The user's subscription that blocks a new checkout (active, past due, …). */
  findBlockingSubscription(userId: string): Promise<ActiveSubscriptionRef | null>;
  /**
   * Atomically starts an operation for this user: false if the previous one
   * was less than `cooldownSeconds` ago, or another holds the operation's lock.
   * With `leaseSeconds` > 0 it takes the lock until endOperation (or expiry).
   */
  beginOperation(userId: string, operation: BillingOperation, cooldownSeconds: number, leaseSeconds: number): Promise<boolean>;
  /** Releases the operation's lock. */
  endOperation(userId: string, operation: BillingOperation): Promise<void>;
  claimEvent(eventId: string, eventType: string): Promise<ClaimResult>;
  completeEvent(eventId: string, note: string | null): Promise<void>;
  failEvent(eventId: string, error: string): Promise<void>;
};

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function createBillingRepository(db: SupabaseClient<Database>): BillingRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    throw new Error(`billing repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim());
  }

  return {
    async findCustomerIdForUser(userId) {
      const { data, error } = await db
        .from("stripe_customers")
        .select("stripe_customer_id")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) fail("findCustomerIdForUser", error);
      return data?.stripe_customer_id ?? null;
    },

    async findUserIdForCustomer(customerId) {
      const { data, error } = await db
        .from("stripe_customers")
        .select("user_id")
        .eq("stripe_customer_id", customerId)
        .maybeSingle();
      if (error) fail("findUserIdForCustomer", error);
      return data?.user_id ?? null;
    },

    async insertCustomerMapping(userId, customerId) {
      const { error } = await db
        .from("stripe_customers")
        .upsert({ user_id: userId, stripe_customer_id: customerId }, { onConflict: "user_id", ignoreDuplicates: true });
      // ON CONFLICT (user_id) only arbitrates on user_id; a concurrent insert of
      // the same customer id can still hit the stripe_customer_id unique index.
      // Either way a mapping now exists, and the caller re-reads the canonical one.
      if (error && error.code !== "23505") fail("insertCustomerMapping", error);
    },

    async upsertSubscription(row) {
      const { data, error } = await db.rpc("upsert_subscription", {
        p_user_id: row.userId,
        p_stripe_customer_id: row.stripeCustomerId,
        p_stripe_subscription_id: row.stripeSubscriptionId,
        p_stripe_subscription_item_id: row.stripeSubscriptionItemId ?? undefined,
        p_stripe_price_id: row.stripePriceId ?? undefined,
        p_plan_key: row.planKey ?? undefined,
        p_status: row.status,
        p_current_period_start: iso(row.currentPeriodStart) ?? undefined,
        p_current_period_end: iso(row.currentPeriodEnd) ?? undefined,
        p_cancel_at_period_end: row.cancelAtPeriodEnd,
        p_cancel_at: iso(row.cancelAt) ?? undefined,
        p_canceled_at: iso(row.canceledAt) ?? undefined,
        p_ended_at: iso(row.endedAt) ?? undefined,
        p_scheduled_plan_key: row.scheduledPlanKey ?? undefined,
        p_scheduled_change_at: iso(row.scheduledChangeAt) ?? undefined,
        p_stripe_synced_at: row.syncedAt.toISOString(),
      });
      if (error) fail("upsertSubscription", error);
      const result = data?.[0];
      if (!result) throw new Error("billing repository upsertSubscription returned no row");
      return { written: result.written, status: result.status, planKey: result.plan_key };
    },

    async findBlockingSubscription(userId) {
      const { data, error } = await db
        .from("subscriptions")
        .select("stripe_subscription_id, stripe_subscription_item_id, plan_key, status, cancel_at_period_end")
        .eq("user_id", userId)
        .in("status", [...BLOCKING_STATUSES])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) fail("findBlockingSubscription", error);
      if (!data) return null;
      return {
        stripeSubscriptionId: data.stripe_subscription_id,
        stripeSubscriptionItemId: data.stripe_subscription_item_id,
        planKey: data.plan_key as PaidPlanId | null,
        status: data.status as SubscriptionStatus,
        cancelAtPeriodEnd: data.cancel_at_period_end,
      };
    },

    async beginOperation(userId, operation, cooldownSeconds, leaseSeconds) {
      const { data, error } = await db.rpc("begin_billing_operation", {
        p_user_id: userId,
        p_action: operation,
        p_cooldown_seconds: cooldownSeconds,
        p_lease_seconds: leaseSeconds,
      });
      if (error) fail("beginOperation", error);
      return data === true;
    },

    async endOperation(userId, operation) {
      const { error } = await db.rpc("end_billing_operation", { p_user_id: userId, p_action: operation });
      if (error) fail("endOperation", error);
    },

    async claimEvent(eventId, eventType) {
      const { data, error } = await db.rpc("claim_stripe_event", { p_event_id: eventId, p_event_type: eventType });
      if (error) fail("claimEvent", error);
      if (data !== "claimed" && data !== "already_processed" && data !== "in_progress") {
        throw new Error(`billing repository claimEvent returned ${String(data)}`);
      }
      return data;
    },

    async completeEvent(eventId, note) {
      const { error } = await db.rpc("complete_stripe_event", { p_event_id: eventId, p_note: note ?? undefined });
      if (error) fail("completeEvent", error);
    },

    async failEvent(eventId, message) {
      const { error } = await db.rpc("fail_stripe_event", { p_event_id: eventId, p_error: message });
      if (error) fail("failEvent", error);
    },
  };
}
