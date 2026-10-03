import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import type { AIErrorCode } from "@/lib/ai/errors";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import { ANALYZER_SYSTEM_PROMPT } from "@/lib/ai/prompts/analyze-drama";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import { dramaAnalysisSchema } from "@/lib/ai/schemas/drama-analysis";
import { AnalyzerError, type AnalyzerErrorCode } from "@/lib/analyzer/errors";
import type { AnalysisRequestRow, AnalyzerRepository, NewAnalysisRequest } from "@/lib/analyzer/repository";
import { createAnalyzerService, type AnalyzeRequest } from "@/lib/analyzer/service";
import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { CreditError } from "@/lib/credits/errors";
import type { deductCredits, refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import { logger } from "@/lib/logger";
import type { Json } from "@/types/database";
import { SAMPLE_SOURCE } from "@/tests/support/drama-source";
import { FakeAIProvider, sampleAnalysis } from "@/tests/support/fake-ai";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const COST = CREDIT_COSTS.ANALYZE_DRAMA;
const START = new Date("2026-10-03T12:00:00.000Z").getTime();
const MINUTE = 60_000;

// ------------------------------------------------------------------ fakes

/** FakeAIProvider with a hook that runs before each answer (to move the clock or race other work). */
class HookedProvider extends FakeAIProvider {
  beforeAnswer: (() => Promise<void> | void) | null = null;

  override async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
    await this.beforeAnswer?.();
    return super.generateStructured(request);
  }
}

type StoredRow = AnalysisRequestRow & {
  request_id: string;
  request: NewAnalysisRequest | null;
  analysis: Json | null;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
};

/** In-memory drama_analyses with the same guarded transitions as lib/analyzer/repository.ts. */
function createFakeRepo(now: () => Date) {
  const rows = new Map<string, StoredRow>();
  const stamp = () => now().toISOString();
  const view = (row: StoredRow): AnalysisRequestRow => ({
    id: row.id,
    user_id: row.user_id,
    status: row.status,
    error_code: row.error_code,
    credits_charged: row.credits_charged,
    credits_refunded: row.credits_refunded,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });

  const repo = {
    claimRequest: vi.fn<AnalyzerRepository["claimRequest"]>(async (request) => {
      for (const row of rows.values()) {
        if (row.user_id === request.userId && row.request_id === request.requestId) return null;
      }
      const row: StoredRow = {
        id: randomUUID(),
        user_id: request.userId,
        request_id: request.requestId,
        status: "processing",
        error_code: null,
        credits_charged: request.creditsCharged,
        credits_refunded: false,
        created_at: stamp(),
        updated_at: stamp(),
        request,
        analysis: null,
        model: request.model,
        input_tokens: null,
        output_tokens: null,
        latency_ms: null,
      };
      rows.set(row.id, row);
      return view(row);
    }),
    findByRequest: vi.fn<AnalyzerRepository["findByRequest"]>(async (userId, requestId) => {
      for (const row of rows.values()) {
        if (row.user_id === userId && row.request_id === requestId) return view(row);
      }
      return null;
    }),
    findById: vi.fn<AnalyzerRepository["findById"]>(async (userId, id) => {
      const row = rows.get(id);
      return row && row.user_id === userId ? view(row) : null;
    }),
    deleteUnstarted: vi.fn<AnalyzerRepository["deleteUnstarted"]>(async (id) => {
      if (rows.get(id)?.status === "processing") rows.delete(id);
    }),
    markCompleted: vi.fn<AnalyzerRepository["markCompleted"]>(async (id, result) => {
      const row = rows.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "completed",
        analysis: result.analysis,
        model: result.model,
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        latency_ms: result.latencyMs,
        updated_at: stamp(),
      });
      return true;
    }),
    markFailed: vi.fn<AnalyzerRepository["markFailed"]>(async (id, failure) => {
      const row = rows.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "failed",
        error_code: failure.errorCode,
        credits_refunded: failure.refunded,
        latency_ms: failure.latencyMs ?? null,
        updated_at: stamp(),
      });
      return true;
    }),
    markRefunded: vi.fn<AnalyzerRepository["markRefunded"]>(async (id) => {
      const row = rows.get(id);
      if (row?.status === "failed") Object.assign(row, { credits_refunded: true, updated_at: stamp() });
    }),
    findUnsettled: vi.fn<AnalyzerRepository["findUnsettled"]>(async (userId, staleBefore) =>
      [...rows.values()]
        .filter(
          (row) =>
            row.user_id === userId &&
            ((row.status === "processing" && new Date(row.updated_at).getTime() < staleBefore.getTime()) ||
              (row.status === "failed" && !row.credits_refunded)),
        )
        .map(view),
    ),
    findCompletedAnalysis: vi.fn<AnalyzerRepository["findCompletedAnalysis"]>(async (userId, id) => {
      const row = rows.get(id);
      return row?.user_id === userId && row.status === "completed" ? (row.analysis ?? null) : null;
    }),
  } satisfies AnalyzerRepository;

  /** Inserts an existing row (as if written by an earlier request). */
  function seed(fields: Partial<StoredRow> & Pick<StoredRow, "status">): StoredRow {
    const row: StoredRow = {
      id: randomUUID(),
      user_id: USER,
      request_id: randomUUID(),
      error_code: null,
      credits_charged: COST,
      credits_refunded: false,
      created_at: stamp(),
      updated_at: stamp(),
      request: null,
      analysis: null,
      model: "fake-model-1",
      input_tokens: null,
      output_tokens: null,
      latency_ms: null,
      ...fields,
    };
    rows.set(row.id, row);
    return row;
  }

  return { repo, rows, seed };
}

