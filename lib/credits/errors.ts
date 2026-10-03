/**
 * Credit domain errors and their user-facing messages. Database errors are
 * mapped to these codes; raw Postgres messages are logged, never shown.
 */

export const CREDIT_ERROR_MESSAGES = {
  INSUFFICIENT_CREDITS: "You don't have enough credits for this generation.",
  CREDIT_TRANSACTION_ALREADY_EXISTS:
    "This credit operation was already processed with different details.",
  INVALID_CREDIT_AMOUNT: "That credit amount isn't valid.",
  REFUND_NOT_ALLOWED: "This charge can't be refunded.",
  UNAUTHORIZED_CREDIT_OPERATION: "You're not allowed to perform this credit operation.",
  CREDITS_UNAVAILABLE: "Credits are temporarily unavailable. Please try again later.",
  CREDIT_OPERATION_FAILED: "Something went wrong with your credits. Please try again.",
} as const;

export type CreditErrorCode = keyof typeof CREDIT_ERROR_MESSAGES;

export class CreditError extends Error {
  readonly code: CreditErrorCode;

  constructor(code: CreditErrorCode, options?: { cause?: unknown }) {
    super(CREDIT_ERROR_MESSAGES[code], options);
    this.name = "CreditError";
    this.code = code;
  }
}

export function isCreditError(error: unknown): error is CreditError {
  return error instanceof CreditError;
}

/**
 * SQLSTATE → domain error. Custom CRxxx codes are raised by the credit
 * functions in supabase/migrations/*_credits.sql.
 */
const SQLSTATE_TO_CODE: Record<string, CreditErrorCode> = {
  CR001: "INSUFFICIENT_CREDITS",
  CR002: "CREDIT_TRANSACTION_ALREADY_EXISTS",
  CR003: "INVALID_CREDIT_AMOUNT",
  CR004: "REFUND_NOT_ALLOWED",
  CR005: "CREDIT_OPERATION_FAILED", // invalid argument — a programming error
  CR006: "UNAUTHORIZED_CREDIT_OPERATION", // direct write to a protected table
  "23505": "CREDIT_TRANSACTION_ALREADY_EXISTS", // reference raced with another user
  "42501": "UNAUTHORIZED_CREDIT_OPERATION", // permission denied
};

/** Maps a Supabase/PostgREST error ({ code, message }) to a CreditError. */
export function toCreditError(error: { code?: string | null } | null | undefined): CreditError {
  const code = (error?.code && SQLSTATE_TO_CODE[error.code]) || "CREDIT_OPERATION_FAILED";
  return new CreditError(code, { cause: error });
}
