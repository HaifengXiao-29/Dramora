import { AI_QUOTA_MESSAGES } from "@/lib/ai/quota-messages";

/**
 * Drama Analyzer errors and their user-facing messages. Provider and database
 * failures are logged server-side and mapped to these.
 */

export const ANALYZER_ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  PROJECT_NOT_FOUND: "That project doesn't exist or isn't yours.",
  ANALYZER_UNAVAILABLE: "The Drama Analyzer isn't available right now. Please try again later. You haven't been charged.",
  INSUFFICIENT_CREDITS: "You don't have enough credits for this analysis.",
  ANALYZER_BUSY: "The analyzer is busy right now. Your credits were not charged — please try again in a minute.",
  ANALYSIS_FAILED: "Something went wrong while analyzing your drama. Your credits were not charged. Please try again.",
  /** Per-user AI limits, refused before anything is claimed or charged. */
  ...AI_QUOTA_MESSAGES,
} as const;

export type AnalyzerErrorCode = keyof typeof ANALYZER_ERROR_MESSAGES;

export class AnalyzerError extends Error {
  readonly code: AnalyzerErrorCode;

  constructor(code: AnalyzerErrorCode, options?: { cause?: unknown }) {
    super(ANALYZER_ERROR_MESSAGES[code], options);
    this.name = "AnalyzerError";
    this.code = code;
  }
}

export function isAnalyzerError(error: unknown): error is AnalyzerError {
  return error instanceof AnalyzerError;
}

/** Why an analysis failed, as stored in drama_analyses.error_code (never shown raw). */
export type AnalysisFailureCode =
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "REFUSED"
  | "OUTPUT_TOO_LONG"
  | "INVALID_OUTPUT"
  | "REQUEST_REJECTED"
  | "NOT_CONFIGURED"
  | "CREDITS_FAILED"
  | "SAVE_FAILED"
  | "INTERRUPTED"
  | "INTERNAL";

/** User-facing explanation of a stored failure. */
export function describeFailure(code: string | null): string {
  switch (code) {
    case "REFUSED":
      return "The model declined to analyze this text. Make sure it is a drama script, transcript or synopsis.";
    case "OUTPUT_TOO_LONG":
    case "INVALID_OUTPUT":
      return "The analysis couldn't be completed in a valid format.";
    case "TIMEOUT":
      return "The analysis took too long and was stopped.";
    case "RATE_LIMITED":
    case "UNAVAILABLE":
    case "NOT_CONFIGURED":
      return "The AI service was unavailable.";
    case "INTERRUPTED":
      return "The analysis was interrupted before it finished.";
    default:
      return "Something went wrong while analyzing.";
  }
}
