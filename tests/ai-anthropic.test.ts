import Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAnthropicProvider } from "@/lib/ai/anthropic";
import type { AIConfig } from "@/lib/ai/config";
import { AIError, type AIErrorCode } from "@/lib/ai/errors";
import type { StructuredRequest } from "@/lib/ai/provider";
import { dramaAnalysisSchema } from "@/lib/ai/schemas/drama-analysis";
import { sampleAnalysis } from "@/tests/support/fake-ai";

type MessagesClient = NonNullable<Parameters<typeof createAnthropicProvider>[1]>;

const config: AIConfig = { provider: "anthropic", model: "claude-test-model", apiKey: "sk-ant-test-key" };

const request = (overrides: Partial<StructuredRequest> = {}): StructuredRequest => ({
  operation: "analyzeDrama",
  system: "You are a story analyst.",
  prompt: "Analyze <source>\ntext\n</source>",
  schema: dramaAnalysisSchema,
  maxOutputTokens: 8000,
  temperature: null,
  effort: null,
  timeoutMs: 75_000,
  ...overrides,
});

/** A minimal Messages API response (only the fields the adapter reads). */
function message(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-test-model-20261001",
    content: [{ type: "text", text: JSON.stringify(sampleAnalysis()), citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1500, output_tokens: 1100 },
    ...overrides,
  };
}

const create = vi.fn();
const client = { messages: { create } } as unknown as MessagesClient;
const provider = () => createAnthropicProvider(config, client);

async function expectAIError(promise: Promise<unknown>, code: AIErrorCode) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AIError);
  expect(error).toMatchObject({ code });
  return error as AIError;
}

beforeEach(() => {
  create.mockReset();
  create.mockResolvedValue(message());
});

