import "server-only";

/**
 * Minimal structured server logger (one JSON object per line), which Vercel
 * and most log drains parse natively.
 *
 * Never pass secrets, passwords, tokens or raw request bodies as context.
 */

type LogLevel = "info" | "warn" | "error";
type LogContext = Record<string, unknown>;

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const withCode = error as Error & { code?: unknown; status?: unknown };
    return {
      name: error.name,
      message: error.message,
      code: withCode.code,
      status: withCode.status,
      cause: error.cause instanceof Error ? error.cause.message : undefined,
    };
  }
  if (error && typeof error === "object") {
    // Supabase/PostgREST errors are plain objects: { message, code, details, hint }.
    const { message, code, details, hint } = error as Record<string, unknown>;
    return { message, code, details, hint };
  }
  return { message: String(error) };
}

function write(level: LogLevel, event: string, context: LogContext = {}) {
  const { error, ...rest } = context;
  const entry = {
    level,
    event,
    time: new Date().toISOString(),
    ...rest,
    ...(error !== undefined ? { error: serializeError(error) } : {}),
  };
  const line = JSON.stringify(entry);

  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export const logger = {
  info: (event: string, context?: LogContext) => write("info", event, context),
  warn: (event: string, context?: LogContext) => write("warn", event, context),
  error: (event: string, context?: LogContext) => write("error", event, context),
};
