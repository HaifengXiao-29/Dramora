/**
 * Application error types and the user-facing messages they map to.
 *
 * Internal details (SQL errors, stack traces, provider messages) are logged
 * server-side and never shown to users — only these messages are.
 */

import { formatRowLimit, USER_ROW_LIMITS } from "@/lib/config/limits";

export const ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  NOT_FOUND: "Project not found.",
  DATABASE: "Something went wrong. Please try again.",
  NOT_CONFIGURED:
    "Authentication is not configured yet. Please try again later.",
  // Per-user caps the database enforces (lib/config/limits.ts).
  PROJECT_LIMIT: `You've reached the limit of ${formatRowLimit(USER_ROW_LIMITS.projects)} projects. Delete a project you no longer need to create a new one.`,
  STORY_LIMIT: `You've reached the limit of ${formatRowLimit(USER_ROW_LIMITS.stories)} stories for your account.`,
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
