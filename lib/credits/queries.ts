import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { CREDIT_HISTORY_PAGE_SIZE } from "@/lib/config/credits";
import { CreditError, toCreditError } from "@/lib/credits/errors";
import {
  CREDIT_TRANSACTION_LABELS,
  isCreditTransactionType,
  type CreditTransaction,
  type CreditTransactionPage,
} from "@/lib/credits/types";
import { formatDateTime } from "@/lib/format";
import { logger } from "@/lib/logger";
import type { Database, Tables } from "@/types/database";

/** Cursor = the `seq` of the last row on the previous page (opaque to clients). */
export const creditCursorSchema = z.string().regex(/^[1-9]\d{0,15}$/, "Invalid cursor.");

const TRANSACTION_COLUMNS = "id, seq, amount, balance_after, type, description, created_at" as const;

type TransactionRow = Pick<
  Tables<"credit_transactions">,
  "id" | "seq" | "amount" | "balance_after" | "type" | "description" | "created_at"
>;

/**
 * A ledger row as its owner sees it. The stored `description` stays as it is
 * (data). `label` and `createdAtLabel` are the English copy; the history
 * (components/credits/credit-history.tsx) shows them in English and, in other
 * languages, formats `createdAt` (ISO, UTC) and labels the entry from `type`
 * and `description` itself (components/credits/entry-labels.ts) — the
 * ledger's metadata never leaves the server.
 */
export function toCreditTransaction(row: TransactionRow): CreditTransaction {
  const type = isCreditTransactionType(row.type) ? row.type : "adjustment";
  return {
    id: row.id,
    type,
    label: CREDIT_TRANSACTION_LABELS[type],
    description: row.description,
    amount: row.amount,
    balanceAfter: row.balance_after,
    createdAt: row.created_at,
    createdAtLabel: formatDateTime(row.created_at),
  };
}

/**
 * One page of a user's ledger, newest first (keyset pagination on `seq`).
 * Works with either the user's RLS client or the admin client.
 */
export async function fetchTransactionPage(
  client: SupabaseClient<Database>,
  userId: string,
  options: { cursor?: string | null; limit?: number } = {},
): Promise<CreditTransactionPage> {
  const limit = Math.min(Math.max(options.limit ?? CREDIT_HISTORY_PAGE_SIZE, 1), 100);

  let query = client
    .from("credit_transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("user_id", userId)
    .order("seq", { ascending: false })
    .limit(limit + 1);

  if (options.cursor) {
    const cursor = creditCursorSchema.safeParse(options.cursor);
    if (!cursor.success) {
      logger.warn("credits.invalid_cursor", { userId });
      throw new CreditError("CREDIT_OPERATION_FAILED", { cause: cursor.error });
    }
    query = query.lt("seq", Number(cursor.data));
  }

  const { data, error } = await query;
  if (error) {
    logger.error("credits.list_transactions_failed", { userId, error });
    throw toCreditError(error);
  }

  const rows = data.slice(0, limit);
  const hasMore = data.length > limit;
  return {
    transactions: rows.map(toCreditTransaction),
    nextCursor: hasMore && rows.length > 0 ? String(rows[rows.length - 1].seq) : null,
  };
}
