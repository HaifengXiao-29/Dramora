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

export class AIError extends Error {
  readonly code: AIErrorCode;

  constructor(code: AIErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AIError";
    this.code = code;
  }
}

export function isAIError(error: unknown): error is AIError {
  return error instanceof AIError;
}
