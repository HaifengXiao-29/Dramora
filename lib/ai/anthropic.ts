import "server-only";

import Anthropic, { APIPromise } from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import { ANTHROPIC_API_BASE_URL, type AIConfig } from "@/lib/ai/config";
import { AIError, safeDetails, type AIErrorDetails, type AIUsage } from "@/lib/ai/errors";
import type { AIProvider, StructuredRequest, StructuredResponse } from "@/lib/ai/provider";

/**
 * Claude adapter: the only module that imports the Anthropic SDK. Uses
 * structured outputs (output_config.format = JSON schema) for the shape of
 * the answer — the SDK keeps only types and required fields from the schema
 * and turns its limits and enums into descriptions, so the caller still
 * validates the result with Zod before using it. The schema is the
 * operation's provider schema (lib/ai/schemas/provider.ts), which must
 * compile into the provider's grammar (tests/ai-provider-schemas.test.ts).
 *
 * Failures carry what is safe to log (HTTP status, provider error type,
 * request id — never the provider's message or content) and, when a response
 * arrived, its token usage, so failed spend stays visible.
 *
 * Each call is bounded as a whole by the request's timeoutMs: the SDK's own
 * `timeout` only covers the wait for the response headers, so a body that
 * stalls after them would otherwise hang until the route's maxDuration (and
 * the run would end as INTERRUPTED much later). See withAttemptDeadline.
 */

type MessagesClient = Pick<Anthropic, "messages">;

const TIMEOUT_MESSAGE = "The AI request timed out.";

/** Diagnostics of an SDK error: status, error type and request id only. */
function sdkDetails(error: unknown): AIErrorDetails | undefined {
  if (!(error instanceof Anthropic.APIError)) return undefined;
  return safeDetails({ status: error.status, type: error.type, requestId: error.requestID });
}

/**
 * `afterHeaders`: what the response headers said (the request id) when the
 * call failed after they arrived — e.g. the connection dropped mid-body,
 * where the error itself carries nothing.
 */
function toAIError(error: unknown, afterHeaders?: AIErrorDetails): AIError {
  if (error instanceof AIError) return error;
  const options = { cause: error, details: sdkDetails(error) ?? afterHeaders };
  if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AIError("TIMEOUT", TIMEOUT_MESSAGE, options);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AIError("RATE_LIMITED", "The AI provider is rate limiting requests.", options);
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AIError("NOT_CONFIGURED", "The AI provider rejected the credentials.", options);
  }
  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.UnprocessableEntityError ||
    error instanceof Anthropic.NotFoundError
  ) {
    return new AIError("REQUEST_REJECTED", "The AI provider rejected the request.", options);
  }
  // 5xx, 529 overloaded, connection failures and anything unexpected.
  return new AIError("UNAVAILABLE", "The AI provider is unavailable.", options);
}

/**
 * Runs one provider call bounded as a whole — response headers and body — by
 * `timeoutMs`, and maps its failure to an AIError. When the time is up, the
 * call's signal is aborted (the SDK passes it to fetch, which cancels the
 * request, also while the body is being read) and the attempt ends at once
 * with TIMEOUT, even if the fetch underneath ignored the abort. Whatever the
 * abort surfaced as (the SDK's APIUserAbortError, an AbortError from reading
 * the body) is a TIMEOUT, not UNAVAILABLE: retrying it would only wait as
 * long again.
 *
 * The provider's request id is kept as soon as the response headers arrive
 * (before the body is read), so a call that fails after them — a body that
 * stalls until the deadline, a connection that drops mid-body — still
 * reports the id the call can be looked up with. Only the SDK's APIPromise
 * exposes the headers early; any other promise just goes without.
 */
async function withAttemptDeadline<T>(timeoutMs: number, call: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const controller = new AbortController();
  let afterHeaders: AIErrorDetails | undefined;
  const timedOut = (cause?: unknown) => new AIError("TIMEOUT", TIMEOUT_MESSAGE, { cause, details: afterHeaders });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(timedOut());
    }, timeoutMs);
  });
  try {
    const pending = call(controller.signal);
    if (pending instanceof APIPromise) {
      // Asked before the call is awaited, so the id is kept before a failure of the body can surface.
      // A failure before the headers is the call's own (handled below): nothing to keep then.
      pending.asResponse().then(
        (response) => {
          afterHeaders = safeDetails({ requestId: response.headers.get("request-id") });
        },
        () => undefined,
      );
    }
    return await Promise.race([pending, expired]);
  } catch (error) {
    if (controller.signal.aborted) throw error instanceof AIError ? error : timedOut(error);
    throw toAIError(error, afterHeaders);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The SDK client, configured only from AIConfig. Everything the SDK would
 * otherwise read from the environment is pinned: the API host (not
 * ANTHROPIC_BASE_URL, which could send the key elsewhere), no bearer token
 * (not ANTHROPIC_AUTH_TOKEN), no webhook key, and log level "warn" (not
 * ANTHROPIC_LOG — "info"/"debug" would log requests, i.e. users' scripts).
 * ANTHROPIC_CUSTOM_HEADERS can't be switched off: it must not be set.
 * No SDK retries: a paid operation's retries and time budget are decided by its service.
 */
export function createAnthropicClient(config: AIConfig, options: { fetch?: typeof fetch } = {}): Anthropic {
  return new Anthropic({
    apiKey: config.apiKey,
    authToken: null,
    webhookKey: null,
    baseURL: ANTHROPIC_API_BASE_URL,
    logLevel: "warn",
    maxRetries: 0,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

export function createAnthropicProvider(config: AIConfig, client?: MessagesClient): AIProvider {
  const anthropic: MessagesClient = client ?? createAnthropicClient(config);

  return {
    name: "anthropic",
    model: config.model,

    async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
      const message: Anthropic.Message & { _request_id?: string | null } = await withAttemptDeadline(request.timeoutMs, (signal) =>
        anthropic.messages.create(
          {
            model: config.model,
            max_tokens: request.maxOutputTokens,
            ...(request.temperature === null ? {} : { temperature: request.temperature }),
            system: request.system,
            messages: [{ role: "user", content: request.prompt }],
            output_config: {
              format: { type: "json_schema", schema: zodOutputFormat(request.schema).schema },
              ...(request.effort === null ? {} : { effort: request.effort }),
            },
          },
          // `timeout` bounds the wait for the headers (the SDK's own timer); `signal` the whole call.
          { timeout: request.timeoutMs, maxRetries: 0, signal },
        ),
      );

      // A response arrived: it was billed, whatever happens next.
      const usage: AIUsage = { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
      const requestId = message._request_id;

      if (message.stop_reason === "refusal") {
        throw new AIError("REFUSED", "The model declined to analyze this material.", {
          usage,
          details: safeDetails({ type: message.stop_details?.category ?? undefined, requestId }),
        });
      }
      if (message.stop_reason === "max_tokens" || message.stop_reason === "model_context_window_exceeded") {
        throw new AIError("OUTPUT_TOO_LONG", "The model's output exceeded the limit.", {
          usage,
          details: safeDetails({ type: message.stop_reason, requestId }),
        });
      }

      const text = message.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");

      let output: unknown;
      try {
        output = JSON.parse(text);
      } catch (error) {
        throw new AIError("INVALID_OUTPUT", "The model's output was not valid JSON.", {
          cause: error,
          usage,
          details: safeDetails({ requestId }),
        });
      }

      return { output, model: message.model, usage };
    },
  };
}
