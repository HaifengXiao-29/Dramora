import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { BLOCKING_STATUSES, type SubscriptionStatus } from "@/lib/billing/types";
import type { PaidPlanId } from "@/lib/config/plans";
import type { Database } from "@/types/database";

/**
 * Billing persistence (service-role client). Billing tables are server-only:
 * users can read their own subscription through RLS (lib/db/billing.ts) but
 * every write happens here.
 *
 * Stripe mode: customers and subscriptions record the Stripe mode they belong
 * to (`livemode`, migration 20261009130000_billing_mode). Reads take the
 * current key's mode and ignore rows of the other mode; rows of unknown mode
 * (null, recorded before modes were tracked) count as current. A mapping of
 * the other mode is replaced only when that is safe
 * (20261009131000_billing_mode_conflict): never a live one from a test key,
 * never one whose customer still has a running subscription.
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
  /** Stripe's livemode of the subscription (= the mode of the key that fetched it). */
  livemode: boolean;
};

export type SubscriptionWriteResult = {
  written: boolean;
  status: string;
  planKey: string | null;
  /**
   * When the stored status blocks a new checkout: the user's blocking
   * subscriptions in this mode (this one included). More than one means a
   * duplicate subscription that support must resolve.
   */
  blockingSubscriptionIds: string[];
};

export type SaveCustomerResult = {
  /**
   * inserted: first mapping; replaced: the old mapping was a test-mode one
   * with nothing running and now points at this live customer; kept: a
   * mapping already exists (same or unknown mode) — re-read it, this customer
   * is surplus; conflict: the mapping is of the other mode and must not be
   * replaced (see CustomerModeConflict) — nothing was changed.
   */
  outcome: "inserted" | "replaced" | "kept" | "conflict";
  /** The mapping's customer for replaced / conflict. */
  previousCustomerId: string | null;
};

/** Why the user's mapping of the other Stripe mode must not be replaced. */
export type CustomerModeConflictReason =
  /** The mapping is live and the key is test: a test key never takes over a live customer. */
  | "live_customer"
  /** The mapping is test-mode and its customer still has a subscription in a blocking status. */
  | "blocking_subscription";

export type CustomerModeConflict = {
  customerId: string;
  livemode: boolean;
  reason: CustomerModeConflictReason;
};

export type ActiveSubscriptionRef = {
  stripeSubscriptionId: string;
  stripeSubscriptionItemId: string | null;
  planKey: PaidPlanId | null;
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
};

export type BillingRepository = {
  /** The user's Stripe customer in this mode (or of unknown mode); null if none or of the other mode. */
  findCustomerIdForUser(userId: string, livemode: boolean): Promise<string | null>;
  findUserIdForCustomer(customerId: string): Promise<string | null>;
  /**
   * The stored owner of a known subscription of this customer, whether or not
   * the customer is still mapped (its mapping may have been replaced).
   */
  findUserIdForSubscription(subscriptionId: string, customerId: string): Promise<string | null>;
  /**
   * Why a customer created now with a key of this mode must not replace the
   * user's mapping of the other mode; null when nothing would be refused.
   */
  findCustomerModeConflict(userId: string, livemode: boolean): Promise<CustomerModeConflict | null>;
  /**
   * Records a customer just created with the current key. First insert wins;
   * a test-mode mapping with nothing running is replaced by a live customer;
   * any other mapping of the other mode is a conflict and stays untouched.
   */
  saveCustomer(userId: string, customerId: string, livemode: boolean): Promise<SaveCustomerResult>;
  /** Stores a snapshot (never older than the stored one) and records its Stripe mode. */
  upsertSubscription(row: SubscriptionWrite): Promise<SubscriptionWriteResult>;
  /** The user's subscription in this mode that blocks a new checkout (active, past due, …). */
  findBlockingSubscription(userId: string, livemode: boolean): Promise<ActiveSubscriptionRef | null>;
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

/** PostgREST filter: rows of this Stripe mode or of unknown mode. */
const sameModeFilter = (livemode: boolean) => `livemode.is.null,livemode.eq.${livemode}`;

export function createBillingRepository(db: SupabaseClient<Database>): BillingRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    throw new Error(`billing repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim());
  }

  return {
    async findCustomerIdForUser(userId, livemode) {
      const { data, error } = await db
        .from("stripe_customers")
        .select("stripe_customer_id")
        .eq("user_id", userId)
        .or(sameModeFilter(livemode))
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

    async findUserIdForSubscription(subscriptionId, customerId) {
      const { data, error } = await db
        .from("subscriptions")
        .select("user_id")
        .eq("stripe_subscription_id", subscriptionId)
        .eq("stripe_customer_id", customerId)
        .maybeSingle();
      if (error) fail("findUserIdForSubscription", error);
      return data?.user_id ?? null;
    },

    async findCustomerModeConflict(userId, livemode) {
      const { data, error } = await db.rpc("stripe_customer_mode_conflict", {
        p_user_id: userId,
        p_livemode: livemode,
      });
      if (error) fail("findCustomerModeConflict", error);
      const row = data?.[0];
      if (!row) return null;
      if (row.reason !== "live_customer" && row.reason !== "blocking_subscription") {
        throw new Error(`billing repository findCustomerModeConflict returned ${String(row.reason)}`);
      }
      return { customerId: row.mapped_customer_id, livemode: row.mapped_livemode, reason: row.reason };
    },

    async saveCustomer(userId, customerId, livemode) {
      const { data, error } = await db.rpc("save_stripe_customer", {
        p_user_id: userId,
        p_stripe_customer_id: customerId,
        p_livemode: livemode,
      });
      if (error) fail("saveCustomer", error);
      const result = data?.[0];
      const outcome = result?.outcome;
      if (outcome !== "inserted" && outcome !== "replaced" && outcome !== "kept" && outcome !== "conflict") {
        throw new Error(`billing repository saveCustomer returned ${String(outcome)}`);
      }
      return { outcome, previousCustomerId: result?.previous_customer_id ?? null };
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

      // upsert_subscription's signature is kept; the mode is recorded separately
      // (only where still unknown; a conflicting mode raises).
      const { error: modeError } = await db.rpc("set_subscription_livemode", {
        p_stripe_subscription_id: row.stripeSubscriptionId,
        p_livemode: row.livemode,
      });
      if (modeError) fail("setSubscriptionLivemode", modeError);

      let blockingSubscriptionIds: string[] = [];
      if ((BLOCKING_STATUSES as readonly string[]).includes(result.status)) {
        const { data: blocking, error: blockingError } = await db
          .from("subscriptions")
          .select("stripe_subscription_id")
          .eq("user_id", row.userId)
          .in("status", [...BLOCKING_STATUSES])
          .or(sameModeFilter(row.livemode))
          .limit(20);
        if (blockingError) fail("listBlockingSubscriptions", blockingError);
        blockingSubscriptionIds = (blocking ?? []).map((item) => item.stripe_subscription_id);
      }

      return { written: result.written, status: result.status, planKey: result.plan_key, blockingSubscriptionIds };
    },

    async findBlockingSubscription(userId, livemode) {
      const { data, error } = await db
        .from("subscriptions")
        .select("stripe_subscription_id, stripe_subscription_item_id, plan_key, status, cancel_at_period_end")
        .eq("user_id", userId)
        .in("status", [...BLOCKING_STATUSES])
        .or(sameModeFilter(livemode))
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
