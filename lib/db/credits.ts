import "server-only";

import { cache } from "react";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { isCreditError } from "@/lib/credits/errors";
import { fetchTransactionPage } from "@/lib/credits/queries";
import { initializeCredits } from "@/lib/credits/service";
import type { CreditBalance, CreditTransactionPage } from "@/lib/credits/types";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * The signed-in user's credits, read through their own RLS-scoped client.
 * Writes never happen here — only lib/credits/service.ts changes credits.
 */

export type CreditSummary =
  | ({ status: "ready" } & CreditBalance)
  | { status: "unavailable" };

/**
 * `fresh` bypasses Next.js request memoization: identical GET fetches in one
 * render pass share a response, so a read after a write in the same request
 * would otherwise replay the pre-write result.
 */
async function readBalance(options: { fresh?: boolean } = {}): Promise<CreditBalance | null | "error"> {
  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");

  const { supabase, user } = context;
  let query = supabase
    .from("credit_balances")
    .select("balance, lifetime_credits")
    .eq("user_id", user.id);
  if (options.fresh) query = query.abortSignal(new AbortController().signal);

  const { data, error } = await query.maybeSingle();

  if (error) {
    logger.error("credits.read_balance_failed", { userId: user.id, error });
    return "error";
  }
  return data ? { balance: data.balance, lifetimeCredits: data.lifetime_credits } : null;
}

/**
 * Current balance. If the user has no balance yet (first visit, or an account
 * created before credits existed), runs the idempotent initialization once.
 * Memoized per request; never throws for credit failures so pages still render.
 */
export const getCreditSummary = cache(async (): Promise<CreditSummary> => {
  const existing = await readBalance();
  if (existing === "error") return { status: "unavailable" };
  if (existing) return { status: "ready", ...existing };

  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");

  try {
    const result = await initializeCredits(context.user.id);
    // Signup couldn't set the account up (lib/auth/actions.ts records signup
    // only when it does), so this first application is the signup. Repeats
    // return applied: false and record nothing.
    if (result.applied) await track("signup", { userId: context.user.id, properties: { method: "email" } });
  } catch (error) {
    if (!isCreditError(error)) logger.error("credits.lazy_init_unexpected", { error });
    return { status: "unavailable" };
  }

  const initialized = await readBalance({ fresh: true });
  if (initialized && initialized !== "error") return { status: "ready", ...initialized };

  logger.warn("credits.lazy_init_balance_missing", { userId: context.user.id });
  return { status: "unavailable" };
});

/** A page of the signed-in user's credit history, newest first. */
export async function listCreditTransactions(
  cursor?: string | null,
): Promise<CreditTransactionPage> {
  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");
  return fetchTransactionPage(context.supabase, context.user.id, { cursor });
}
