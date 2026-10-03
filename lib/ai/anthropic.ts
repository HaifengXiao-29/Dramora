import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import type { AIConfig } from "@/lib/ai/config";
import { AIError } from "@/lib/ai/errors";
import type { AIProvider, StructuredRequest, StructuredResponse } from "@/lib/ai/provider";

/**
 * Claude adapter: the only module that imports the Anthropic SDK. Uses
 * structured outputs (output_config.format = JSON schema) so the model is
 * constrained to the operation's schema; the caller still validates the
 * result with Zod before using it.
 */

type MessagesClient = Pick<Anthropic, "messages">;

function toAIError(error: unknown): AIError {
  if (error instanceof AIError) return error;
  if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AIError("TIMEOUT", "The AI request timed out.", { cause: error });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AIError("RATE_LIMITED", "The AI provider is rate limiting requests.", { cause: error });
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AIError("NOT_CONFIGURED", "The AI provider rejected the credentials.", { cause: error });
  }
  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.UnprocessableEntityError ||
    error instanceof Anthropic.NotFoundError
  ) {
    return new AIError("REQUEST_REJECTED", "The AI provider rejected the request.", { cause: error });
  }
  // 5xx, 529 overloaded, connection failures and anything unexpected.
  return new AIError("UNAVAILABLE", "The AI provider is unavailable.", { cause: error });
}

export function createAnthropicProvider(config: AIConfig, client?: MessagesClient): AIProvider {
  // No SDK retries: a paid operation's retries and time budget are decided by its service.
  const anthropic: MessagesClient = client ?? new Anthropic({ apiKey: config.apiKey, maxRetries: 0 });

  return {
    name: "anthropic",
    model: config.model,

    async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
      let message: Anthropic.Message;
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

      if (message.stop_reason === "refusal") throw new AIError("REFUSED", "The model declined to analyze this material.");
      if (message.stop_reason === "max_tokens" || message.stop_reason === "model_context_window_exceeded") {
        throw new AIError("OUTPUT_TOO_LONG", "The model's output exceeded the limit.");
      }

      const text = message.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");

      let output: unknown;
      try {
        output = JSON.parse(text);
      } catch (error) {
        throw new AIError("INVALID_OUTPUT", "The model's output was not valid JSON.", { cause: error });
      }

      return {
        output,
        model: message.model,
        usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
      };
    },
  };
}
