import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { AIError, type AIErrorCode } from "@/lib/ai/errors";
import type { AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated, type SettlementStore } from "@/lib/ai/paid-operation";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import { CreditError } from "@/lib/credits/errors";
import type { refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import { logger } from "@/lib/logger";
import { FakeAIProvider } from "@/tests/support/fake-ai";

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
  deadlineMs: 100_000,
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

function setup(options: { config?: Partial<AIOperationConfig>; attemptMs?: number[] } = {}) {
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
    expect(provider.requests[1]).toEqual(provider.requests[0]);
    // Both attempts used tokens; both are counted.
    expect(result.usage).toEqual({ inputTokens: 2400, outputTokens: 1800 });
    expect(logger.warn).toHaveBeenCalledWith("testing.invalid_output", { attempt: 1, issues: ["items"] });
  });

  it("throws INVALID_OUTPUT after the last invalid attempt", async () => {
    const { provider, run } = setup();
    provider.respondWith({ items: "nope" }).respondWith({ items: ["a"] });

    await expectAIError(run(), "INVALID_OUTPUT");

    expect(provider.requests).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledTimes(2);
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
    expect(logger.warn).toHaveBeenCalledWith("testing.attempt_failed", { attempt: 1, code });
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
    const { provider, run } = setup({ attemptMs: [70_000] });
    provider.respondWith({}).respondWith(VALID);

    await run();

    expect(provider.requests.map((sent) => sent.timeoutMs)).toEqual([60_000, 30_000]);
  });

  it("caps the first attempt at the budget when the per-attempt timeout is longer", async () => {
    const { provider, run } = setup({ config: { timeoutMs: 500_000 } });
    provider.respondWith(VALID);
    await run();
    expect(provider.requests[0].timeoutMs).toBe(CONFIG.deadlineMs);
  });

  it("retries with exactly 20 s left, but not with less", async () => {
    {
      const { provider, run } = setup({ attemptMs: [80_000] });
      provider.respondWith({}).respondWith(VALID);
      await run();
      expect(provider.requests.map((sent) => sent.timeoutMs)).toEqual([60_000, 20_000]);
    }
    {
      const { provider, run } = setup({ attemptMs: [80_001] });
      provider.respondWith({});
      await expectAIError(run(), "INVALID_OUTPUT");
      expect(provider.requests).toHaveLength(1);
    }
    {
      const { provider, run } = setup({ attemptMs: [95_000] });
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
    for (const issue of issues) expect(issue).toMatch(/^items(\.\d)?$/);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(secret);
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

describe("createSettlement", () => {
  function setupSettlement() {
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
    });
    return { ...settlement, store, refundCredits: refundCreditsMock, calls };
  }

  const loggedEvents = (level: "warn" | "error") => vi.mocked(logger[level]).mock.calls.map(([event]) => event);

  describe("settleFailure", () => {
    it("records the failure first, then refunds with the run's reference, then marks it refunded", async () => {
      const { settleFailure, store, refundCredits: refund, calls } = setupSettlement();

      await expect(settleFailure(USER, RUN, "TIMEOUT", OLD_CLAIM, 1234)).resolves.toBe(true);

      expect(calls).toEqual(["markFailed", "refund", "markRefunded"]);
      expect(store.markFailed).toHaveBeenCalledWith(RUN, { errorCode: "TIMEOUT", refunded: false, latencyMs: 1234 });
      expect(refund).toHaveBeenCalledWith({
        userId: USER,
        referenceId: `thing:${RUN}`,
        description: "Refund: test operation did not complete",
        metadata: { thing_id: RUN, reason: "TIMEOUT" },
      });
      expect(store.markRefunded).toHaveBeenCalledWith(RUN);
      expect(logger.warn).toHaveBeenCalledWith("things.failed", { thingId: RUN, errorCode: "TIMEOUT", refunded: true });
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
      expect(logger.warn).toHaveBeenCalledWith("things.failed", { thingId: RUN, errorCode: "REFUSED", refunded: false });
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
      expect(logger.warn).toHaveBeenCalledWith("things.failed", { thingId: RUN, errorCode: "CREDITS_FAILED", refunded: false });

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
