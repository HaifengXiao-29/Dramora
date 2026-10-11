import "server-only";

/**
 * Minimal structured server logger (one JSON object per line), which Vercel
 * and most log drains parse natively:
 *
 *   {"level":"error","event":"<area>.<event>","time":"<ISO>", ...context, "error":{…}}
 *
 * The envelope (level, event, time) is authoritative: a context key with one
 * of those names is kept under a different name (`event` → `eventName`,
 * `level` → `contextLevel`, `time` → `contextTime`) instead of overwriting it.
 *
 * Errors passed as `context.error` are reduced to safe scalar fields (see
 * serializeError): never headers, request/response bodies or SDK payloads,
 * nor the row a database constraint refused (its `details`), strings are
 * truncated with emails, key-like secrets and signed-URL query credentials
 * redacted, and stack traces are kept only in development. Anthropic and
 * Stripe API errors (an HTTP response from the provider) are logged without
 * their message, which quotes the provider's response and can echo the
 * request.
 *
 * Never pass secrets, passwords, tokens, emails, user content or raw request
 * bodies as context — pass ids, codes, counts and enums.
 */

type LogLevel = "info" | "warn" | "error";
type LogContext = Record<string, unknown>;

const RENAMED_CONTEXT_KEYS = new Map<string, string>([
  ["level", "contextLevel"],
  ["event", "eventName"],
  ["time", "contextTime"],
]);

const MAX_TEXT_LENGTH = 300;
const MAX_SHORT_LENGTH = 100;
const MAX_STACK_LINES = 10;
const MAX_CAUSE_DEPTH = 2;
/** Characters past `max` that redactText still scans (longer than any email or key it redacts). */
const REDACT_MARGIN = 2048;

const EMAIL = /[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[a-z]{2,}/gi;
// Key-shaped secrets that SDK or driver messages could echo back.
const SECRETS = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]+/g, // Stripe keys
  /\bwhsec_[A-Za-z0-9+/=]+/g, // Standard Webhooks secrets (Stripe; Kling's are standard base64: + / =)
  /\bsk-ant-[A-Za-z0-9_-]+/g, // Anthropic keys
  /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, // Supabase keys
  /AIza[0-9A-Za-z_-]{35}/g, // Google API keys (Gemini), even glued to other text
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, // JWTs (Supabase anon/service-role keys, sessions)
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
];

/**
 * Credentials in URL query strings (signed storage and provider result URLs,
 * API keys): any parameter named …token, …key, …signature, …credential or
 * sig — Supabase `token=`, S3 / GCS `X-Amz-*` / `X-Goog-*` signatures,
 * credentials and security tokens, CloudFront `Signature=`, Azure SAS `sig=`,
 * `key=` / `api_key=`. The value is redacted, the name kept:
 * `?token=[redacted]&width=720`.
 */
const QUERY_SECRET = /((?:[a-z0-9]+[_-])*(?:token|key|apikey|signature|credential|sig))=[^&#\s"'<>]+/gi;

/**
 * Makes free text safe to log: emails, key-like secrets and signed-URL query
 * credentials are redacted and the result is cut to `max` characters. Shared
 * with instrumentation.ts.
 */
export function redactText(value: string, max = MAX_TEXT_LENGTH): string {
  // Cut before redacting: the email pattern backtracks quadratically on long
  // runs without whitespace, and everything past `max` is dropped anyway. The
  // margin keeps a match that starts before `max` whole, so it's still found.
  let text = value.length > max + REDACT_MARGIN ? value.slice(0, max + REDACT_MARGIN) : value;
  text = text.replace(EMAIL, "[email]");
  for (const pattern of SECRETS) text = text.replace(pattern, "[redacted]");
  text = text.replace(QUERY_SECRET, "$1=[redacted]");
  return text.length > max ? text.slice(0, max) : text;
}

function text(value: unknown, max = MAX_TEXT_LENGTH): string | undefined {
  return typeof value === "string" ? redactText(value, max) : undefined;
}

function scalar(value: unknown, max = MAX_SHORT_LENGTH): string | number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return text(value, max);
}

function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value) return redactText(value, MAX_SHORT_LENGTH);
  }
  return undefined;
}

/** Constructor names along the prototype chain (e.g. BadRequestError → APIError → AnthropicError). */
function classNames(value: object): string[] {
  const names: string[] = [];
  let proto: unknown = Object.getPrototypeOf(value);
  while (proto && proto !== Object.prototype) {
    const name = (proto as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof name === "string") names.push(name);
    proto = Object.getPrototypeOf(proto);
  }
  return names;
}

/**
 * True for an Anthropic or Stripe SDK error carrying a provider HTTP response.
 * Their message quotes that response — Anthropic's is
 * `${status} ${JSON.stringify(body)}`, and the body can repeat the prompt
 * (users' scripts); Stripe's can repeat submitted parameters — so only the
 * status, error type, codes and request id are logged for them. Detected by
 * shape (what the SDK constructors always assign; class names don't survive
 * minification), with the SDK base class names as a fallback. Connection and
 * timeout errors have no status and keep their SDK-written message.
 */
