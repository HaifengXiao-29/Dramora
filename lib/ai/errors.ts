/**
 * Provider-agnostic AI failures. Adapters map SDK errors to these; callers
 * decide what each means for the user (and always refund credits).
 */
export type AIErrorCode =
  | "NOT_CONFIGURED"
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "REFUSED"
  | "OUTPUT_TOO_LONG"
  | "INVALID_OUTPUT"
  | "REQUEST_REJECTED";

/** Tokens the provider reported (and billed) for a call — or, on a thrown error, for every attempt of the run. */
export type AIUsage = { inputTokens: number; outputTokens: number };

/**
 * Safe diagnostics of a provider failure, for logs: never a message, header,
 * prompt or output (those can contain user content or credentials).
 */
export type AIErrorDetails = {
  /** HTTP status of a failed provider call. */
  status?: number;
  /** The provider's error type (e.g. "overloaded_error"), or a refusal's category. */
  type?: string;
  /** The provider's request id, to look the call up with the provider. */
  requestId?: string;
};

const SAFE_TOKEN = /^[A-Za-z0-9._:-]{1,128}$/;

/** Keeps only well-formed scalar diagnostics (ids and enum-like strings), dropping anything else. */
export function safeDetails(details: { status?: unknown; type?: unknown; requestId?: unknown }): AIErrorDetails | undefined {
  const safe: AIErrorDetails = {};
  if (typeof details.status === "number" && Number.isInteger(details.status) && details.status >= 100 && details.status < 600) {
    safe.status = details.status;
  }
  if (typeof details.type === "string" && SAFE_TOKEN.test(details.type)) safe.type = details.type;
  if (typeof details.requestId === "string" && SAFE_TOKEN.test(details.requestId)) safe.requestId = details.requestId;
  return Object.keys(safe).length > 0 ? safe : undefined;
}

export class AIError extends Error {
  readonly code: AIErrorCode;
  /** What the failed call (or run) consumed, when the provider answered at all. */
  readonly usage?: AIUsage;
  readonly details?: AIErrorDetails;

  constructor(
    code: AIErrorCode,
    message: string,
    options?: { cause?: unknown; usage?: AIUsage; details?: AIErrorDetails },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AIError";
    this.code = code;
    if (options?.usage) this.usage = options.usage;
    if (options?.details) this.details = options.details;
  }

  /** The same failure, reporting `usage` (e.g. the total of every attempt of a run). */
  withUsage(usage: AIUsage): AIError {
    return new AIError(this.code, this.message, { cause: this.cause, usage, details: this.details });
  }
}

export function isAIError(error: unknown): error is AIError {
  return error instanceof AIError;
}
