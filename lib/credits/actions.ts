"use server";

import { isCreditError } from "@/lib/credits/errors";
import { creditCursorSchema } from "@/lib/credits/queries";
import type { CreditTransactionPage } from "@/lib/credits/types";
import { listCreditTransactions } from "@/lib/db/credits";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import { logger } from "@/lib/logger";

export type LoadMoreResult =
  | { status: "ok"; page: CreditTransactionPage }
  | { status: "error"; message: string };

/**
 * Read-only: the next page of the signed-in user's credit history.
 * (There is deliberately no server action that changes credits.)
 */
export async function loadMoreCreditTransactions(cursor: string): Promise<LoadMoreResult> {
  const parsed = creditCursorSchema.safeParse(cursor);
  if (!parsed.success) {
    logger.warn("credits.invalid_cursor", { source: "load_more" });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }

  try {
    return { status: "ok", page: await listCreditTransactions(parsed.data) };
  } catch (error) {
    if (isAppError(error)) return { status: "error", message: error.message };
    if (!isCreditError(error)) logger.error("credits.load_more_unexpected", { error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }
}
