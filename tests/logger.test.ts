import Anthropic from "@anthropic-ai/sdk";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logger, redactText, serializeError } from "@/lib/logger";

/** The JSON object the logger printed with the given console method. */
function printed(method: "info" | "warn" | "error"): Record<string, unknown> {
  const spy = vi.mocked(console[method]);
  expect(spy).toHaveBeenCalledTimes(1);
  const [line] = spy.mock.calls[0];
  expect(typeof line).toBe("string");
  return JSON.parse(line as string) as Record<string, unknown>;
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("logger envelope", () => {
  it("prints one JSON line per call on the console method of its level", () => {
    logger.info("credits.grant", { userId: "u1", amount: 5 });
    const line = printed("info");
    expect(line).toMatchObject({ level: "info", event: "credits.grant", userId: "u1", amount: 5 });
    expect(Date.parse(line.time as string)).not.toBeNaN();

    logger.warn("analyzer.failed", { errorCode: "TIMEOUT" });
    expect(printed("warn")).toMatchObject({ level: "warn", event: "analyzer.failed" });
  });

  it("keeps the event name when the context has an `event` key (renamed to eventName)", () => {
    logger.error("analytics.sink_failed", { event: "checkout_completed", sink: "database" });
    const line = printed("error");
    expect(line.event).toBe("analytics.sink_failed");
    expect(line.eventName).toBe("checkout_completed");
    expect(line.sink).toBe("database");
  });

  it("never lets context replace level or time either", () => {
    logger.warn("ops.test", { level: "info", time: "yesterday" });
    const line = printed("warn");
    expect(line.level).toBe("warn");
    expect(line.time).not.toBe("yesterday");
    expect(line).toMatchObject({ contextLevel: "info", contextTime: "yesterday" });
  });

  it("does not overwrite a caller's eventName when renaming", () => {
    logger.info("ops.test", { event: "a", eventName: "b" });
    const line = printed("info");
    expect(line).toMatchObject({ event: "ops.test", eventName: "b", context_event: "a" });
  });

  it("treats prototype names as ordinary keys", () => {
    logger.info("ops.test", { constructor: "x", toString: "y" });
    expect(printed("info")).toMatchObject({ event: "ops.test", constructor: "x", toString: "y" });
  });

  it("still prints the event when the context can't be serialized", () => {
    logger.error("ops.test", { big: BigInt(1) });
    expect(printed("error")).toMatchObject({ level: "error", event: "ops.test", logError: "unserializable_context" });
  });
});

describe("serializeError", () => {
  it("keeps name, message and code of an Error", () => {
    const error = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    expect(serializeError(error)).toEqual({ name: "Error", message: "relation does not exist", code: "42P01" });
  });

  it("keeps PostgREST diagnostics of plain error objects, bounded", () => {
    const serialized = serializeError({
      message: "Could not find the function public.claim_story_version in the schema cache",
      code: "PGRST202",
      details: `Searched for the function public.claim_story_version with parameters ${"p_x, ".repeat(200)}`,
      hint: null,
    });
    expect(serialized).toMatchObject({ message: "Could not find the function public.claim_story_version in the schema cache", code: "PGRST202" });
    expect((serialized.details as string).length).toBe(300);
    expect(serialized).not.toHaveProperty("hint");
  });

  // What PostgREST returns for a refused write: the details quote the row (or key) it refused.
  const SCRIPT = "JANE kisses BOB at the lighthouse";
  it.each([
    ["23514", 'new row for relation "story_versions" violates check constraint "story_versions_content_size"', `Failing row contains (6a1b, ${SCRIPT}, jane@example.com).`],
    ["23502", 'null value in column "title" of relation "projects" violates not-null constraint', `Failing row contains (6a1b, null, ${SCRIPT}).`],
    ["23505", 'duplicate key value violates unique constraint "profiles_email_key"', `Key (email)=(jane@example.com) already exists: ${SCRIPT}`],
    ["23503", 'insert or update on table "episodes" violates foreign key constraint "episodes_story_id_fkey"', `Key (story_id)=(${SCRIPT}) is not present in table "stories".`],
    ["23P01", 'conflicting key value violates exclusion constraint "no_overlap"', `Key (span)=(${SCRIPT}) conflicts with existing key.`],
  ])("drops the details of a row a %s constraint refused, keeping the code and the constraint (in the message)", (code, message, details) => {
    const serialized = serializeError({ message, code, details, hint: null });

    expect(serialized).toEqual({ message, code });
    expect(JSON.stringify(serialized)).not.toContain("JANE");
  });

  it("drops details that quote a failing row whatever the code, also in a cause and on the printed line", () => {
    const refused = { message: "check failed", code: "P0001", details: `Failing row contains (${SCRIPT}).` };
    expect(serializeError(refused)).toEqual({ message: "check failed", code: "P0001" });

    logger.error("stories.save_failed", { versionId: "v1", error: new Error("stories repository markCompleted failed", { cause: refused }) });
    const line = printed("error");
    expect(line).toMatchObject({ versionId: "v1", error: { message: "stories repository markCompleted failed", cause: { code: "P0001" } } });
    expect(JSON.stringify(line)).not.toContain("JANE");
  });

  it("redacts emails and key-like secrets in the details and hint it keeps", () => {
    const serialized = serializeError({
      message: "JWT expired",
      code: "PGRST301",
      details: "token for jane@example.com: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature",
      hint: "Ask writer@example.com or use sb_secret_abcdef123456 / sk_live_51Habc",
    });

    expect(serialized).toEqual({
      message: "JWT expired",
      code: "PGRST301",
      details: "token for [email]: [redacted]",
      hint: "Ask [email] or use [redacted] / [redacted]",
    });
  });

  it("adds Stripe's HTTP status, error type and request id but never its message, raw payload or headers", () => {
    // The real SDK error, as the Stripe client throws it for a 400 response.
    const error = new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      message: "Invalid email address: payer@example.com (customer 'Payer Name')",
      statusCode: 400,
      requestId: "req_123abc",
      code: "email_invalid",
      param: "email",
      headers: { "request-id": "req_123abc", "stripe-account": "acct_secret" },
      payment_method: { id: "pm_1", billing_details: { name: "Payer Name", email: "payer@example.com" } },
    } as unknown as ConstructorParameters<typeof Stripe.errors.StripeInvalidRequestError>[0]);
    const serialized = serializeError(error);
    expect(serialized).toEqual({
      name: "Error",
      code: "email_invalid",
      status: 400,
      type: "StripeInvalidRequestError",
      rawType: "invalid_request_error",
      requestId: "req_123abc",
      param: "email",
    });
    const json = JSON.stringify(serialized);
    for (const leaked of ["acct_secret", "payer@example.com", "Payer Name", "billing_details", "Invalid email"]) {
      expect(json).not.toContain(leaked);
    }
  });

  it("keeps the SDK-written message of a Stripe error without an HTTP response", () => {
    const error = new Stripe.errors.StripeConnectionError({
      message: "An error occurred with our connection to Stripe. Request was retried 2 times.",
    } as ConstructorParameters<typeof Stripe.errors.StripeConnectionError>[0]);
    expect(serializeError(error)).toMatchObject({
      message: "An error occurred with our connection to Stripe. Request was retried 2 times.",
      type: "StripeConnectionError",
    });
  });

  it("logs only Anthropic's HTTP status, error type and request id, never the message (it quotes the body)", () => {
    // The real SDK error: its message is `${status} ${JSON.stringify(body)}`, and the body can repeat the prompt.
    const body = {
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "messages.0.content: JANE (to writer@example.com): the secret plot twist",
      },
      request_id: "req_011body",
    };
    const headers = new Headers({ "request-id": "req_011abc", "x-api-key": "sk-ant-secret" });
    const error = Anthropic.APIError.generate(400, body, undefined, headers);
    expect(error).toBeInstanceOf(Anthropic.BadRequestError);
    expect(error.message).toContain("the secret plot twist"); // what would leak through `message`

    const serialized = serializeError(error);
    expect(serialized).toEqual({ name: "Error", status: 400, type: "invalid_request_error", requestId: "req_011abc" });
    const json = JSON.stringify(serialized);
    for (const leaked of ["plot twist", "JANE", "writer", "messages.0.content", "req_011body", "sk-ant-secret"]) {
      expect(json).not.toContain(leaked);
    }
  });

  it("drops the provider's body from every Anthropic status, from a wrapped cause, and from dev stacks", () => {
    vi.stubEnv("NODE_ENV", "development");
    const headers = new Headers({ "request-id": "req_011abc" });
    for (const status of [401, 403, 404, 409, 422, 429, 500, 529, 418]) {
      const body = { type: "error", error: { type: "x_error", message: "user text" } };
      const error = Anthropic.APIError.generate(status, body, undefined, headers);
      const serialized = serializeError(error);
      expect(serialized, String(status)).toMatchObject({ status, type: "x_error", requestId: "req_011abc" });
      expect(serialized, String(status)).not.toHaveProperty("message");
      expect(JSON.stringify(serialized), String(status)).not.toContain("user text");
      const stack = serialized.stack as string[];
      expect(stack.length).toBeGreaterThan(0);
      for (const line of stack) expect(line, String(status)).toMatch(/^at /);
    }

    // As lib/ai/anthropic.ts throws it: our own error with the SDK error as its cause.
    const sdkError = Anthropic.APIError.generate(
      400,
      { type: "error", error: { type: "invalid_request_error", message: "prompt: user text" } },
      undefined,
      headers,
    );
    const wrapped = new Error("The AI provider rejected the request.", { cause: sdkError });
    const serialized = serializeError(wrapped);
    expect(serialized).toMatchObject({
      message: "The AI provider rejected the request.",
      cause: { status: 400, type: "invalid_request_error", requestId: "req_011abc" },
    });
    expect(JSON.stringify(serialized)).not.toContain("user text");
  });

  it("keeps the SDK-written message of Anthropic connection errors (no HTTP response)", () => {
    expect(serializeError(new Anthropic.APIConnectionTimeoutError())).toMatchObject({ message: "Request timed out." });
    expect(serializeError(new Anthropic.APIConnectionError({ message: undefined }))).toMatchObject({
      message: "Connection error.",
    });
  });

  it("also recognizes provider errors by SDK base class name when the shape changes", () => {
    class APIError extends Error {
      status = 503;
    }
    class OverloadedError extends APIError {}
    expect(serializeError(new OverloadedError("503 {\"error\":\"user text\"}"))).toEqual({ name: "Error", status: 503 });
  });

  it("keeps the message of other errors with an HTTP status (e.g. Supabase auth errors)", () => {
    const authError = Object.assign(new Error("Invalid login credentials"), {
      name: "AuthApiError",
      status: 400,
      code: "invalid_credentials",
    });
    expect(serializeError(authError)).toEqual({
      name: "AuthApiError",
      message: "Invalid login credentials",
      code: "invalid_credentials",
      status: 400,
    });
  });

  it("ignores status values that aren't HTTP statuses", () => {
    expect(serializeError(Object.assign(new Error("x"), { status: "processing" }))).not.toHaveProperty("status");
    expect(serializeError(Object.assign(new Error("x"), { status: 503 }))).toMatchObject({ status: 503 });
  });

  it("redacts emails and key-like secrets and truncates messages", () => {
    const serialized = serializeError(
      new Error(
        `user someone@example.com sent Bearer abc.def-ghi with sk_live_51Habc whsec_abc123 sk-ant-api03-xyz ${"y".repeat(500)}`,
      ),
    );
    const message = serialized.message as string;
    expect(message.length).toBe(300);
    for (const leaked of ["someone@example.com", "abc.def-ghi", "sk_live_51Habc", "whsec_abc123", "sk-ant-api03-xyz"]) {
      expect(message).not.toContain(leaked);
    }
    expect(message).toContain("[email]");
    expect(message).toContain("[redacted]");
  });

  it("serializes the cause chain shallowly", () => {
    const root = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const middle = new Error("fetch failed", { cause: root });
    const top = new Error("analyzer repository claim failed", { cause: middle });
    const serialized = serializeError(new Error("outer", { cause: top }));
    expect(serialized.cause).toMatchObject({ message: "analyzer repository claim failed" });
    expect((serialized.cause as Record<string, unknown>).cause).toMatchObject({ message: "fetch failed" });
    // Depth is bounded.
    expect(((serialized.cause as Record<string, unknown>).cause as Record<string, unknown>).cause).toBeUndefined();
  });

  it("drops stacks except in development", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(serializeError(new Error("boom"))).not.toHaveProperty("stack");

    vi.stubEnv("NODE_ENV", "development");
    const stack = serializeError(new Error("boom")).stack as string[];
    expect(Array.isArray(stack)).toBe(true);
    expect(stack[0]).toBe("Error: boom");
    expect(stack.length).toBeLessThanOrEqual(11);
  });

  it("handles strings, primitives and hostile objects", () => {
    expect(serializeError("plain failure")).toEqual({ message: "plain failure" });
    expect(serializeError(42)).toEqual({ message: "42" });
    expect(serializeError(undefined)).toEqual({ message: "undefined" });
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("trap");
        },
      },
    );
    expect(serializeError(hostile)).toEqual({ message: "[unserializable error]" });
  });

  it("is what the logger prints under `error`", () => {
    logger.error("credits.refund_failed", { referenceId: "analysis:1", error: { message: "nope", code: "P0001" } });
    expect(printed("error")).toMatchObject({
      event: "credits.refund_failed",
      referenceId: "analysis:1",
      error: { message: "nope", code: "P0001" },
    });
  });
});

