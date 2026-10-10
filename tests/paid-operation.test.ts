import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { AIError, type AIErrorCode } from "@/lib/ai/errors";
import type { AIOperationConfig } from "@/lib/ai/operations";
import {
  CONTENT_REJECTION_CODES,
  COUNTED_FAILURES,
  ContentRejectedError,
  MIN_RETRY_MS,
  createAIQuota,
  createSettlement,
  generateValidated,
  repositoryError,
  type AIQuota,
  type AIQuotaDeps,
  type SettlementStore,
} from "@/lib/ai/paid-operation";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import { CreditError } from "@/lib/credits/errors";
import type { refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import { logger } from "@/lib/logger";
import { FakeAIProvider, FakeLimiter, createFakeQuota } from "@/tests/support/fake-ai";

/**
 * The building blocks every paid AI operation shares (lib/ai/paid-operation.ts),
 * tested on their own with a made-up operation — independent of the Drama
 * Analyzer and the Story Generator.
 */

const START = new Date("2026-10-03T12:00:00.000Z").getTime();
const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const RUN = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
/** Settlement clock: a run claimed long enough ago that "no charge" is final, and one just claimed. */
const SETTLE_NOW = new Date("2026-10-03T12:00:00.000Z");
const SETTLED_AFTER_MS = 6 * 60 * 1000;
const OLD_CLAIM = new Date(SETTLE_NOW.getTime() - SETTLED_AFTER_MS - 1000).toISOString();
const FRESH_CLAIM = new Date(SETTLE_NOW.getTime() - 1000).toISOString();

const CONFIG: AIOperationConfig = {
  promptVersion: "test-v1",
  schemaVersion: "test-v1",
  maxOutputTokens: 1_000,
  temperature: 0.4,
  effort: "low",
  timeoutMs: 60_000,
  deadlineMs: 150_000,
  maxAttempts: 2,
};

const schema = z.object({ items: z.array(z.string().max(20)).max(5) });
/** Stricter than the schema: exactly three items. */
const validate = (output: unknown) =>
  schema.refine((value) => value.items.length === 3, { path: ["items"], message: "Expected 3 items." }).safeParse(output);

const VALID = { items: ["a", "b", "c"] };

class ClockedProvider extends FakeAIProvider {
  constructor(private readonly onAnswer: () => void = () => {}) {
    super();
  }

  override async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
    this.onAnswer();
    return super.generateStructured(request);
  }
}

function setup(options: { config?: Partial<AIOperationConfig>; attemptMs?: number[]; logContext?: Record<string, string> } = {}) {
  const clock = { time: START };
  let attempt = 0;
  const provider = new ClockedProvider(() => {
    clock.time += options.attemptMs?.[attempt++] ?? 0;
  });
  const run = () =>
    generateValidated({
      provider,
      operation: "testOperation",
      config: { ...CONFIG, ...options.config },
      system: "System prompt.",
      prompt: "The prompt.",
      schema,
      validate,
      now: () => new Date(clock.time),
      logPrefix: "testing",
      ...(options.logContext ? { logContext: options.logContext } : {}),
    });
  return { provider, run, clock };
}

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
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

