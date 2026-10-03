import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { track } from "@/lib/analytics";
import { creditUsage } from "@/lib/analytics/events";
import { CREDIT_LIMITS, FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { CreditError, toCreditError } from "@/lib/credits/errors";
import { fetchTransactionPage } from "@/lib/credits/queries";
import {
  DEDUCTION_TYPES,
  GRANT_TYPES,
  type CreditBalance,
  type CreditOperationResult,
  type CreditTransactionPage,
} from "@/lib/credits/types";
import { MissingConfigError } from "@/lib/env";
import { logger } from "@/lib/logger";
import { MissingServiceRoleKeyError, createAdminClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database";

/**
 * Row returned by every credit RPC. Derived from the generated types, with one
 * refinement the generator can't express: transaction_id is null when
 * initialization runs with zero signup credits.
 */
type CreditOperationRow = Omit<
  Database["public"]["Functions"]["deduct_credits"]["Returns"][number],
  "transaction_id"
> & { transaction_id: string | null };

/**
 * Credit service — the ONLY code that changes credits.
 *
 * Every mutation runs a database function (supabase/migrations/*_credits.sql)
 * through the service-role client. The database does the real work: it locks
 * the user's balance row, enforces idempotency on (type, referenceId), refuses
 * negative balances and writes the ledger entry and balance together.
 *
 * Rules for callers:
 *   - Call from trusted server code only (server actions, route handlers, jobs).
 *   - Take `userId` from the verified session or a verified webhook — never
 *     from client input — and never let clients choose an amount.
 *   - Pass a stable `referenceId` (e.g. the generation job id) so retries are
 *     safe: repeating an operation returns the original result with
 *     `applied: false` instead of charging or granting twice.
 */

// --------------------------------------------------------------- validation

const userId = z.guid();
const amount = z.int().positive().max(CREDIT_LIMITS.maxOperationAmount);
const referenceId = z.string().trim().min(1).max(CREDIT_LIMITS.referenceIdMaxLength);
const description = z.string().trim().max(CREDIT_LIMITS.descriptionMaxLength).optional();
/**
 * Numbers JavaScript prints in exponent form (1e300, 2e-7) expand to hundreds
 * of digits as Postgres numeric text, so they could pass the byte cap here yet
 * fail the database's size check. Allow only plainly printed numbers.
 */
function hasOnlyPlainNumbers(value: unknown): boolean {
  if (typeof value === "number") {
    const magnitude = Math.abs(value);
    return Number.isFinite(value) && (value === 0 || (magnitude >= 1e-6 && magnitude < 1e21));
  }
  if (Array.isArray(value)) return value.every(hasOnlyPlainNumbers);
  if (value && typeof value === "object") return Object.values(value).every(hasOnlyPlainNumbers);
  return true;
}

const metadata = z
  .record(z.string(), z.json())
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= CREDIT_LIMITS.metadataMaxBytes,
    "Metadata is too large.",
  )
  .refine(hasOnlyPlainNumbers, "Metadata numbers must be plain (no exponent notation).")
  .optional();

const deductSchema = z.object({
  userId,
  amount,
  referenceId,
  type: z.enum(DEDUCTION_TYPES).default("generation"),
  description,
  metadata,
});

const refundSchema = z.object({
  userId,
  referenceId,
  /** Defaults to the full amount of the original charge. */
  amount: amount.optional(),
  description,
  metadata,
});

const grantSchema = z.object({
  userId,
  amount,
  type: z.enum(GRANT_TYPES),
  referenceId,
  description,
  metadata,
});

export type DeductCreditsInput = z.input<typeof deductSchema>;
export type RefundCreditsInput = z.input<typeof refundSchema>;
export type GrantCreditsInput = z.input<typeof grantSchema>;

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;

  // Field names only — never log the submitted values.
  logger.warn("credits.invalid_input", {
    fields: [...new Set(result.error.issues.map((issue) => issue.path.join(".") || "(root)"))],
  });
  const badAmount = result.error.issues.some((issue) => issue.path[0] === "amount");
  throw new CreditError(badAmount ? "INVALID_CREDIT_AMOUNT" : "CREDIT_OPERATION_FAILED", {
    cause: result.error,
  });
}

// ---------------------------------------------------------------- execution

function getClient(): SupabaseClient<Database> {
  try {
    return createAdminClient();
  } catch (error) {
    if (error instanceof MissingServiceRoleKeyError || error instanceof MissingConfigError) {
      logger.error("credits.not_configured", { error });
      throw new CreditError("CREDITS_UNAVAILABLE", { cause: error });
    }
    throw error;
  }
}

type RpcResponse = { data: CreditOperationRow[] | null; error: PostgrestError | null };

type LogContext = {
  userId: string;
  type?: string;
  amount?: number;
  referenceId?: string;
};

