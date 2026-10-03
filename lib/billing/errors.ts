/**
 * Billing domain errors and their user-facing messages. Stripe and database
 * errors are logged server-side and mapped to these; raw messages are never
 * shown to users.
 */

export const BILLING_ERROR_MESSAGES = {
  BILLING_NOT_CONFIGURED: "Billing isn't available right now. Please try again later.",
  INVALID_PLAN: "That plan isn't available.",
  PLAN_UNAVAILABLE: "That plan can't be purchased right now. Please try again later.",
  ALREADY_SUBSCRIBED: "You already have a subscription. Change or cancel it from the Billing page.",
  SUBSCRIPTION_NOT_CHANGEABLE:
    "Your plan can't be changed right now. Resolve any payment issue or pending cancellation in Manage billing first.",
  RATE_LIMITED: "Please wait a few seconds and try again.",
  NO_SUBSCRIPTION: "You don't have an active subscription.",
  NO_BILLING_ACCOUNT: "You don't have a billing account yet.",
  UNAUTHORIZED: "Please sign in to continue.",
  BILLING_OPERATION_FAILED: "Something went wrong with billing. Please try again.",
} as const;

export type BillingErrorCode = keyof typeof BILLING_ERROR_MESSAGES;

export class BillingError extends Error {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, options?: { cause?: unknown }) {
    super(BILLING_ERROR_MESSAGES[code], options);
    this.name = "BillingError";
    this.code = code;
  }
}

export function isBillingError(error: unknown): error is BillingError {
  return error instanceof BillingError;
}

/**
 * Raised while processing Stripe data that this app's configuration cannot
 * interpret (e.g. an unrecognized Price ID). The webhook is recorded as failed
 * and retried; no credits are granted. Never shown to users.
 */
export class UnknownPriceError extends Error {
  readonly priceId: string | null;

  constructor(priceId: string | null, context: string) {
    super(`Unrecognized Stripe price ${priceId ?? "(none)"} (${context})`);
    this.name = "UnknownPriceError";
    this.priceId = priceId;
  }
}
