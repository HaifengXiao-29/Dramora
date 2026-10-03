import "server-only";

import { z } from "zod";

import { PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";
import { PAID_PLAN_IDS, getPlan, type PaidPlanId } from "@/lib/config/plans";
import { logger } from "@/lib/logger";

/**
 * The ONE place that maps between plan keys, Stripe Price IDs and monthly
 * credits:
 *
 *   plan key (from the browser)  →  Stripe Price ID   (checkout, plan changes)
 *   Stripe Price ID (from Stripe) →  plan → credits    (webhooks, sync)
 *
 * Price IDs come only from server environment variables. Anything not
 * recognized resolves to null — callers must fail safely (no credits).
 */

export type ResolvedPlan = {
  key: PaidPlanId;
  name: string;
  monthlyPriceUsd: number;
  monthlyCredits: number;
  priceId: string;
};

const PRICE_ID_PATTERN = /^price_[A-Za-z0-9]+$/;

export const paidPlanKeySchema = z.enum(PAID_PLAN_IDS);

/** Parses untrusted input (e.g. a form field) into a paid plan key. */
export function parsePaidPlanKey(input: unknown): PaidPlanId | null {
  const result = paidPlanKeySchema.safeParse(input);
  return result.success ? result.data : null;
}

function configuredPriceId(key: PaidPlanId): string | null {
  const envKey = getPlan(key).stripePriceEnvKey;
  const value = envKey ? process.env[envKey]?.trim() : undefined;
  return value && PRICE_ID_PATTERN.test(value) ? value : null;
}

function toResolved(key: PaidPlanId, priceId: string): ResolvedPlan {
  const plan = getPlan(key);
  return {
    key,
    name: plan.name,
    monthlyPriceUsd: plan.monthlyPriceUsd,
    monthlyCredits: PLAN_CREDIT_ALLOWANCES[key].credits,
    priceId,
  };
}

/** Plan details including its configured Price ID, or null if unconfigured. */
export function resolvePaidPlan(key: PaidPlanId): ResolvedPlan | null {
  const priceId = configuredPriceId(key);
  return priceId ? toResolved(key, priceId) : null;
}

/**
 * The plan a Stripe Price belongs to, or null if the price is not one of this
 * app's configured prices (or is configured for more than one plan).
 */
export function resolvePlanByPriceId(priceId: string | null | undefined): ResolvedPlan | null {
  if (!priceId || !PRICE_ID_PATTERN.test(priceId)) return null;

  const matches = PAID_PLAN_IDS.filter((key) => configuredPriceId(key) === priceId);
  if (matches.length === 1) return toResolved(matches[0], priceId);
  if (matches.length > 1) {
    logger.error("billing.ambiguous_price_config", { priceId, plans: matches });
  }
  return null;
}

/** Which paid plans have a configured Price ID (drives UI availability). */
export function purchasablePlanKeys(): PaidPlanId[] {
  return PAID_PLAN_IDS.filter((key) => configuredPriceId(key) !== null);
}
