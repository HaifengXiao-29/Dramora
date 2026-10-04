import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import { ANTHROPIC_API_BASE_URL, type AIConfig } from "@/lib/ai/config";
import { AIError, safeDetails, type AIErrorDetails, type AIUsage } from "@/lib/ai/errors";
import type { AIProvider, StructuredRequest, StructuredResponse } from "@/lib/ai/provider";

/**
 * Claude adapter: the only module that imports the Anthropic SDK. Uses
 * structured outputs (output_config.format = JSON schema) for the shape of
 * the answer — the SDK keeps only types and required fields from the schema
 * and turns its limits and enums into descriptions, so the caller still
 * validates the result with Zod before using it.
 *
 * Failures carry what is safe to log (HTTP status, provider error type,
 * request id — never the provider's message or content) and, when a response
 * arrived, its token usage, so failed spend stays visible.
 */

type MessagesClient = Pick<Anthropic, "messages">;

/** Diagnostics of an SDK error: status, error type and request id only. */
function sdkDetails(error: unknown): AIErrorDetails | undefined {
  if (!(error instanceof Anthropic.APIError)) return undefined;
  return safeDetails({ status: error.status, type: error.type, requestId: error.requestID });
}

function toAIError(error: unknown): AIError {
  if (error instanceof AIError) return error;
  const options = { cause: error, details: sdkDetails(error) };
  if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AIError("TIMEOUT", "The AI request timed out.", options);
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
      let message: Anthropic.Message & { _request_id?: string | null };
      try {
        message = await anthropic.messages.create(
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
          { timeout: request.timeoutMs, maxRetries: 0 },
        );
      } catch (error) {
        throw toAIError(error);
      }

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