describe("redactText", () => {
  it("redacts and bounds free text", () => {
    expect(redactText("mail a@b.co now")).toBe("mail [email] now");
    expect(redactText("x".repeat(10), 4)).toBe("xxxx");
    expect(redactText("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc")).toBe("token [redacted]");
  });

  it("stays fast on huge input without whitespace (the email pattern would backtrack quadratically)", () => {
    const hostile = `${"a".repeat(100_000)}@${"b".repeat(100_000)}`;
    const started = performance.now();
    const result = redactText(hostile);
    expect(performance.now() - started).toBeLessThan(1_000); // unbounded, this took minutes
    expect(result).toBe("a".repeat(300));
  });

  it.each([
    [
      "a Supabase signed storage URL",
      "https://ref.supabase.co/storage/v1/object/sign/media/u/s/a.mp4?token=abc.DEF-123_xyz",
      "https://ref.supabase.co/storage/v1/object/sign/media/u/s/a.mp4?token=[redacted]",
    ],
    [
      "an S3 presigned URL",
      "https://b.s3.amazonaws.com/v.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE%2F20261010&X-Amz-Date=20261010T000000Z&X-Amz-Security-Token=IQoJb3JpZ2lu&X-Amz-Signature=3f2a9c&X-Amz-Expires=3600",
      "https://b.s3.amazonaws.com/v.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=[redacted]&X-Amz-Date=20261010T000000Z&X-Amz-Security-Token=[redacted]&X-Amz-Signature=[redacted]&X-Amz-Expires=3600",
    ],
    [
      "a GCS signed URL",
      "https://storage.googleapis.com/b/v.mp4?X-Goog-Signature=a1b2c3&X-Goog-Credential=svc%40p.iam",
      "https://storage.googleapis.com/b/v.mp4?X-Goog-Signature=[redacted]&X-Goog-Credential=[redacted]",
    ],
    [
      "a CloudFront signed URL",
      "https://d1.cloudfront.net/v.mp4?Expires=1760000000&Signature=Ab~cD-eF_&Key-Pair-Id=K2JCJMDEHXQW5F",
      "https://d1.cloudfront.net/v.mp4?Expires=1760000000&Signature=[redacted]&Key-Pair-Id=K2JCJMDEHXQW5F",
    ],
    [
      "an Azure SAS URL",
      "https://a.blob.core.windows.net/c/v.mp4?sv=2024-01-01&se=2026-10-10&sig=Zm9vYmFy%3D",
      "https://a.blob.core.windows.net/c/v.mp4?sv=2024-01-01&se=2026-10-10&sig=[redacted]",
    ],
    [
      "API keys and access tokens",
      "GET /v1/models?key=AIzaSyExample123&access_token=ya29.abc&api_key=k1",
      "GET /v1/models?key=[redacted]&access_token=[redacted]&api_key=[redacted]",
    ],
  ])("redacts the credentials in %s, keeping the other parameters", (_, input, expected) => {
    expect(redactText(input, 1_000)).toBe(expected);
  });

  it("redacts Google API keys (Gemini) wherever they appear", () => {
    const key = `AIza${"Sy0_-aB9".repeat(4)}xyz`; // AIza + 35 key characters (a made-up value)
    expect(key).toHaveLength(39);
    expect(redactText(`x-goog-api-key: ${key}`)).toBe("x-goog-api-key: [redacted]");
    expect(redactText(`"apiKey":"${key}",`)).toBe('"apiKey":"[redacted]",');
    expect(redactText(`prefix_${key} suffix`)).toBe("prefix_[redacted] suffix");
    expect(redactText(`POST https://generativelanguage.googleapis.com/v1beta/interactions?key=${key}`)).toBe(
      "POST https://generativelanguage.googleapis.com/v1beta/interactions?key=[redacted]",
    );
    // Not a key: too short.
    expect(redactText("AIzaShort is fine")).toBe("AIzaShort is fine");

    logger.error("media.provider_crashed", { jobId: "j1", error: new Error(`API key not valid: ${key}`, { cause: new Error(key) }) });
    const line = JSON.stringify(printed("error"));
    expect(line).not.toContain(key);
    expect(line).not.toContain("Sy0_-aB9");
    expect(line).toContain("[redacted]");
  });

  it("redacts a whole Standard Webhooks secret, including its base64 + / = characters (Kling's are standard base64)", () => {
    const kling = "whsec_dGVzdHNlY3JldHRlc3RzZWNyZXR0ZXN0c2VjcmV0MTI="; // Kling's documented test secret
    const awkward = "whsec_ab+cd/ef+GH/ij==";
    expect(redactText(`secret ${kling} set`)).toBe("secret [redacted] set");
    expect(redactText(`"${awkward}",`)).toBe('"[redacted]",');
    expect(redactText("whsec_abc123")).toBe("[redacted]");
    logger.error("media.callback_failed", { error: new Error(`bad key ${awkward}`, { cause: new Error(kling) }) });
    const line = JSON.stringify(printed("error"));
    for (const fragment of ["ab+cd", "/ef+GH", "ij==", "dGVzdHNlY3JldH", "MTI="]) expect(line).not.toContain(fragment);
  });

  it("redacts query credentials case-insensitively, up to the next delimiter, wherever the URL appears", () => {
    expect(redactText('fetch failed for "https://x.test/r.mp4?TOKEN=secret1#frag" (404)')).toBe(
      'fetch failed for "https://x.test/r.mp4?TOKEN=[redacted]#frag" (404)',
    );
    expect(redactText("download https://x.test/a?width=720&token=s2 then https://y.test/b?sig=s3")).toBe(
      "download https://x.test/a?width=720&token=[redacted] then https://y.test/b?sig=[redacted]",
    );
    expect(redactText("plain text without credentials: width=720&height=1280")).toBe("plain text without credentials: width=720&height=1280");
  });

  it("redacts signed URLs in logged errors and their causes", () => {
    const error = new Error("upload failed: https://ref.supabase.co/object/upload/sign/media/p.png?token=upload-secret-1", {
      cause: new Error("GET https://cdn.test/v.mp4?X-Amz-Signature=deadbeef failed"),
    });
    logger.error("media.save_failed", { jobId: "j1", error });
    const line = JSON.stringify(printed("error"));
    expect(line).not.toContain("upload-secret-1");
    expect(line).not.toContain("deadbeef");
    expect(line).toContain("token=[redacted]");
    expect(line).toContain("X-Amz-Signature=[redacted]");
  });

  it("stays fast on long runs that look like parameter names", () => {
    const hostile = `${"a_".repeat(50_000)}x`;
    const started = performance.now();
    redactText(hostile);
    redactText("a".repeat(100_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("still redacts a secret or email that straddles the cut", () => {
    const filler = "x".repeat(290);
    expect(redactText(`${filler} someone@example.com ${"y".repeat(50_000)}`)).toBe(`${filler} [email] y`);
    const key = `sk_live_${"A".repeat(5_000)}`; // longer than the margin: its start still matches
    expect(redactText(`${filler} ${key} ${"y".repeat(50_000)}`)).toBe(`${filler} [redacted]`.slice(0, 300));
  });
});