describe("generateValidated", () => {
  it("returns the validated output, the model and the usage of a single valid attempt", async () => {
    const { provider, run } = setup();
    provider.respondWith({ items: [" a ", "b", "c"], extra: true });

    await expect(run()).resolves.toEqual({
      output: { items: [" a ", "b", "c"] },
      model: "fake-model-1",
      usage: { inputTokens: 1200, outputTokens: 900 },
    });
    expect(provider.requests).toEqual([
      {
        operation: "testOperation",
        system: "System prompt.",
        prompt: "The prompt.",
        schema,
        maxOutputTokens: 1_000,
        temperature: 0.4,
        effort: "low",
        timeoutMs: 60_000,
      },
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("treats output that passes the schema but fails the stricter check as invalid, and retries once", async () => {
    const { provider, run } = setup();
    provider.respondWith({ items: ["a", "b"] }).respondWith(VALID);

    const result = await run();

    expect(result.output).toEqual(VALID);
    expect(provider.requests).toHaveLength(2);
    // The same request, with a correction note after the original prompt.
    const { prompt: retryPrompt, ...retry } = provider.requests[1];
    const { prompt: firstPrompt, ...first } = provider.requests[0];
    expect(retry).toEqual(first);
    expect(firstPrompt).toBe("The prompt.");
    expect(retryPrompt).toBe(
      [
        "The prompt.",
        "",
        "Your previous answer to this request was rejected because it broke the output schema:",
        "- items: Expected 3 items.",
        "Write the complete answer again from the start, keeping every field within the limits the schema describes (shorten or drop material rather than exceed a limit).",
      ].join("\n"),
    );
    // Both attempts used tokens; both are counted.
    expect(result.usage).toEqual({ inputTokens: 2400, outputTokens: 1800 });
    expect(logger.warn).toHaveBeenCalledWith("testing.invalid_output", {
      operation: "testOperation",
      attempt: 1,
      issues: ["items"],
      inputTokens: 1200,
      outputTokens: 900,
    });
  });

  it("names the schema rule a retry must fix, never the rejected content", async () => {
    const { provider, run } = setup();
    const secret = "SECRET-OUTPUT-MARKER";
    provider.respondWith({ items: [`${secret}-${"x".repeat(30)}`, "b"], [secret]: true }).respondWith(VALID);

    await run();

    const note = provider.requests[1].prompt.slice("The prompt.".length);
    expect(note).toContain("- items[0]: too long: at most 20 characters");
    expect(note).not.toContain(secret);
  });

  it("retries unparseable output with a JSON correction note", async () => {
    const { provider, run } = setup();
    provider.failWith("INVALID_OUTPUT").respondWith(VALID);

    await run();

    expect(provider.requests[1].prompt).toMatch(/^The prompt\.\n\nYour previous answer to this request was rejected because it was not valid JSON\./);
  });

  it("retries a transient failure with the original prompt", async () => {
    const { provider, run } = setup();
    provider.failWith("UNAVAILABLE").respondWith(VALID);

    await run();

    expect(provider.requests[1].prompt).toBe("The prompt.");
  });

  it("throws INVALID_OUTPUT after the last invalid attempt, with the tokens both attempts used", async () => {
    const { provider, run } = setup();
    provider.respondWith({ items: "nope" }).respondWith({ items: ["a"] });

    const error = await expectAIError(run(), "INVALID_OUTPUT");

    expect(provider.requests).toHaveLength(2);
    expect(error.usage).toEqual({ inputTokens: 2400, outputTokens: 1800 });
    expect(vi.mocked(logger.warn).mock.calls.map(([event]) => event)).toEqual([
      "testing.invalid_output",
      "testing.invalid_output",
      "testing.generation_failed",
    ]);
    expect(logger.warn).toHaveBeenLastCalledWith("testing.generation_failed", {
      operation: "testOperation",
      attempts: 2,
      code: "INVALID_OUTPUT",
      inputTokens: 2400,
      outputTokens: 1800,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("makes exactly maxAttempts attempts", async () => {
    for (const maxAttempts of [1, 3]) {
      const { provider, run } = setup({ config: { maxAttempts } });
      for (let i = 0; i < 5; i++) provider.respondWith({});
      await expectAIError(run(), "INVALID_OUTPUT");
      expect(provider.requests).toHaveLength(maxAttempts);
    }
  });

  it("never calls the provider with no attempts configured", async () => {
    const { provider, run } = setup({ config: { maxAttempts: 0 } });
    await expectAIError(run(), "INVALID_OUTPUT");
    expect(provider.requests).toHaveLength(0);
  });

  it.each<AIErrorCode>(["INVALID_OUTPUT", "UNAVAILABLE"])("retries a %s provider error once", async (code) => {
    const { provider, run } = setup();
    provider.failWith(code).respondWith(VALID);

    const result = await run();

    expect(result.output).toEqual(VALID);
    expect(provider.requests).toHaveLength(2);
    // The failed attempt reported no usage.
    expect(result.usage).toEqual({ inputTokens: 1200, outputTokens: 900 });
    expect(logger.warn).toHaveBeenCalledWith("testing.attempt_failed", { operation: "testOperation", attempt: 1, code });
  });

  it("adds the tokens of a failed attempt that got an answer to the run's usage", async () => {
    const { provider, run } = setup();
    provider.failWith("INVALID_OUTPUT", { inputTokens: 1000, outputTokens: 50 }).respondWith(VALID);

    const result = await run();

    expect(result.usage).toEqual({ inputTokens: 2200, outputTokens: 950 });
    expect(logger.warn).toHaveBeenCalledWith("testing.attempt_failed", {
      operation: "testOperation",
      attempt: 1,
      code: "INVALID_OUTPUT",
      inputTokens: 1000,
      outputTokens: 50,
    });
  });

  it.each<AIErrorCode>(["TIMEOUT", "RATE_LIMITED", "REFUSED", "OUTPUT_TOO_LONG", "NOT_CONFIGURED", "REQUEST_REJECTED"])(
    "doesn't retry a %s provider error",
    async (code) => {
      const { provider, run } = setup();
      provider.failWith(code).respondWith(VALID);

      await expectAIError(run(), code);

      expect(provider.requests).toHaveLength(1);
    },
  );

  it.each<AIErrorCode>(["TIMEOUT", "RATE_LIMITED", "UNAVAILABLE", "NOT_CONFIGURED", "REQUEST_REJECTED"])(
    "logs a provider failure (%s) at error level, with its safe diagnostics",
    async (code) => {
      const { provider, run } = setup({ config: { maxAttempts: 1 } });
      const failure = new AIError(code, "provider said: SECRET-PROVIDER-MESSAGE", {
        details: { status: 529, type: "overloaded_error", requestId: "req_011" },
      });
      vi.spyOn(provider, "generateStructured").mockRejectedValueOnce(failure);

      const error = await expectAIError(run(), code);

      // No answer arrived: the usage is unknown, not zero.
      expect(error.usage).toBeUndefined();
      expect(logger.error).toHaveBeenCalledWith("testing.generation_failed", {
        operation: "testOperation",
        attempts: 1,
        code,
        providerStatus: 529,
        providerErrorType: "overloaded_error",
        providerRequestId: "req_011",
      });
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("SECRET-PROVIDER-MESSAGE");
    },
  );

  it.each<AIErrorCode>(["REFUSED", "OUTPUT_TOO_LONG"])("logs the model's %s as a warning, with the tokens it used", async (code) => {
    const { provider, run } = setup();
    provider.failWith(code, { inputTokens: 900, outputTokens: 1_000 });

    const error = await expectAIError(run(), code);

    expect(error.usage).toEqual({ inputTokens: 900, outputTokens: 1_000 });
    expect(logger.warn).toHaveBeenCalledWith("testing.generation_failed", {
      operation: "testOperation",
      attempts: 1,
      code,
      inputTokens: 900,
      outputTokens: 1_000,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("rethrows an unexpected crash unchanged, without retrying", async () => {
    const { provider, run } = setup();
    const crash = new TypeError("Cannot read properties of undefined");
    provider.crashWith(crash).respondWith(VALID);

    await expect(run()).rejects.toBe(crash);
    expect(provider.requests).toHaveLength(1);
  });

  it("throws the last provider error when the retry fails the same way", async () => {
    const { provider, run } = setup();
    provider.failWith("UNAVAILABLE").failWith("UNAVAILABLE");
    await expectAIError(run(), "UNAVAILABLE");
    expect(provider.requests).toHaveLength(2);
  });

  it("gives a retry only the time left in the budget", async () => {
    const { provider, run } = setup({ attemptMs: [55_000], config: { timeoutMs: 100_000 } });
    provider.respondWith({}).respondWith(VALID);

    await run();

    expect(provider.requests.map((sent) => sent.timeoutMs)).toEqual([100_000, 95_000]);
  });

  it("caps the first attempt at the budget when the per-attempt timeout is longer", async () => {
    const { provider, run } = setup({ config: { timeoutMs: 500_000 } });
    provider.respondWith(VALID);
    await run();
    expect(provider.requests[0].timeoutMs).toBe(CONFIG.deadlineMs);
  });

  it("retries only with at least as much time left as the failed attempt took", async () => {
    // 150 s budget: an attempt of 75 s leaves exactly 75 s — enough; 75.001 s isn't.
    {
      const { provider, run } = setup({ attemptMs: [75_000] });
      provider.respondWith({}).respondWith(VALID);
      await run();
      expect(provider.requests.map((sent) => sent.timeoutMs)).toEqual([60_000, 60_000]);
    }
    {
      const { provider, run } = setup({ attemptMs: [75_001] });
      provider.respondWith({});
      const error = await expectAIError(run(), "INVALID_OUTPUT");
      expect(provider.requests).toHaveLength(1);
      // The skipped retry is logged, and the first attempt's tokens are still reported.
      expect(logger.warn).toHaveBeenCalledWith("testing.retry_skipped", {
        operation: "testOperation",
        attempt: 2,
        remainingMs: 74_999,
        lastAttemptMs: 75_001,
      });
      expect(error.usage).toEqual({ inputTokens: 1200, outputTokens: 900 });
    }
  });

  it(`retries with exactly ${MIN_RETRY_MS / 1000} s left after a quick failure, but not with less`, async () => {
    const budget = { deadlineMs: MIN_RETRY_MS + 10_000 };
    {
      const { provider, run } = setup({ attemptMs: [10_000], config: budget });
      provider.failWith("UNAVAILABLE").respondWith(VALID);
      await run();
      // The first attempt is capped at the (short) budget too.
      expect(provider.requests.map((sent) => sent.timeoutMs)).toEqual([MIN_RETRY_MS + 10_000, MIN_RETRY_MS]);
    }
    {
      const { provider, run } = setup({ attemptMs: [10_001], config: budget });
      provider.failWith("UNAVAILABLE");
      await expectAIError(run(), "UNAVAILABLE");
      expect(provider.requests).toHaveLength(1);
    }
  });

  it("logs invalid output by field path only (at most five), never the content", async () => {
    const { provider, run } = setup({ config: { maxAttempts: 1 } });
    const secret = "SECRET-OUTPUT-MARKER";
    provider.respondWith({ items: Array.from({ length: 8 }, () => `${secret}-${"x".repeat(30)}`) });

    await expectAIError(run(), "INVALID_OUTPUT");

    const [[event, details]] = vi.mocked(logger.warn).mock.calls;
    expect(event).toBe("testing.invalid_output");
    const { attempt, issues } = details as { attempt: number; issues: string[] };
    expect(attempt).toBe(1);
    expect(issues).toHaveLength(5);
    for (const issue of issues) expect(issue).toMatch(/^items(\[\d\])?$/);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(secret);
  });

  it("puts the run's ids on every line it logs, so a provider failure can be matched to the run and the user", async () => {
    const ids = { thingId: RUN, userId: USER };
    {
      const { provider, run } = setup({ logContext: ids });
      const failure = new AIError("UNAVAILABLE", "fake", { details: { status: 529, type: "overloaded_error", requestId: "req_first" } });
      vi.spyOn(provider, "generateStructured").mockRejectedValueOnce(failure);
      provider.respondWith({});

      await expectAIError(run(), "INVALID_OUTPUT");

      expect(vi.mocked(logger.warn).mock.calls).toEqual([
        [
          "testing.attempt_failed",
          {
            ...ids,
            operation: "testOperation",
            attempt: 1,
            code: "UNAVAILABLE",
            providerStatus: 529,
            providerErrorType: "overloaded_error",
            providerRequestId: "req_first",
          },
        ],
        ["testing.invalid_output", { ...ids, operation: "testOperation", attempt: 2, issues: ["items"], inputTokens: 1200, outputTokens: 900 }],
        ["testing.generation_failed", { ...ids, operation: "testOperation", attempts: 2, code: "INVALID_OUTPUT", inputTokens: 1200, outputTokens: 900 }],
      ]);
    }
    {
      vi.mocked(logger.warn).mockClear();
      const { provider, run } = setup({ logContext: ids, attemptMs: [75_001] });
      provider.respondWith({});

      await expectAIError(run(), "INVALID_OUTPUT");

      expect(logger.warn).toHaveBeenCalledWith("testing.retry_skipped", {
        ...ids,
        operation: "testOperation",
        attempt: 2,
        remainingMs: 74_999,
        lastAttemptMs: 75_001,
      });
    }
    {
      const { provider, run } = setup({ logContext: ids, config: { maxAttempts: 1 } });
      provider.failWith("TIMEOUT");

      await expectAIError(run(), "TIMEOUT");

      expect(logger.error).toHaveBeenCalledWith("testing.generation_failed", { ...ids, operation: "testOperation", attempts: 1, code: "TIMEOUT" });
    }
  });

  it("never lets the log context replace a line's own fields", async () => {
    const { provider, run } = setup({ logContext: { userId: USER, code: "FORGED", operation: "forged" }, config: { maxAttempts: 1 } });
    provider.failWith("REFUSED");

    await expectAIError(run(), "REFUSED");

    expect(logger.warn).toHaveBeenCalledWith("testing.generation_failed", { userId: USER, operation: "testOperation", attempts: 1, code: "REFUSED" });
  });

  it("logs the message of a root-level issue (no path)", async () => {
    const { provider, run } = setup({ config: { maxAttempts: 1 } });
    provider.respondWith("not an object");
    await expectAIError(run(), "INVALID_OUTPUT");
    const [[, details]] = vi.mocked(logger.warn).mock.calls;
    expect((details as { issues: string[] }).issues).toHaveLength(1);
    expect((details as { issues: string[] }).issues[0]).not.toBe("");
  });
});

describe("repositoryError", () => {
  it("knows exactly the database codes for a write refused because of its values", () => {
    expect([...CONTENT_REJECTION_CODES].sort()).toEqual(["22001", "22021", "22P02", "22P05", "23514", "PGRST102"]);
  });

  it.each([...CONTENT_REJECTION_CODES])("is a ContentRejectedError for %s, keeping the code and the message", (code) => {
    const error = repositoryError(`things repository markCompleted failed: ${code} refused`, code);

    expect(error).toBeInstanceOf(ContentRejectedError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "ContentRejectedError", code, message: `things repository markCompleted failed: ${code} refused` });
  });

  it.each([
    ["a unique violation", "23505"],
    ["a statement timeout", "57014"],
    ["a lost connection", "08006"],
    ["a serialization failure", "40001"],
    ["a PostgREST JWT error", "PGRST301"],
    ["an empty code", ""],
    ["no code", undefined],
  ])("is a plain Error for %s", (_name, code) => {
    const error = repositoryError("things repository markCompleted failed", code);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ContentRejectedError);
    expect(error.message).toBe("things repository markCompleted failed");
  });
});

describe("createSettlement", () => {
  function setupSettlement(quota?: Pick<AIQuota, "recordFailure">) {
    const calls: string[] = [];
    const store = {
      markFailed: vi.fn<SettlementStore["markFailed"]>(async () => {
        calls.push("markFailed");
        return true;
      }),
      markRefunded: vi.fn<SettlementStore["markRefunded"]>(async () => {
        calls.push("markRefunded");
      }),
    } satisfies SettlementStore;
    const refundCreditsMock = vi.fn<typeof refundCredits>(async (): Promise<CreditOperationResult> => {
      calls.push("refund");
      return { transactionId: "t", amount: 10, balance: 100, applied: true };
    });
    const settlement = createSettlement({
      store,
      refundCredits: refundCreditsMock,
      reference: (id) => `thing:${id}`,
      description: "Refund: test operation did not complete",
      idKey: "thing_id",
      logKey: "thingId",
      logPrefix: "things",
      now: () => SETTLE_NOW,
      chargeSettledAfterMs: SETTLED_AFTER_MS,
      quota,
    });
    return { ...settlement, store, refundCredits: refundCreditsMock, calls };
  }

  const loggedEvents = (level: "warn" | "error") => vi.mocked(logger[level]).mock.calls.map(([event]) => event);

  describe("settleFailure", () => {
    it("records the failure first, then refunds with the run's reference, then marks it refunded", async () => {
      const { settleFailure, store, refundCredits: refund, calls } = setupSettlement();

      await expect(settleFailure(USER, RUN, "TIMEOUT", OLD_CLAIM, 1234)).resolves.toBe(true);

      expect(calls).toEqual(["markFailed", "refund", "markRefunded"]);
      // No answer arrived (a timeout): no token counts are recorded.
      expect(store.markFailed).toHaveBeenCalledWith(RUN, { errorCode: "TIMEOUT", refunded: false, latencyMs: 1234 });
      expect(refund).toHaveBeenCalledWith({
        userId: USER,
        referenceId: `thing:${RUN}`,
        description: "Refund: test operation did not complete",
        metadata: { thing_id: RUN, reason: "TIMEOUT" },
      });
      expect(store.markRefunded).toHaveBeenCalledWith(RUN);
      expect(logger.warn).toHaveBeenCalledWith("things.failed", {
        thingId: RUN,
        userId: USER,
        errorCode: "TIMEOUT",
        refunded: true,
        latencyMs: 1234,
      });
    });

    it("records the tokens a failed run used on its row and in the log", async () => {
      const { settleFailure, store } = setupSettlement();

      await settleFailure(USER, RUN, "OUTPUT_TOO_LONG", OLD_CLAIM, 900, { inputTokens: 4000, outputTokens: 16_000 });

      expect(store.markFailed).toHaveBeenCalledWith(RUN, {
        errorCode: "OUTPUT_TOO_LONG",
        refunded: false,
        latencyMs: 900,
        inputTokens: 4000,
        outputTokens: 16_000,
      });
      expect(logger.warn).toHaveBeenCalledWith("things.failed", {
        thingId: RUN,
        userId: USER,
        errorCode: "OUTPUT_TOO_LONG",
        refunded: true,
        latencyMs: 900,
        inputTokens: 4000,
        outputTokens: 16_000,
      });
    });

    it("adds the provider failure's diagnostics to the failed line (not to the row)", async () => {
      const { settleFailure, store } = setupSettlement();
      const details = { status: 529, type: "overloaded_error", requestId: "req_011retry" };

      await settleFailure(USER, RUN, "UNAVAILABLE", OLD_CLAIM, 2500, undefined, details);

      expect(logger.warn).toHaveBeenCalledWith("things.failed", {
        thingId: RUN,
        userId: USER,
        errorCode: "UNAVAILABLE",
        refunded: true,
        latencyMs: 2500,
        providerStatus: 529,
        providerErrorType: "overloaded_error",
        providerRequestId: "req_011retry",
      });
      expect(store.markFailed).toHaveBeenCalledWith(RUN, { errorCode: "UNAVAILABLE", refunded: false, latencyMs: 2500 });
    });

    it("counts a recorded failure toward the user's failure budget (once, and only when it was recorded)", async () => {
      const recordFailure = vi.fn(async () => {});
      const { settleFailure, store } = setupSettlement({ recordFailure });

      await settleFailure(USER, RUN, "REFUSED", OLD_CLAIM);
      expect(recordFailure).toHaveBeenCalledExactlyOnceWith(USER, "REFUSED", { contentRejected: false });

      store.markFailed.mockResolvedValueOnce(false);
      await settleFailure(USER, RUN, "REFUSED", OLD_CLAIM);
      expect(recordFailure).toHaveBeenCalledTimes(1);
    });

    it("refunds nothing when the run was no longer processing (completed or settled elsewhere)", async () => {
      const { settleFailure, store, refundCredits: refund } = setupSettlement();
      store.markFailed.mockResolvedValueOnce(false);

      await expect(settleFailure(USER, RUN, "SAVE_FAILED", OLD_CLAIM)).resolves.toBe(false);

      expect(refund).not.toHaveBeenCalled();
      expect(store.markRefunded).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith("things.already_settled", { thingId: RUN, errorCode: "SAVE_FAILED" });
    });

    it("never throws and refunds nothing when the failure can't be recorded", async () => {
      const { settleFailure, store, refundCredits: refund } = setupSettlement();
      store.markFailed.mockRejectedValueOnce(new Error("connection reset"));

      await expect(settleFailure(USER, RUN, "TIMEOUT", OLD_CLAIM)).resolves.toBe(false);

      expect(refund).not.toHaveBeenCalled();
      expect(loggedEvents("error")).toEqual(["things.mark_failed_failed"]);
    });

    it("leaves the run failed-but-unrefunded when the refund doesn't go through", async () => {
      const { settleFailure, store, refundCredits: refund } = setupSettlement();
      refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

      await expect(settleFailure(USER, RUN, "REFUSED", OLD_CLAIM)).resolves.toBe(true);

      expect(store.markRefunded).not.toHaveBeenCalled();
      expect(loggedEvents("error")).toEqual(["things.refund_failed"]);
      expect(logger.warn).toHaveBeenCalledWith("things.failed", { thingId: RUN, userId: USER, errorCode: "REFUSED", refunded: false });
    });
  });

  describe("settleSaveFailure", () => {
    const USAGE = { inputTokens: 5000, outputTokens: 6000 };
    const rejected = () => repositoryError("things repository markCompleted failed: 22P05 unsupported Unicode escape sequence", "22P05");

    function setupWithQuota() {
      const { quota, limiter } = createFakeQuota();
      return { ...setupSettlement(quota), limiter };
    }

    it("settles a result the database refused (its content) as SAVE_FAILED, refunds it and counts it toward the failure budget", async () => {
      const { settleSaveFailure, store, refundCredits: refund, calls, limiter } = setupWithQuota();

      await expect(settleSaveFailure(USER, RUN, rejected(), OLD_CLAIM, 700, USAGE)).resolves.toBe(true);

      expect(calls).toEqual(["markFailed", "refund", "markRefunded"]);
      expect(store.markFailed).toHaveBeenCalledWith(RUN, {
        errorCode: "SAVE_FAILED",
        refunded: false,
        latencyMs: 700,
        inputTokens: 5000,
        outputTokens: 6000,
      });
      expect(refund).toHaveBeenCalledWith(expect.objectContaining({ referenceId: `thing:${RUN}`, metadata: { thing_id: RUN, reason: "SAVE_FAILED" } }));
      expect(limiter.used("aiFailures", USER)).toBe(1);
      expect(logger.warn).toHaveBeenCalledWith("things.failed", {
        thingId: RUN,
        userId: USER,
        errorCode: "SAVE_FAILED",
        refunded: true,
        contentRejected: true,
        latencyMs: 700,
        inputTokens: 5000,
        outputTokens: 6000,
      });
    });

    it.each([
      ["an outage or timeout", new Error("things repository markCompleted failed: 57014 canceling statement due to statement timeout")],
      ["a network failure", new TypeError("fetch failed")],
      ["no row updated (settled elsewhere)", null],
      ["a non-content database error", repositoryError("things repository markCompleted failed: 08006 connection failure", "08006")],
    ])("refunds but doesn't count a save that failed because of %s", async (_name, saveError) => {
      const { settleSaveFailure, refundCredits: refund, limiter } = setupWithQuota();

      await expect(settleSaveFailure(USER, RUN, saveError, OLD_CLAIM, 700, USAGE)).resolves.toBe(true);

      expect(refund).toHaveBeenCalledTimes(1);
      expect(limiter.used("aiFailures", USER)).toBe(0);
      expect(vi.mocked(logger.warn).mock.calls.find(([event]) => event === "things.failed")?.[1]).not.toHaveProperty("contentRejected");
    });

    it("never refunds or counts a run that was no longer processing (it completed, or was settled elsewhere)", async () => {
      const { settleSaveFailure, store, refundCredits: refund, limiter } = setupWithQuota();
      store.markFailed.mockResolvedValueOnce(false);

      await expect(settleSaveFailure(USER, RUN, rejected(), OLD_CLAIM, 700, USAGE)).resolves.toBe(false);

      expect(refund).not.toHaveBeenCalled();
      expect(limiter.used("aiFailures", USER)).toBe(0);
    });
  });

  describe("refund", () => {
    it("is settled when the refund goes through, and when there was no charge to refund", async () => {
      const { refund: settleRefund, store, refundCredits: refund } = setupSettlement();

      await expect(settleRefund(USER, RUN, "TIMEOUT", "retry_failed", FRESH_CLAIM)).resolves.toBe(true);
      refund.mockRejectedValueOnce(new CreditError("REFUND_NOT_ALLOWED"));
      await expect(settleRefund(USER, RUN, "CREDITS_FAILED", "retry_failed", OLD_CLAIM)).resolves.toBe(true);

      expect(store.markRefunded).toHaveBeenCalledTimes(2);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("keeps 'no charge to refund' pending while a just-claimed run's charge may still be landing", async () => {
      const { refund: settleRefund, settleFailure, store, refundCredits: refund } = setupSettlement();
      refund.mockRejectedValue(new CreditError("REFUND_NOT_ALLOWED"));

      // A charge request that failed ambiguously could still commit after the refund looked for it.
      await expect(settleRefund(USER, RUN, "CREDITS_FAILED", "retry_failed", FRESH_CLAIM)).resolves.toBe(false);
      await expect(settleFailure(USER, RUN, "CREDITS_FAILED", FRESH_CLAIM)).resolves.toBe(true);
      expect(store.markRefunded).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith("things.refund_deferred", { thingId: RUN });
      expect(logger.warn).toHaveBeenCalledWith("things.failed", {
        thingId: RUN,
        userId: USER,
        errorCode: "CREDITS_FAILED",
        refunded: false,
      });

      // Once the claim is older than any run can last, "no charge" is final.
      await expect(settleRefund(USER, RUN, "CREDITS_FAILED", "settle_refund_failed", OLD_CLAIM)).resolves.toBe(true);
      expect(store.markRefunded).toHaveBeenCalledWith(RUN);
    });

    it.each([
      ["a credit error", new CreditError("CREDITS_UNAVAILABLE")],
      ["an unexpected error", new Error("network")],
    ])("is not settled after %s, and logs the given failure event", async (_name, error) => {
      const { refund: settleRefund, store, refundCredits: refund } = setupSettlement();
      refund.mockRejectedValueOnce(error);

      await expect(settleRefund(USER, RUN, "TIMEOUT", "retry_failed", OLD_CLAIM)).resolves.toBe(false);

      expect(store.markRefunded).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith("things.retry_failed", { thingId: RUN, error });
    });

    it("is settled when the credits are back but the flag can't be set (set again next time)", async () => {
      const { refund: settleRefund, store } = setupSettlement();
      store.markRefunded.mockRejectedValueOnce(new Error("statement timeout"));

      await expect(settleRefund(USER, RUN, "TIMEOUT", "retry_failed", OLD_CLAIM)).resolves.toBe(true);

      expect(loggedEvents("error")).toEqual(["things.mark_refunded_failed"]);
    });
  });
});

describe("createAIQuota", () => {
  function setupQuota(running = 0, maxRunning = 3) {
    const limiter = new FakeLimiter();
    const counts = { running };
    const countRunning = vi.fn<AIQuotaDeps["countRunning"]>(async (_userId, cap) => Math.min(cap, counts.running));
    const quota = createAIQuota({ countRunning, limiter, maxRunning });
    return { quota, limiter, counts, countRunning };
  }

  describe("admit", () => {
    it("admits a run and counts it as an attempt", async () => {
      const { quota, limiter } = setupQuota(2);
      await expect(quota.admit(USER)).resolves.toBeNull();
      expect(limiter.used("aiAttempts", USER)).toBe(1);
    });

    it("refuses at the running limit, counting only up to just past it (bounded query)", async () => {
      const { quota, limiter, countRunning } = setupQuota(3);
      await expect(quota.admit(USER)).resolves.toBe("RUNNING_LIMIT");
      expect(countRunning).toHaveBeenCalledWith(USER, 4);
      expect(limiter.used("aiAttempts", USER)).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith("ai_quota.refused", { userId: USER, reason: "RUNNING_LIMIT" });
    });

    it("refuses when the failure budget is used up, without counting an attempt", async () => {
      const { quota, limiter } = setupQuota();
      limiter.setUsed("aiFailures", USER, limiter.limits.aiFailures);
      await expect(quota.admit(USER)).resolves.toBe("FAILURE_LIMIT");
      expect(limiter.used("aiAttempts", USER)).toBe(0);
    });

    it("refuses once the attempt limit is reached", async () => {
      const { quota, limiter } = setupQuota();
      limiter.limits.aiAttempts = 2;
      await expect(quota.admit(USER)).resolves.toBeNull();
      await expect(quota.admit(USER)).resolves.toBeNull();
      await expect(quota.admit(USER)).resolves.toBe("ATTEMPT_LIMIT");
      // Per user.
      await expect(quota.admit("another-user")).resolves.toBeNull();
    });

    it("fails open when the running runs can't be counted", async () => {
      const { quota, countRunning } = setupQuota();
      countRunning.mockRejectedValueOnce(new Error("connection reset"));
      await expect(quota.admit(USER)).resolves.toBeNull();
      expect(logger.error).toHaveBeenCalledWith("ai_quota.count_failed", { userId: USER, error: expect.any(Error) });
    });
  });

  describe("confirm", () => {
    it("allows the run's own claim up to the limit, and refuses past it", async () => {
      const { quota, counts } = setupQuota(3);
      await expect(quota.confirm(USER)).resolves.toBeNull();
      counts.running = 4;
      await expect(quota.confirm(USER)).resolves.toBe("RUNNING_LIMIT");
    });
  });

  describe("recordFailure", () => {
    it("counts exactly the failures the request itself can cause", () => {
      expect([...COUNTED_FAILURES].sort()).toEqual(["INVALID_OUTPUT", "OUTPUT_TOO_LONG", "REFUSED", "TIMEOUT"]);
    });

    it.each(["REFUSED", "OUTPUT_TOO_LONG", "INVALID_OUTPUT", "TIMEOUT"])("counts a %s failure", async (code) => {
      const { quota, limiter } = setupQuota();
      await quota.recordFailure(USER, code);
      expect(limiter.used("aiFailures", USER)).toBe(1);
    });

    it.each(["RATE_LIMITED", "UNAVAILABLE", "NOT_CONFIGURED", "REQUEST_REJECTED", "CREDITS_FAILED", "SAVE_FAILED", "INTERRUPTED", "INTERNAL"])(
      "doesn't count a %s failure (not caused by the request)",
      async (code) => {
        const { quota, limiter } = setupQuota();
        await quota.recordFailure(USER, code);
        expect(limiter.used("aiFailures", USER)).toBe(0);
      },
    );

    it("counts a result the database refused to store (contentRejected), but not any other save failure", async () => {
      const { quota, limiter } = setupQuota();
      await quota.recordFailure(USER, "SAVE_FAILED", { contentRejected: false });
      expect(limiter.used("aiFailures", USER)).toBe(0);

      await quota.recordFailure(USER, "SAVE_FAILED", { contentRejected: true });
      expect(limiter.used("aiFailures", USER)).toBe(1);
    });

    it("never throws", async () => {
      const { quota, limiter } = setupQuota();
      vi.spyOn(limiter, "consume").mockRejectedValueOnce(new Error("down"));
      await expect(quota.recordFailure(USER, "REFUSED")).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledWith("ai_quota.record_failure_failed", { userId: USER, error: expect.any(Error) });
    });
  });

  describe("admitEdit", () => {
    it("counts free edits per user and refuses once the daily limit is used", async () => {
      const { quota, limiter } = setupQuota();
      limiter.limits.episodeEdits = 1;
      await expect(quota.admitEdit(USER)).resolves.toBeNull();
      await expect(quota.admitEdit(USER)).resolves.toBe("EDIT_LIMIT");
    });
  });
});