function isProviderResponseError(source: Record<string, unknown>, error: object): boolean {
  // Anthropic APIError: status, headers, requestID, error (the parsed body).
  if (httpStatus(source.status) !== undefined && "headers" in source && "requestID" in source && "error" in source) {
    return true;
  }
  // StripeError: statusCode, raw (the parsed body), rawType.
  if (httpStatus(source.statusCode) !== undefined && "raw" in source && "rawType" in source) return true;
  const status = httpStatus(source.status) ?? httpStatus(source.statusCode);
  return status !== undefined && classNames(error).some((name) => name === "APIError" || name === "StripeError");
}

/**
 * True when a database error's `details` quote the row it refused: Postgres
 * puts the offending values there for every integrity-constraint violation
 * (class 23 — not-null, foreign key, unique, check, exclusion: "Failing row
 * contains (…)", "Key (email)=(…) already exists."), and for service-role
 * writes that row can hold users' scripts. The code and the message (which
 * names the constraint, never the values) are still logged.
 */
function detailsQuoteRow(code: unknown, details: unknown): boolean {
  if (typeof code === "string" && /^23[0-9A-Z]{3}$/.test(code)) return true;
  return typeof details === "string" && details.includes("Failing row contains");
}

/** Drops undefined fields so log lines stay compact. */
function compact(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function serializeObject(error: object, depth: number): Record<string, unknown> {
  const source = error as Record<string, unknown>;
  const isError = error instanceof Error;
  // No free text from a provider's response: no message, and no stack header (it repeats the message).
  const providerResponse = isProviderResponseError(source, error);
  const stack =
    isError && process.env.NODE_ENV === "development" && typeof error.stack === "string"
      ? error.stack
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => !providerResponse || line.startsWith("at "))
          .slice(0, MAX_STACK_LINES + 1)
          .map((line) => redactText(line, MAX_TEXT_LENGTH))
      : undefined;
  const cause =
    isError && error.cause !== undefined && depth < MAX_CAUSE_DEPTH ? serializeValue(error.cause, depth + 1) : undefined;

  return compact({
    name: isError ? text(error.name, MAX_SHORT_LENGTH) : undefined,
    message: providerResponse ? undefined : text(source.message),
    code: scalar(source.code),
    // HTTP status: Anthropic APIError `status`, Stripe `statusCode`, PostgREST `status`.
    status: httpStatus(source.status) ?? httpStatus(source.statusCode),
    // Stripe: `type` is the error class (e.g. StripeCardError), `rawType` the API type
    // (e.g. card_error). Anthropic: `type` is the API error type (e.g. rate_limit_error).
    type: text(source.type, MAX_SHORT_LENGTH),
    rawType: text(source.rawType, MAX_SHORT_LENGTH),
    // Provider request ids, to look the call up in the Stripe/Anthropic dashboards.
    requestId: firstString(source.requestId, source.requestID, source.request_id),
    // Stripe: which parameter was rejected, and a card decline reason.
    param: text(source.param, MAX_SHORT_LENGTH),
    declineCode: text(source.decline_code, MAX_SHORT_LENGTH),
    // PostgREST / Postgres diagnostics (bounded and redacted), never a quoted row.
    details: providerResponse || detailsQuoteRow(source.code, source.details) ? undefined : text(source.details),
    hint: providerResponse ? undefined : text(source.hint),
    digest: text(source.digest, MAX_SHORT_LENGTH),
    cause,
    stack,
  });
}

function serializeValue(error: unknown, depth: number): Record<string, unknown> {
  if (error && typeof error === "object") return serializeObject(error, depth);
  if (typeof error === "string") return { message: redactText(error) };
  return { message: redactText(String(error)) };
}

/**
 * Reduces an error to safe, bounded scalar fields. Never includes headers,
 * request or response bodies (Stripe `raw`, Anthropic `error`), payment
 * objects, a refused row (detailsQuoteRow) or arbitrary properties; stacks
 * only when NODE_ENV=development.
 * Provider API errors (isProviderResponseError) are logged without their
 * message: status, type, codes and request id only.
 */
export function serializeError(error: unknown): Record<string, unknown> {
  try {
    return serializeValue(error, 0);
  } catch {
    return { message: "[unserializable error]" };
  }
}

function contextFields(context: LogContext): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    let target = RENAMED_CONTEXT_KEYS.get(key) ?? key;
    // Never let a renamed key replace a field the caller also passed.
    if (target !== key && Object.hasOwn(context, target)) target = `context_${key}`;
    fields[target] = value;
  }
  return fields;
}

function write(level: LogLevel, event: string, context: LogContext = {}) {
  const { error, ...rest } = context;
  const envelope = { level, event, time: new Date().toISOString() };

  let line: string;
  try {
    line = JSON.stringify({
      ...envelope,
      ...contextFields(rest),
      ...(error !== undefined ? { error: serializeError(error) } : {}),
    });
  } catch {
    // e.g. a BigInt or a circular structure in the context: keep the event.
    line = JSON.stringify({ ...envelope, logError: "unserializable_context" });
  }

  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export const logger = {
  info: (event: string, context?: LogContext) => write("info", event, context),
  warn: (event: string, context?: LogContext) => write("warn", event, context),
  error: (event: string, context?: LogContext) => write("error", event, context),
};
