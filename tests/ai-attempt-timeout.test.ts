import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { createAnthropicClient, createAnthropicProvider } from "@/lib/ai/anthropic";
import type { AIConfig } from "@/lib/ai/config";
import { AIError } from "@/lib/ai/errors";
import type { AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated, type SettlementStore } from "@/lib/ai/paid-operation";
import type { refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import { createFakeQuota } from "@/tests/support/fake-ai";

/**
 * A provider response that stalls after its headers, end to end through the
 * blocks every paid AI operation is built from (the real Anthropic adapter
 * over a stalling fetch → generateValidated → createSettlement): the attempt
 * ends at its timeout as TIMEOUT, isn't retried, and the run is settled
 * exactly once — failed, refunded, one unit of the failure budget.
 */

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const RUN = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CLAIMED_AT = "2026-10-03T11:00:00.000Z";

const AI_CONFIG: AIConfig = { provider: "anthropic", model: "claude-test-model", apiKey: "sk-ant-test-key" };
const OPERATION: AIOperationConfig = {
  promptVersion: "test-v1",
  schemaVersion: "test-v1",
  maxOutputTokens: 1_000,
  temperature: null,
  effort: null,
  timeoutMs: 100,
  deadlineMs: 120_000,
  maxAttempts: 2,
};

/** Answers with 200 and the start of a JSON body, then nothing more (until its signal aborts, like a real fetch). */
function stalledBodyFetch() {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal as AbortSignal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"id":"msg_test","type":"message","content":[{"type":"text","text":"{\\"items'));
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "application/json", "request-id": "req_stalled" } });
  });
  return fetchImpl;
}

function setup() {
  const fetchImpl = stalledBodyFetch();
  const provider = createAnthropicProvider(AI_CONFIG, createAnthropicClient(AI_CONFIG, { fetch: fetchImpl as unknown as typeof fetch }));
  const status = { value: "processing" as "processing" | "failed", refunded: false };
  const store = {
    markFailed: vi.fn<SettlementStore["markFailed"]>(async () => {
      if (status.value !== "processing") return false;
      status.value = "failed";
      return true;
    }),
    markRefunded: vi.fn<SettlementStore["markRefunded"]>(async () => {
      status.refunded = true;
    }),
  } satisfies SettlementStore;
  const refund = vi.fn<typeof refundCredits>(async () => ({ transactionId: "t", amount: 10, balance: 100, applied: true }));
  const { quota, limiter } = createFakeQuota();
  const settlement = createSettlement({
    store,
    refundCredits: refund,
    reference: (id) => `thing:${id}`,
    description: "Refund: test operation did not complete",
    idKey: "thing_id",
    logKey: "thingId",
    logPrefix: "things",
    now: () => new Date("2026-10-03T12:00:00.000Z"),
    chargeSettledAfterMs: 6 * 60 * 1000,
    quota,
  });
  const generate = () =>
    generateValidated({
      provider,
      operation: "testOperation",
      config: OPERATION,
      system: "System prompt.",
      prompt: "The prompt.",
      schema: z.object({ items: z.array(z.string()) }),
      validate: (output) => z.object({ items: z.array(z.string()) }).safeParse(output),
      now: () => new Date(),
      logPrefix: "things",
      logContext: { thingId: RUN, userId: USER },
    });
  return { fetchImpl, generate, settlement, store, refund, limiter, status };
}

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

describe("a provider response that stalls after its headers", () => {
  it(
    "ends the run's attempt at its timeout with TIMEOUT, without a retry, and settles the run once",
    async () => {
      const { fetchImpl, generate, settlement, store, refund, limiter, status } = setup();
      const started = performance.now();

      const error = await generate().then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(performance.now() - started).toBeLessThan(1_000);
      expect(error).toBeInstanceOf(AIError);
      expect(error).toMatchObject({ code: "TIMEOUT" });
      const failure = error as AIError;
      expect(failure.usage).toBeUndefined();
      // The headers came before the body stalled: their request id is kept for support.
      expect(failure.details).toEqual({ requestId: "req_stalled" });
      // A timeout isn't retried: the second attempt would only wait as long again.
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith("things.generation_failed", {
        thingId: RUN,
        userId: USER,
        operation: "testOperation",
        attempts: 1,
        code: "TIMEOUT",
        providerRequestId: "req_stalled",
      });

      // As the services settle it — and again, as the stale sweep or a retry would.
      await expect(settlement.settleFailure(USER, RUN, failure.code, CLAIMED_AT, 100, failure.usage, failure.details)).resolves.toBe(true);
      await expect(settlement.settleFailure(USER, RUN, "INTERRUPTED", CLAIMED_AT)).resolves.toBe(false);

      expect(store.markFailed).toHaveBeenCalledWith(RUN, { errorCode: "TIMEOUT", refunded: false, latencyMs: 100 });
      expect(refund).toHaveBeenCalledExactlyOnceWith({
        userId: USER,
        referenceId: `thing:${RUN}`,
        description: "Refund: test operation did not complete",
        metadata: { thing_id: RUN, reason: "TIMEOUT" },
      });
      expect(status).toEqual({ value: "failed", refunded: true });
      expect(limiter.used("aiFailures", USER)).toBe(1);
      expect(vi.mocked(logger.warn).mock.calls.filter(([event]) => event === "things.failed")).toEqual([
        [
          "things.failed",
          { thingId: RUN, userId: USER, errorCode: "TIMEOUT", refunded: true, latencyMs: 100, providerRequestId: "req_stalled" },
        ],
      ]);
    },
    // Unbounded, the stalled body would hang until the route's maxDuration.
    2_000,
  );
});
