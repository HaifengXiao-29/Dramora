import type { Instrumentation } from "next";

import { logger, redactText } from "@/lib/logger";

/**
 * Server startup and error monitoring.
 *
 * register(): once per server instance (Node.js runtime only), logs one
 * `config.status` line of booleans and modes — which integrations are
 * configured, never their values (lib/ops/config-status.ts).
 *
 * onRequestError(): Next.js calls it for every uncaught server error (Server
 * Components, Route Handlers, Server Actions, Proxy). We write one structured
 * `request.error` line that log drains can alert on:
 *
 * Logged: the route pattern (e.g. /dashboard/stories/[storyId]), method,
 * route type, render source, the error digest (shown to the user on error
 * pages, so support can match the two) and the error name/message —
 * truncated, with email addresses and key-like secrets redacted.
 * Not logged in this line: the request path or query string, headers,
 * cookies, request bodies or stack traces.
 *
 * This redaction covers only our line: right after it, Next.js itself prints
 * the uncaught error unstructured to stderr (full message and stack), so
 * runtime logs as a whole must be treated as sensitive.
 *
 * A third-party error-monitoring provider can later be called from here.
 */

const MAX_MESSAGE_LENGTH = 300;

export async function register(): Promise<void> {
  // The documented guard form: bundlers drop the Node-only import for other runtimes.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { logConfigStatus } = await import("@/lib/ops/config-status");
      logConfigStatus();
    } catch {
      // A status line must never keep the server from starting.
    }
  }
}

function describe(error: unknown): { name: string; message: string; digest?: string } {
  const digest =
    error && typeof error === "object" && "digest" in error && typeof error.digest === "string"
      ? error.digest.slice(0, 100)
      : undefined;
  const name = error instanceof Error ? error.name.slice(0, 100) : typeof error;
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const message = redactText(raw, MAX_MESSAGE_LENGTH);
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