/** A tiny ledger: per-user balances, charges by reference, idempotent refunds. */
function createFakeCredits(initialBalance: number) {
  const balances = new Map<string, number>();
  const charges = new Map<string, { userId: string; amount: number; refunded: boolean }>();
  const balance = (userId: string) => balances.get(userId) ?? initialBalance;
  const result = (userId: string, amount: number, applied: boolean): CreditOperationResult => ({
    transactionId: randomUUID(),
    amount,
    balance: balance(userId),
    applied,
  });

  const deduct = vi.fn<typeof deductCredits>(async (input) => {
    const existing = charges.get(input.referenceId);
    if (existing) return result(input.userId, -existing.amount, false);
    if (balance(input.userId) < input.amount) throw new CreditError("INSUFFICIENT_CREDITS");
    balances.set(input.userId, balance(input.userId) - input.amount);
    charges.set(input.referenceId, { userId: input.userId, amount: input.amount, refunded: false });
    return result(input.userId, -input.amount, true);
  });

  const refund = vi.fn<typeof refundCredits>(async (input) => {
    const charge = charges.get(input.referenceId);
    if (!charge || charge.userId !== input.userId) throw new CreditError("REFUND_NOT_ALLOWED");
    if (charge.refunded) return result(input.userId, charge.amount, false);
    charge.refunded = true;
    balances.set(input.userId, balance(input.userId) + charge.amount);
    return result(input.userId, charge.amount, true);
  });

  /** Records a charge made by an earlier request. */
  function seedCharge(analysisId: string, userId = USER, amount = COST) {
    balances.set(userId, balance(userId) - amount);
    charges.set(`analysis:${analysisId}`, { userId, amount, refunded: false });
  }

  return {
    deduct,
    refund,
    balance,
    seedCharge,
    setBalance: (userId: string, value: number) => balances.set(userId, value),
    refundedReferences: () => [...charges].filter(([, charge]) => charge.refunded).map(([reference]) => reference),
  };
}

function setup(options: { balance?: number; provider?: HookedProvider | null } = {}) {
  const clock = { time: START };
  const now = () => new Date(clock.time);
  const provider = options.provider === undefined ? new HookedProvider() : options.provider;
  const store = createFakeRepo(now);
  const credits = createFakeCredits(options.balance ?? 100);
  const service = createAnalyzerService({
    provider: () => provider,
    repo: store.repo,
    deductCredits: credits.deduct,
    refundCredits: credits.refund,
    now,
  });
  return { service, provider: provider as HookedProvider, store, credits, clock };
}

const request = (overrides: Partial<AnalyzeRequest> = {}): AnalyzeRequest => ({
  userId: USER,
  requestId: randomUUID(),
  projectId: null,
  title: "Signed in Rain",
  sourceKind: "transcript",
  genre: "romance",
  sourceText: SAMPLE_SOURCE,
  ...overrides,
});

async function expectAnalyzerError(promise: Promise<unknown>, code: AnalyzerErrorCode) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AnalyzerError);
  expect(error).toMatchObject({ code });
  return error as AnalyzerError;
}