async function execute(
  operation: "initialize" | "grant" | "deduct" | "refund",
  context: LogContext,
  call: (client: SupabaseClient<Database>) => PromiseLike<RpcResponse>,
): Promise<CreditOperationResult> {
  const client = getClient();
  const startedAt = performance.now();

  let response: RpcResponse;
  try {
    response = await call(client);
  } catch (error) {
    logger.error(`credits.${operation}_failed`, { ...context, error });
    throw new CreditError("CREDIT_OPERATION_FAILED", { cause: error });
  }

  if (response.error) {
    const creditError = toCreditError(response.error);
    // Running out of credits is an expected outcome, not a system failure.
    const log = creditError.code === "INSUFFICIENT_CREDITS" ? logger.info : logger.error;
    log(`credits.${operation}_rejected`, { ...context, code: creditError.code, error: response.error });
    throw creditError;
  }

  const row = response.data?.[0];
  if (!row) {
    logger.error(`credits.${operation}_empty_result`, context);
    throw new CreditError("CREDIT_OPERATION_FAILED");
  }

  const result: CreditOperationResult = {
    transactionId: row.transaction_id,
    amount: row.amount,
    balance: row.balance_after,
    applied: row.applied,
  };
  logger.info(`credits.${operation}`, {
    ...context,
    applied: result.applied,
    balance: result.balance,
    latencyMs: Math.round(performance.now() - startedAt),
  });
  return result;
}

// ------------------------------------------------------------------ public API

/**
 * Grants the signup credits (FREE_SIGNUP_CREDITS) exactly once. Safe to call
 * repeatedly and concurrently; later calls return `applied: false`.
 */
export async function initializeCredits(id: string): Promise<CreditOperationResult> {
  const user = parse(userId, id);
  return execute("initialize", { userId: user, amount: FREE_SIGNUP_CREDITS }, (client) =>
    client.rpc("initialize_user_credits", { p_user_id: user, p_amount: FREE_SIGNUP_CREDITS }),
  );
}

/** Consumes credits atomically. Throws INSUFFICIENT_CREDITS (nothing written). */
export async function deductCredits(input: DeductCreditsInput): Promise<CreditOperationResult> {
  const data = parse(deductSchema, input);
  const result = await execute(
    "deduct",
    { userId: data.userId, type: data.type, amount: data.amount, referenceId: data.referenceId },
    (client) =>
      client.rpc("deduct_credits", {
        p_user_id: data.userId,
        p_amount: data.amount,
        p_reference_id: data.referenceId,
        p_type: data.type,
        p_description: data.description,
        p_metadata: (data.metadata ?? {}) as Json,
      }),
  );
  // Only a first application uses credits; an idempotent replay changed nothing.
  if (result.applied) {
    await track("credits_used", {
      userId: data.userId,
      properties: { amount: data.amount, type: data.type, ...creditUsage(data.metadata) },
    });
  }
  return result;
}

/**
 * Refunds a generation charge identified by the `referenceId` it was charged
 * with — at most once, and at most the charged amount.
 */
export async function refundCredits(input: RefundCreditsInput): Promise<CreditOperationResult> {
  const data = parse(refundSchema, input);
  const result = await execute(
    "refund",
    { userId: data.userId, type: "refund", amount: data.amount, referenceId: data.referenceId },
    (client) =>
      client.rpc("refund_credits", {
        p_user_id: data.userId,
        p_reference_id: data.referenceId,
        p_amount: data.amount,
        p_description: data.description,
        p_metadata: (data.metadata ?? {}) as Json,
      }),
  );
  // Only a first application gives credits back; an idempotent replay changed nothing.
  if (result.applied && result.amount !== 0) {
    await track("credits_refunded", {
      userId: data.userId,
      properties: { amount: Math.abs(result.amount), feature: creditUsage(data.metadata).feature },
    });
  }
  return result;
}

/** Adds credits: plan renewals, purchases, admin grants and adjustments. */
export async function grantCredits(input: GrantCreditsInput): Promise<CreditOperationResult> {
  const data = parse(grantSchema, input);
  return execute(
    "grant",
    { userId: data.userId, type: data.type, amount: data.amount, referenceId: data.referenceId },
    (client) =>
      client.rpc("grant_credits", {
        p_user_id: data.userId,
        p_amount: data.amount,
        p_type: data.type,
        p_reference_id: data.referenceId,
        p_description: data.description,
        p_metadata: (data.metadata ?? {}) as Json,
      }),
  );
}

/** A user's balance for server-side jobs, or null if never initialized. */
export async function getBalance(id: string): Promise<CreditBalance | null> {
  const user = parse(userId, id);
  const { data, error } = await getClient()
    .from("credit_balances")
    .select("balance, lifetime_credits")
    .eq("user_id", user)
    .maybeSingle();

  if (error) {
    logger.error("credits.get_balance_failed", { userId: user, error });
    throw toCreditError(error);
  }
  return data ? { balance: data.balance, lifetimeCredits: data.lifetime_credits } : null;
}

/** A page of a user's ledger for server-side jobs (newest first). */
export async function getTransactions(options: {
  userId: string;
  limit?: number;
  cursor?: string | null;
}): Promise<CreditTransactionPage> {
  const user = parse(userId, options.userId);
  return fetchTransactionPage(getClient(), user, options);
}
