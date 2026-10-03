import type { Instrumentation } from "next";

import { logger } from "@/lib/logger";

/**
 * Error monitoring: Next.js calls onRequestError for every uncaught server
 * error (Server Components, Route Handlers, Server Actions, Proxy). We write
 * one structured, PII-free log line that log drains can alert on.
 *
 * Logged: the route pattern (e.g. /dashboard/stories/[storyId]), method,
 * route type, render source, the error digest (shown to the user on error
 * pages, so support can match the two) and the error name/message —
 * truncated, with email addresses redacted.
 * Never logged: the request path or query string, headers, cookies, request
 * bodies or stack traces.
 *
 * A third-party error-monitoring provider can later be called from here.
 */

const MAX_MESSAGE_LENGTH = 300;
const EMAIL = /[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[a-z]{2,}/gi;

function describe(error: unknown): { name: string; message: string; digest?: string } {
  const digest =
    error && typeof error === "object" && "digest" in error && typeof error.digest === "string"
      ? error.digest.slice(0, 100)
      : undefined;
  const name = error instanceof Error ? error.name.slice(0, 100) : typeof error;
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const message = raw.replace(EMAIL, "[email]").slice(0, MAX_MESSAGE_LENGTH);
  return { name, message, ...(digest ? { digest } : {}) };
}

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  try {
    const { name, message, digest } = describe(error);
    logger.error("request.error", {
      route: context.routePath,
      routeType: context.routeType,
      routerKind: context.routerKind,
      renderSource: context.renderSource,
      method: request.method,
      digest,
      errorName: name,
      errorMessage: message,
    });
  } catch {
    // Monitoring must never throw inside Next.js's error handling.
  }
};
