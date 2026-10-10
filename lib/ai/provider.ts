import type { z } from "zod";

/**
 * The boundary between the application and AI vendors. Application code
 * depends only on this interface; vendor SDKs live in adapters (anthropic.ts).
 * Model, limits and prompts are decided by the server (lib/ai/config.ts,
 * lib/ai/operations.ts) — never by the client.
 */

/** How much the model reasons before answering; reasoning counts toward maxOutputTokens. */
export type ReasoningEffort = "low" | "medium" | "high";

export type StructuredRequest = {
  /** Which operation this is (for logs). */
  operation: string;
  system: string;
  prompt: string;
  /** Output schema. The adapter constrains the model to it where supported. */
  schema: z.ZodType;
  maxOutputTokens: number;
  /** null = the model's default. */
  temperature: number | null;
  /** null = the model's default. */
  effort: ReasoningEffort | null;
  /**
   * For this one attempt as a whole — waiting for the response and reading
   * it — after which the adapter throws TIMEOUT. Adapters make no retries of
   * their own (callers decide).
   */
  timeoutMs: number;
};

export type StructuredResponse = {
  /** Parsed JSON as returned by the model — callers must validate it. */
  output: unknown;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
};

export interface AIProvider {
  readonly name: string;
  readonly model: string;
  /** Throws AIError for every failure. */
  generateStructured(request: StructuredRequest): Promise<StructuredResponse>;
}
