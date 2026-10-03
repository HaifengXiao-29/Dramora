/**
 * Credit domain types. Safe to import from client and server code.
 * Transaction types must match the CHECK constraint on
 * public.credit_transactions.type.
 */

export const CREDIT_TRANSACTION_TYPES = [
  "initial_grant",
  "purchase",
  "subscription_grant",
  "generation",
  "refund",
  "admin_grant",
  "adjustment",
] as const;

export type CreditTransactionType = (typeof CREDIT_TRANSACTION_TYPES)[number];

/** Types that add credits through grantCredits (initial_grant has its own path). */
export const GRANT_TYPES = ["purchase", "subscription_grant", "admin_grant", "adjustment"] as const;
export type GrantType = (typeof GRANT_TYPES)[number];

/** Types that consume credits through deductCredits. */
export const DEDUCTION_TYPES = ["generation", "adjustment"] as const;
export type DeductionType = (typeof DEDUCTION_TYPES)[number];

export const CREDIT_TRANSACTION_LABELS: Record<CreditTransactionType, string> = {
  initial_grant: "Welcome credits",
  purchase: "Credit purchase",
  subscription_grant: "Plan credits",
  generation: "AI generation",
  refund: "Refund",
  admin_grant: "Credit grant",
  adjustment: "Adjustment",
};

export function isCreditTransactionType(value: string): value is CreditTransactionType {
  return (CREDIT_TRANSACTION_TYPES as readonly string[]).includes(value);
}

/** Outcome of a credit mutation. */
export type CreditOperationResult = {
  /** Ledger entry id (null only for a zero-credit initialization). */
  transactionId: string | null;
  /** Signed amount of the ledger entry. */
  amount: number;
  /**
   * Balance right after the operation. For an idempotent replay
   * (`applied: false`) this is the balance recorded when the operation was
   * first applied — read getBalance() for the current value.
   */
  balance: number;
  /** False when this was an idempotent replay of an earlier operation. */
  applied: boolean;
};

export type CreditBalance = {
  balance: number;
  lifetimeCredits: number;
};

/** A ledger entry as shown to its owner (no internal metadata or references). */
export type CreditTransaction = {
  id: string;
  type: CreditTransactionType;
  label: string;
  description: string | null;
  amount: number;
  balanceAfter: number;
  createdAt: string;
  /** Preformatted on the server so client rendering cannot drift (hydration). */
  createdAtLabel: string;
};

export type CreditTransactionPage = {
  transactions: CreditTransaction[];
  /** Pass to the next request to continue; null when there are no more. */
  nextCursor: string | null;
};