const loggedEvents = (level: "info" | "warn" | "error") => vi.mocked(logger[level]).mock.calls.map(([event]) => event);

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

// ------------------------------------------------------------------ tests

describe("analyze — success", () => {
  it("charges once, generates, validates and saves a completed analysis", async () => {
    const { service, store, credits } = setup();

    const outcome = await service.analyze(request());

    expect(outcome).toEqual({ analysisId: expect.any(String), status: "completed", replayed: false });
    const id = outcome.analysisId;
    expect(store.rows.get(id)).toMatchObject({
      status: "completed",
      error_code: null,
      credits_charged: COST,
      credits_refunded: false,
      analysis: sampleAnalysis(),
      model: "fake-model-1",
      input_tokens: 1200,
      output_tokens: 900,
    });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: COST,
      referenceId: `analysis:${id}`,
      type: "generation",
      description: "Drama analysis",
      metadata: { analysis_id: id, operation: "analyze_drama" },
    });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(100 - COST);
    expect(loggedEvents("info")).toContain("analyzer.completed");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("records the request with the server's cost, provider, model and versions", async () => {
    const { service, store } = setup();
    const input = request({ projectId: "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d", genre: null, sourceKind: "script" });

    await service.analyze(input);

    expect(store.repo.claimRequest).toHaveBeenCalledWith({
      userId: USER,
      requestId: input.requestId,
      projectId: "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d",
      title: "Signed in Rain",
      sourceKind: "script",
      genre: null,
      sourceText: SAMPLE_SOURCE,
      creditsCharged: COST,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.analyzeDrama.promptVersion,
      schemaVersion: AI_OPERATIONS.analyzeDrama.schemaVersion,
    });
  });

  it("sends the fenced prompt with the operation's schema and limits", async () => {
    const { service, provider } = setup();

    await service.analyze(request());

    expect(provider.requests).toHaveLength(1);
    const [sent] = provider.requests;
    expect(sent).toMatchObject({
      operation: "analyzeDrama",
      system: ANALYZER_SYSTEM_PROMPT,
      maxOutputTokens: AI_OPERATIONS.analyzeDrama.maxOutputTokens,
      temperature: AI_OPERATIONS.analyzeDrama.temperature,
      effort: AI_OPERATIONS.analyzeDrama.effort,
      timeoutMs: AI_OPERATIONS.analyzeDrama.timeoutMs,
    });
    expect(sent.schema).toBe(dramaAnalysisSchema);
    expect(sent.prompt).toContain(`<source>\n${SAMPLE_SOURCE}\n</source>`);
    expect(sent.prompt).toContain('Title given by the user: "Signed in Rain"');
    expect(sent.prompt).toContain('Genre given by the user: "romance"');
  });

  it("ignores any cost, model or provider smuggled into the request", async () => {
    const { service, store, credits } = setup();
    const smuggled = { ...request(), amount: 1, creditsCharged: 0, model: "cheap-model", provider: "free" } as AnalyzeRequest;

    await service.analyze(smuggled);

    expect(credits.deduct).toHaveBeenCalledWith(expect.objectContaining({ amount: COST }));
    expect(store.repo.claimRequest).toHaveBeenCalledWith(
      expect.objectContaining({ creditsCharged: COST, model: "fake-model-1", provider: "fake" }),
    );
    expect(credits.balance(USER)).toBe(100 - COST);
  });

  it("records latency from the server clock", async () => {
    const { service, provider, store, clock } = setup();
    provider.beforeAnswer = () => {
      clock.time += 1500;
    };

    const { analysisId } = await service.analyze(request());

    expect(store.rows.get(analysisId)?.latency_ms).toBe(1500);
  });

  it("retries once when the output fails validation, and sums the usage of both attempts", async () => {
    const { service, provider, store, credits } = setup();
    provider.respondWith({ overview: { title: "Only a title" } }).respondWith(sampleAnalysis());

    const outcome = await service.analyze(request());

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1].prompt).toBe(provider.requests[0].prompt);
    expect(store.rows.get(outcome.analysisId)).toMatchObject({ input_tokens: 2400, output_tokens: 1800 });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("analyzer.invalid_output", expect.objectContaining({ attempt: 1 }));
  });
});