describe("createAnthropicProvider", () => {
  it("identifies itself with the configured model", () => {
    const anthropic = provider();
    expect(anthropic.name).toBe("anthropic");
    expect(anthropic.model).toBe("claude-test-model");
  });

  it("sends the configured model, limits, system prompt and a JSON-schema output format", async () => {
    await provider().generateStructured(request());

    expect(create).toHaveBeenCalledTimes(1);
    const [body, options] = create.mock.calls[0];
    expect(body).toMatchObject({
      model: "claude-test-model",
      max_tokens: 8000,
      system: "You are a story analyst.",
      messages: [{ role: "user", content: "Analyze <source>\ntext\n</source>" }],
      output_config: { format: { type: "json_schema" } },
    });
    // No SDK retries: the calling service owns retries and the time budget.
    expect(options).toEqual({ timeout: 75_000, maxRetries: 0 });

    const schema = body.output_config.format.schema;
    expect(schema).toMatchObject({ type: "object" });
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining(["overview", "structure", "characters", "retention", "pacing", "limitations"]),
    );
  });

  it("sends the operation's reasoning effort inside output_config, next to the format", async () => {
    await provider().generateStructured(request({ effort: "low" }));
    const body = create.mock.calls[0][0];
    expect(body.output_config).toMatchObject({ effort: "low", format: { type: "json_schema" } });
    expect(body).not.toHaveProperty("thinking");
  });

  it("omits effort when the operation uses the model default", async () => {
    await provider().generateStructured(request({ effort: null }));
    expect(create.mock.calls[0][0].output_config).not.toHaveProperty("effort");
  });

  it("omits temperature when the operation uses the model default", async () => {
    await provider().generateStructured(request({ temperature: null }));
    expect(create.mock.calls[0][0]).not.toHaveProperty("temperature");
  });

  it("sends an explicit temperature when one is set", async () => {
    await provider().generateStructured(request({ temperature: 0.4 }));
    expect(create.mock.calls[0][0]).toMatchObject({ temperature: 0.4 });
  });

  it("never sends the API key or anything but the request to the messages API", async () => {
    await provider().generateStructured(request());
    expect(JSON.stringify(create.mock.calls[0])).not.toContain(config.apiKey);
    expect(Object.keys(create.mock.calls[0][0]).sort()).toEqual(
      ["max_tokens", "messages", "model", "output_config", "system"].sort(),
    );
  });

  it("parses the JSON text and reports the model and token usage", async () => {
    const response = await provider().generateStructured(request());
    expect(response).toEqual({
      output: sampleAnalysis(),
      model: "claude-test-model-20261001",
      usage: { inputTokens: 1500, outputTokens: 1100 },
    });
  });

  it("joins text blocks and ignores other block types", async () => {
    const json = JSON.stringify({ ok: true, list: [1, 2] });
    create.mockResolvedValue(
      message({
        content: [
          { type: "thinking", thinking: "{not json", signature: "sig" },
          { type: "text", text: json.slice(0, 10), citations: null },
          { type: "text", text: json.slice(10), citations: null },
        ],
      }),
    );
    expect((await provider().generateStructured(request())).output).toEqual({ ok: true, list: [1, 2] });
  });

  it("returns parsed but unvalidated output (validation is the caller's job)", async () => {
    create.mockResolvedValue(message({ content: [{ type: "text", text: '{"unexpected":1}', citations: null }] }));
    expect((await provider().generateStructured(request())).output).toEqual({ unexpected: 1 });
  });

  it("maps a refusal to REFUSED", async () => {
    create.mockResolvedValue(message({ stop_reason: "refusal", content: [] }));
    await expectAIError(provider().generateStructured(request()), "REFUSED");
  });

  it.each(["max_tokens", "model_context_window_exceeded"])("maps stop_reason %s to OUTPUT_TOO_LONG", async (reason) => {
    create.mockResolvedValue(message({ stop_reason: reason, content: [{ type: "text", text: '{"overview":', citations: null }] }));
    await expectAIError(provider().generateStructured(request()), "OUTPUT_TOO_LONG");
  });

  it.each([
    ["prose", "Here is my analysis: the story is great."],
    ["truncated JSON", '{"overview": {"title": "Signed'],
    ["an empty response", ""],
  ])("maps %s to INVALID_OUTPUT", async (_label, text) => {
    create.mockResolvedValue(message({ content: text ? [{ type: "text", text, citations: null }] : [] }));
    const error = await expectAIError(provider().generateStructured(request()), "INVALID_OUTPUT");
    expect(error.cause).toBeInstanceOf(SyntaxError);
  });

  const headers = () => new Headers({ "request-id": "req_test" });
  const sdkErrors: Array<[string, () => unknown, AIErrorCode]> = [
    ["429 rate limit", () => Anthropic.APIError.generate(429, { error: { type: "rate_limit_error" } }, "slow down", headers()), "RATE_LIMITED"],
    ["RateLimitError", () => new Anthropic.RateLimitError(429, undefined, "slow down", headers()), "RATE_LIMITED"],
    ["connection timeout", () => new Anthropic.APIConnectionTimeoutError(), "TIMEOUT"],
    ["abort", () => new Anthropic.APIUserAbortError(), "TIMEOUT"],
    ["401 authentication", () => Anthropic.APIError.generate(401, { error: { type: "authentication_error" } }, "bad key", headers()), "NOT_CONFIGURED"],
    ["403 permission", () => Anthropic.APIError.generate(403, undefined, "forbidden", headers()), "NOT_CONFIGURED"],
    ["400 bad request", () => Anthropic.APIError.generate(400, { error: { type: "invalid_request_error" } }, "bad", headers()), "REQUEST_REJECTED"],
    ["404 unknown model", () => Anthropic.APIError.generate(404, undefined, "no such model", headers()), "REQUEST_REJECTED"],
    ["422 unprocessable", () => Anthropic.APIError.generate(422, undefined, "unprocessable", headers()), "REQUEST_REJECTED"],
    ["500 server error", () => Anthropic.APIError.generate(500, undefined, "boom", headers()), "UNAVAILABLE"],
    ["529 overloaded", () => Anthropic.APIError.generate(529, { error: { type: "overloaded_error" } }, "overloaded", headers()), "UNAVAILABLE"],
    ["connection error", () => new Anthropic.APIConnectionError({ message: "ECONNRESET" }), "UNAVAILABLE"],
    ["unexpected error", () => new TypeError("fetch failed"), "UNAVAILABLE"],
  ];

  it.each(sdkErrors)("maps SDK error (%s) to its AI error code", async (_label, makeError, code) => {
    const sdkError = makeError();
    create.mockRejectedValue(sdkError);
    const error = await expectAIError(provider().generateStructured(request()), code);
    expect(error.cause).toBe(sdkError);
  });

  it("passes AIErrors through unchanged", async () => {
    const original = new AIError("REFUSED", "already mapped");
    create.mockRejectedValue(original);
    expect(await expectAIError(provider().generateStructured(request()), "REFUSED")).toBe(original);
  });

  it("builds a real SDK client when none is injected (no request is made)", () => {
    const anthropic = createAnthropicProvider(config);
    expect(anthropic.model).toBe("claude-test-model");
  });
});
