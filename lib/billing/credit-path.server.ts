import "server-only";

import { isBillingConfigured } from "@/lib/billing/config";
import { resolveCreditTopUpPath, type CreditTopUpPath } from "@/lib/billing/credit-path";
import { purchasablePlanKeys } from "@/lib/billing/plans";
import { getBillingState } from "@/lib/db/billing";
import { logger } from "@/lib/logger";

/**
 * The signed-in user's way to more credits (see lib/billing/credit-path.ts).
 * Never throws: if billing can't be read it falls back to "upgrade", which
 * sends the user to the Billing page, where the problem is explained.
 */
export async function getCreditTopUpPath(): Promise<CreditTopUpPath> {
  try {
    const configured = isBillingConfigured();
    const purchasable = purchasablePlanKeys();
    if (!configured || purchasable.length === 0) return { kind: "unavailable" };
    const billing = await getBillingState();
    return resolveCreditTopUpPath({ configured, purchasable, billing });
  } catch (error) {
    logger.warn("billing.credit_path_failed", { error });
    return { kind: "upgrade" };
  }
}