describe("analyze — refused before charging", () => {
  it("is unavailable without a configured provider, and records or charges nothing", async () => {
    const { service, store, credits } = setup({ provider: null });

    await expectAnalyzerError(service.analyze(request()), "ANALYZER_UNAVAILABLE");

    expect(store.repo.claimRequest).not.toHaveBeenCalled();
    expect(store.rows.size).toBe(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("rejects insufficient credits: deletes the request, never calls the AI, refunds nothing", async () => {
    const { service, provider, store, credits } = setup({ balance: COST - 1 });

    await expectAnalyzerError(service.analyze(request()), "INSUFFICIENT_CREDITS");

    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect(store.rows.size).toBe(0);
    expect(provider.requests).toHaveLength(0);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(COST - 1);
  });

  it("lets the same request be submitted again after topping up", async () => {
    const { service, credits } = setup({ balance: 0 });
    const input = request();

    await expectAnalyzerError(service.analyze(input), "INSUFFICIENT_CREDITS");
    credits.setBalance(USER, 50);
    const outcome = await service.analyze(input);

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(credits.balance(USER)).toBe(50 - COST);
  });

  it("still reports insufficient credits when the unstarted request can't be deleted", async () => {
    const { service, provider, store } = setup({ balance: 0 });
    store.repo.deleteUnstarted.mockRejectedValueOnce(new Error("connection reset"));

    await expectAnalyzerError(service.analyze(request()), "INSUFFICIENT_CREDITS");

    expect(provider.requests).toHaveLength(0);
    expect(loggedEvents("error")).toContain("analyzer.delete_unstarted_failed");
  });

  it("fails without calling the AI when the charge itself fails; 'nothing to refund' is final only once the charge can't still land", async () => {
    const { service, provider, store, credits, clock } = setup();
    credits.deduct.mockRejectedValueOnce(new CreditError("CREDIT_OPERATION_FAILED"));

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    expect(provider.requests).toHaveLength(0);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    await expect(credits.refund.mock.results[0].value).rejects.toMatchObject({ code: "REFUND_NOT_ALLOWED" });
    const [row] = store.rows.values();
    // An ambiguous charge failure may still commit: the refund stays pending for now.
    expect(row).toMatchObject({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false });
    expect(loggedEvents("error")).toContain("analyzer.charge_failed");
    expect(loggedEvents("error")).not.toContain("analyzer.refund_failed");
    expect(credits.balance(USER)).toBe(100);

    // Still nothing to refund long after the claim: settled as never charged.
    clock.time += ANALYSIS_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(100);
  });
});

describe("analyze — failures after charging are refunded", () => {
  it("refunds and records INVALID_OUTPUT when both attempts are invalid", async () => {
    const { service, provider, store, credits } = setup();
    provider.respondWith({}).respondWith({ ...sampleAnalysis(), characters: [] });

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.analyzeDrama.maxAttempts);
    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, analysis: null });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refund).toHaveBeenCalledWith({
      userId: USER,
      referenceId: `analysis:${row.id}`,
      description: "Refund: drama analysis did not complete",
      metadata: { analysis_id: row.id, reason: "INVALID_OUTPUT" },
    });
    expect(credits.balance(USER)).toBe(100);
  });

  it.each<[AIErrorCode, AnalyzerErrorCode]>([
    ["TIMEOUT", "ANALYSIS_FAILED"],
    ["RATE_LIMITED", "ANALYZER_BUSY"],
    ["REFUSED", "ANALYSIS_FAILED"],
    ["OUTPUT_TOO_LONG", "ANALYSIS_FAILED"],
    ["NOT_CONFIGURED", "ANALYSIS_FAILED"],
    ["REQUEST_REJECTED", "ANALYSIS_FAILED"],
  ])("refunds a provider %s (not retried) and reports %s", async (aiCode, analyzerCode) => {
    const { service, provider, store, credits, clock } = setup();
    provider.failWith(aiCode);
    provider.beforeAnswer = () => {
      clock.time += 2000;
    };

    const error = await expectAnalyzerError(service.analyze(request()), analyzerCode);

    expect(error.message).toMatch(/not charged/);
    expect(provider.requests).toHaveLength(1);
    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: aiCode, credits_refunded: true, latency_ms: 2000 });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(100);
  });

  it("retries once after a transient provider failure (UNAVAILABLE)", async () => {
    const { service, provider, credits } = setup();
    provider.failWith("UNAVAILABLE");

    const outcome = await service.analyze(request());

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(100 - COST);
  });

  it("refunds and reports busy when the provider is unavailable on both attempts", async () => {
    const { service, provider, store, credits } = setup();
    provider.failWith("UNAVAILABLE").failWith("UNAVAILABLE");

    await expectAnalyzerError(service.analyze(request()), "ANALYZER_BUSY");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.analyzeDrama.maxAttempts);
    expect([...store.rows.values()][0]).toMatchObject({ status: "failed", error_code: "UNAVAILABLE", credits_refunded: true });
    expect(credits.balance(USER)).toBe(100);
  });

  it("gives a retry only the time left in the operation's budget", async () => {
    const { service, provider, clock } = setup();
    const { deadlineMs, timeoutMs } = AI_OPERATIONS.analyzeDrama;
    const firstAttemptMs = deadlineMs - timeoutMs + 10_000;
    provider.failWith("INVALID_OUTPUT");
    let attempts = 0;
    provider.beforeAnswer = () => {
      if (++attempts === 1) clock.time += firstAttemptMs;
    };

    await service.analyze(request());

    expect(provider.requests.map((sent) => sent.timeoutMs)).toEqual([timeoutMs, deadlineMs - firstAttemptMs]);
  });

  it("doesn't retry when too little of the budget is left, and refunds", async () => {
    const { service, provider, store, credits, clock } = setup();
    provider.failWith("INVALID_OUTPUT");
    provider.beforeAnswer = () => {
      clock.time += AI_OPERATIONS.analyzeDrama.deadlineMs - 5_000;
    };

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    expect(provider.requests).toHaveLength(1);
    expect([...store.rows.values()][0]).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(credits.balance(USER)).toBe(100);
  });

  it("retries once when the provider reports non-JSON output (AIError INVALID_OUTPUT)", async () => {
    const { service, provider, store, credits } = setup();
    provider.failWith("INVALID_OUTPUT").respondWith(sampleAnalysis());

    const outcome = await service.analyze(request());

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(credits.refund).not.toHaveBeenCalled();
    expect([...store.rows.values()][0]).toMatchObject({ status: "completed" });
  });

  it("fails and refunds when non-JSON output repeats on the retry", async () => {
    const { service, provider, store, credits } = setup();
    provider.failWith("INVALID_OUTPUT").failWith("INVALID_OUTPUT");

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.analyzeDrama.maxAttempts);
    expect([...store.rows.values()][0]).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(credits.balance(USER)).toBe(100);
  });

  it("refunds and records INTERNAL when the provider crashes unexpectedly", async () => {
    const { service, provider, store, credits } = setup();
    provider.crashWith(new TypeError("Cannot read properties of undefined (reading 'content')"));

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: "INTERNAL", credits_refunded: true });
    expect(loggedEvents("error")).toContain("analyzer.generate_crashed");
    expect(credits.balance(USER)).toBe(100);
  });

  it("refunds when the result can't be saved (no row updated)", async () => {
    const { service, store, credits } = setup();
    store.repo.markCompleted.mockResolvedValueOnce(false);

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(100);
  });

  it("refunds when saving the result throws", async () => {
    const { service, store, credits } = setup();
    store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(loggedEvents("error")).toContain("analyzer.save_failed");
    expect(credits.balance(USER)).toBe(100);
  });

  it("refunds exactly once when a slow request was already settled as interrupted elsewhere", async () => {
    const { service, provider, store, credits, clock } = setup();
    provider.beforeAnswer = async () => {
      // Another request from the same user runs the stale sweep while this one is still generating.
      clock.time += ANALYSIS_STALE_AFTER_MS + MINUTE;
      await service.settleUnfinished(USER);
    };

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true, analysis: null });
    // The late run finds the row no longer processing and doesn't refund again.
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`analysis:${row.id}`]);
    expect(loggedEvents("warn")).toContain("analyzer.already_settled");
    expect(credits.balance(USER)).toBe(100);
  });

  it("never refunds a run that completed: settling a failure is a guarded transition first", async () => {
    const { service, store, credits } = setup();
    // The save went through but its response was lost.
    store.repo.markCompleted.mockImplementationOnce(async (id, result) => {
      const row = store.rows.get(id)!;
      Object.assign(row, { status: "completed", analysis: result.analysis });
      throw new Error("connection reset after commit");
    });

    const outcome = await service.analyze(request());

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect([...store.rows.values()][0]).toMatchObject({ status: "completed", credits_refunded: false });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(100 - COST);
  });

  it("does not throw when recording the failure fails; the stale sweep fails and refunds it later", async () => {
    const { service, provider, store, credits, clock } = setup();
    provider.failWith("TIMEOUT");
    store.repo.markFailed.mockRejectedValueOnce(new Error("connection reset"));

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");
    const [row] = store.rows.values();
    expect(row.status).toBe("processing");
    expect(loggedEvents("error")).toContain("analyzer.mark_failed_failed");
    // No refund until the failure is recorded, so a run can't end up both completed and refunded.
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(100 - COST);

    clock.time += ANALYSIS_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(row).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(100);
  });
});

