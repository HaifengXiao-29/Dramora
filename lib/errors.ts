/**
 * Application error types and the user-facing messages they map to.
 *
 * Internal details (SQL errors, stack traces, provider messages) are logged
 * server-side and never shown to users — only these messages are.
 */

export const ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  NOT_FOUND: "Project not found.",
  DATABASE: "Something went wrong. Please try again.",
  NOT_CONFIGURED:
    "Authentication is not configured yet. Please try again later.",
} as const;

export type AppErrorCode = keyof typeof ERROR_MESSAGES;

export class AppError extends Error {
  readonly code: AppErrorCode;

  constructor(code: AppErrorCode, options?: { cause?: unknown }) {
    super(ERROR_MESSAGES[code], options);
    this.name = "AppError";
    this.code = code;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