describe("analyze — idempotency", () => {
  it("returns the existing analysis for a replayed request id without charging or generating again", async () => {
    const { service, provider, store, credits } = setup();
    const input = request();

    const first = await service.analyze(input);
    const second = await service.analyze({ ...input });

    expect(second).toEqual({ analysisId: first.analysisId, status: "completed", replayed: true });
    expect(store.rows.size).toBe(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
    expect(credits.balance(USER)).toBe(100 - COST);
    expect(loggedEvents("info")).toContain("analyzer.replayed");
  });

  it("returns a failed analysis on replay instead of charging again", async () => {
    const { service, provider, credits } = setup();
    provider.failWith("REFUSED");
    const input = request();

    await expectAnalyzerError(service.analyze(input), "ANALYSIS_FAILED");
    const replay = await service.analyze(input);

    expect(replay).toMatchObject({ status: "failed", replayed: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
    expect(credits.balance(USER)).toBe(100);
  });

  it("charges once for a double submit that arrives while the first is still running", async () => {
    const { service, provider, store, credits } = setup();
    provider.latencyMs = 20;
    const input = request();

    const outcomes = await Promise.all([service.analyze(input), service.analyze({ ...input })]);

    expect(outcomes).toEqual(
      expect.arrayContaining([
        { analysisId: outcomes[0].analysisId, status: "completed", replayed: false },
        { analysisId: outcomes[0].analysisId, status: "processing", replayed: true },
      ]),
    );
    expect(store.rows.size).toBe(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
  });

  it("treats the same request id from another user as a separate request", async () => {
    const { service, store, credits } = setup();
    const requestId = randomUUID();

    const mine = await service.analyze(request({ requestId }));
    const theirs = await service.analyze(request({ requestId, userId: OTHER_USER }));

    expect(theirs.replayed).toBe(false);
    expect(theirs.analysisId).not.toBe(mine.analysisId);
    expect(store.rows.get(theirs.analysisId)?.user_id).toBe(OTHER_USER);
    expect(credits.deduct).toHaveBeenCalledTimes(2);
    expect(credits.balance(USER)).toBe(100 - COST);
    expect(credits.balance(OTHER_USER)).toBe(100 - COST);
  });

  it("fails safely if the claimed-elsewhere request can't be found", async () => {
    const { service, provider, store, credits } = setup();
    store.repo.claimRequest.mockResolvedValueOnce(null);

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    expect(credits.deduct).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
  });
});

describe("refund failures and settleUnfinished", () => {
  it("records an unrefunded failure when the refund fails, and retries the refund later", async () => {
    const { service, provider, store, credits } = setup();
    provider.failWith("TIMEOUT");
    credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

    await expectAnalyzerError(service.analyze(request()), "ANALYSIS_FAILED");

    const [row] = store.rows.values();
    expect(row).toMatchObject({ status: "failed", error_code: "TIMEOUT", credits_refunded: false });
    expect(loggedEvents("error")).toContain("analyzer.refund_failed");
    expect(credits.balance(USER)).toBe(100 - COST);

    await service.settleUnfinished(USER);

    expect(row.credits_refunded).toBe(true);
    expect(store.repo.markRefunded).toHaveBeenCalledWith(row.id);
    expect(credits.refund).toHaveBeenLastCalledWith({
      userId: USER,
      referenceId: `analysis:${row.id}`,
      description: "Refund: drama analysis did not complete",
      metadata: { analysis_id: row.id, reason: "TIMEOUT" },
    });
    expect(credits.balance(USER)).toBe(100);

    // Settled rows are not touched again.
    credits.refund.mockClear();
    await service.settleUnfinished(USER);
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("retries a pending refund before charging the user's next analysis", async () => {
    const { service, provider, credits } = setup();
    provider.failWith("RATE_LIMITED");
    credits.refund.mockRejectedValueOnce(new Error("network"));

    await expectAnalyzerError(service.analyze(request()), "ANALYZER_BUSY");
    expect(credits.balance(USER)).toBe(100 - COST);

    await service.analyze(request());

    expect(credits.refund).toHaveBeenCalledTimes(2);
    expect(credits.refund.mock.invocationCallOrder[1]).toBeLessThan(credits.deduct.mock.invocationCallOrder[1]);
    expect(credits.balance(USER)).toBe(100 - COST);
  });

  it("marks a failed request refunded when there was no charge to refund", async () => {
    const { service, store, credits } = setup();
    const claimedLongAgo = new Date(START - ANALYSIS_STALE_AFTER_MS - MINUTE).toISOString();
    const row = store.seed({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false, created_at: claimedLongAgo });

    await service.settleUnfinished(USER);

    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(row.credits_refunded).toBe(true);
    expect(loggedEvents("error")).not.toContain("analyzer.settle_refund_failed");
  });

  it("keeps a failed request unrefunded (and retryable) when the refund fails again", async () => {
    const { service, store, credits } = setup();
    const row = store.seed({ status: "failed", error_code: "TIMEOUT", credits_refunded: false });
    credits.seedCharge(row.id);
    credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

    await service.settleUnfinished(USER);

    expect(row.credits_refunded).toBe(false);
    expect(loggedEvents("error")).toContain("analyzer.settle_refund_failed");

    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(100);
  });

  it("fails and refunds only this user's stale processing requests", async () => {
    const { service, store, credits, clock } = setup();
    const stale = store.seed({ status: "processing", updated_at: new Date(START - ANALYSIS_STALE_AFTER_MS - MINUTE).toISOString() });
    const fresh = store.seed({ status: "processing", updated_at: new Date(START - MINUTE).toISOString() });
    const completed = store.seed({ status: "completed", updated_at: new Date(START - 60 * MINUTE).toISOString() });
    const refunded = store.seed({
      status: "failed",
      error_code: "TIMEOUT",
      credits_refunded: true,
      updated_at: new Date(START - 60 * MINUTE).toISOString(),
    });
    const foreign = store.seed({
      status: "processing",
      user_id: OTHER_USER,
      updated_at: new Date(START - 60 * MINUTE).toISOString(),
    });
    for (const row of [stale, fresh, completed]) credits.seedCharge(row.id);
    credits.seedCharge(foreign.id, OTHER_USER);

    await service.settleUnfinished(USER);

    expect(store.repo.findUnsettled).toHaveBeenCalledWith(USER, new Date(clock.time - ANALYSIS_STALE_AFTER_MS));
    expect(stale).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(fresh).toMatchObject({ status: "processing", credits_refunded: false });
    expect(completed).toMatchObject({ status: "completed", credits_refunded: false });
    expect(refunded).toMatchObject({ status: "failed", error_code: "TIMEOUT" });
    expect(foreign).toMatchObject({ status: "processing", credits_refunded: false });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`analysis:${stale.id}`]);
    expect(credits.balance(USER)).toBe(100 - 2 * COST);
    expect(credits.balance(OTHER_USER)).toBe(100 - COST);
  });

  it("runs the stale sweep before each new analysis", async () => {
    const { service, store, credits } = setup();
    const stale = store.seed({ status: "processing", updated_at: new Date(START - ANALYSIS_STALE_AFTER_MS - 1).toISOString() });
    credits.seedCharge(stale.id);

    await service.analyze(request());

    expect(stale).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(100 - COST);
  });

  it("swallows a failed lookup (and analysis still proceeds)", async () => {
    const { service, store } = setup();
    store.repo.findUnsettled.mockRejectedValueOnce(new Error("db down"));
    await expect(service.settleUnfinished(USER)).resolves.toBeUndefined();
    expect(loggedEvents("error")).toContain("analyzer.settle_lookup_failed");

    store.repo.findUnsettled.mockRejectedValueOnce(new Error("db down"));
    await expect(service.analyze(request())).resolves.toMatchObject({ status: "completed" });
  });
});

describe("logging", () => {
  const SOURCE_MARKER = "UNIQUE-SOURCE-MARKER-4417";
  const TITLE_MARKER = "UNIQUE-TITLE-MARKER-9921";
  const OUTPUT_MARKER = "UNIQUE-OUTPUT-MARKER-5308";

  function serializeLogs(): string {
    const calls = [logger.info, logger.warn, logger.error].flatMap((fn) => vi.mocked(fn).mock.calls);
    return JSON.stringify(calls, (_key, value: unknown) =>
      value instanceof Error ? { name: value.name, message: value.message, cause: value.cause } : value,
    );
  }

  it("never logs the source text, the title or the model's output", async () => {
    const secretRequest = () =>
      request({ title: `Title ${TITLE_MARKER}`, sourceText: `${SAMPLE_SOURCE}\n${SOURCE_MARKER}` });
    const invalidOutput = { ...sampleAnalysis(), characters: [{ name: OUTPUT_MARKER }] };

    // Success, invalid-then-valid, invalid twice, provider error, crash, save failure, refund failure, no credits.
    {
      const { service } = setup();
      await service.analyze(secretRequest());
    }
    {
      const { service, provider } = setup();
      provider.respondWith(invalidOutput).respondWith(sampleAnalysis());
      await service.analyze(secretRequest());
    }
    {
      const { service, provider } = setup();
      provider.respondWith(invalidOutput).respondWith(invalidOutput);
      await expectAnalyzerError(service.analyze(secretRequest()), "ANALYSIS_FAILED");
    }
    {
      const { service, provider } = setup();
      provider.failWith("RATE_LIMITED");
      await expectAnalyzerError(service.analyze(secretRequest()), "ANALYZER_BUSY");
    }
    {
      const { service, provider } = setup();
      provider.crashWith(new Error("socket hang up"));
      await expectAnalyzerError(service.analyze(secretRequest()), "ANALYSIS_FAILED");
    }
    {
      const { service, store } = setup();
      store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));
      await expectAnalyzerError(service.analyze(secretRequest()), "ANALYSIS_FAILED");
    }
    {
      const { service, provider, credits } = setup();
      provider.failWith("TIMEOUT");
      credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));
      await expectAnalyzerError(service.analyze(secretRequest()), "ANALYSIS_FAILED");
    }
    {
      const { service } = setup({ balance: 0 });
      await expectAnalyzerError(service.analyze(secretRequest()), "INSUFFICIENT_CREDITS");
    }

    const logs = serializeLogs();
    expect(vi.mocked(logger.info).mock.calls.length + vi.mocked(logger.warn).mock.calls.length).toBeGreaterThan(5);
    expect(logs).not.toContain(SOURCE_MARKER);
    expect(logs).not.toContain(TITLE_MARKER);
    expect(logs).not.toContain(OUTPUT_MARKER);
    expect(logs).not.toContain("your father's debt disappears");
  });

  it("logs invalid output by field path only", async () => {
    const { service, provider } = setup();
    provider.respondWith({ ...sampleAnalysis(), weaknesses: [OUTPUT_MARKER.repeat(40)] }).respondWith(sampleAnalysis());

    await service.analyze(request());

    expect(logger.warn).toHaveBeenCalledWith("analyzer.invalid_output", { attempt: 1, issues: ["weaknesses.0"] });
  });

  it("logs the completed operation's cost, model and usage", async () => {
    const { service } = setup();
    const { analysisId } = await service.analyze(request());

    expect(logger.info).toHaveBeenCalledWith("analyzer.completed", {
      analysisId,
      userId: USER,
      provider: "fake",
      model: "fake-model-1",
      credits: COST,
      inputTokens: 1200,
      outputTokens: 900,
      latencyMs: 0,
    });
  });
});

describe("time budget", () => {
  it("ends every run before the analyzer page's maxDuration, which ends before runs count as stale", () => {
    const page = readFileSync("app/dashboard/analyzer/page.tsx", "utf8");
    const maxDurationMs = Number(/export const maxDuration = (\d+);/.exec(page)?.[1]) * 1000;
    const { deadlineMs, timeoutMs } = AI_OPERATIONS.analyzeDrama;

    expect(maxDurationMs).toBeGreaterThan(0);
    expect(timeoutMs).toBeLessThanOrEqual(deadlineMs);
    // Each attempt's timeout is capped at what's left of the deadline; 30 s covers saving and settling.
    expect(deadlineMs + 30_000).toBeLessThanOrEqual(maxDurationMs);
    expect(maxDurationMs).toBeLessThan(ANALYSIS_STALE_AFTER_MS);
  });
});
