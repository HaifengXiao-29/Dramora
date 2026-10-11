import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class MissingServiceRoleKeyError extends Error {}
  return {
    rpc: vi.fn(),
    from: vi.fn(),
    createAdminClient: vi.fn(),
    track: vi.fn(),
    MissingServiceRoleKeyError,
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
  MissingServiceRoleKeyError: mocks.MissingServiceRoleKeyError,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));

import {
  CREDIT_LIMITS,
  FREE_SIGNUP_CREDITS,
  formatCreditDelta,
  formatCredits,
  formatPlanAllowance,
} from "@/lib/config/credits";
import { CreditError, toCreditError } from "@/lib/credits/errors";
import { logger } from "@/lib/logger";
import { creditCursorSchema, fetchTransactionPage } from "@/lib/credits/queries";
import {
  deductCredits,
  grantCredits,
  initializeCredits,
  refundCredits,
} from "@/lib/credits/service";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const row = (overrides: Partial<Record<string, unknown>> = {}) => ({
  transaction_id: "11111111-1111-4111-8111-111111111111",
  amount: -30,
  balance_after: 70,
  applied: true,
  ...overrides,
});

async function expectCreditError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(CreditError);
  await expect(promise).rejects.toMatchObject({ code });
}

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
  mocks.rpc.mockReset();
  mocks.track.mockClear();
  mocks.createAdminClient.mockReset();
  mocks.createAdminClient.mockReturnValue({ rpc: mocks.rpc, from: mocks.from });
});

describe("deductCredits", () => {
  it("calls deduct_credits with a positive cost and maps the result", async () => {
    mocks.rpc.mockResolvedValue({ data: [row()], error: null });

    const result = await deductCredits({ userId: USER, amount: 30, referenceId: "job-1" });

    expect(mocks.rpc).toHaveBeenCalledWith("deduct_credits", {
      p_user_id: USER,
      p_amount: 30,
      p_reference_id: "job-1",
      p_type: "generation",
      p_description: undefined,
      p_metadata: {},
    });
    expect(result).toEqual({
      transactionId: "11111111-1111-4111-8111-111111111111",
      amount: -30,
      balance: 70,
      applied: true,
    });
  });

  it("reports idempotent replays as not applied", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ applied: false })], error: null });
    const result = await deductCredits({ userId: USER, amount: 30, referenceId: "job-1" });
    expect(result.applied).toBe(false);
  });

  it.each([0, -1, 1.5, Number.NaN, CREDIT_LIMITS.maxOperationAmount + 1])(
    "rejects amount %s before reaching the database",
    async (amount) => {
      await expectCreditError(
        deductCredits({ userId: USER, amount, referenceId: "job-1" }),
        "INVALID_CREDIT_AMOUNT",
      );
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ userId: "not-a-uuid", amount: 5, referenceId: "job" }],
    [{ userId: USER, amount: 5, referenceId: "   " }],
    [{ userId: USER, amount: 5, referenceId: "x".repeat(201) }],
    [{ userId: USER, amount: 5, referenceId: "job", type: "refund" }],
    [{ userId: USER, amount: 5, referenceId: "job", metadata: { blob: "x".repeat(5000) } }],
  ])("rejects malformed input %#", async (input) => {
    await expectCreditError(
      deductCredits(input as Parameters<typeof deductCredits>[0]),
      "CREDIT_OPERATION_FAILED",
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["CR001", "INSUFFICIENT_CREDITS"],
    ["CR002", "CREDIT_TRANSACTION_ALREADY_EXISTS"],
    ["23505", "CREDIT_TRANSACTION_ALREADY_EXISTS"],
    ["CR003", "INVALID_CREDIT_AMOUNT"],
    ["42501", "UNAUTHORIZED_CREDIT_OPERATION"],
    ["XX000", "CREDIT_OPERATION_FAILED"],
  ])("maps database error %s to %s", async (sqlstate, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: "raw db error" } });
    await expectCreditError(deductCredits({ userId: USER, amount: 5, referenceId: "job" }), code);
  });

  it("never exposes raw database messages", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "CR001", message: "P0001 credit_balance constraint violation" },
    });
    await expect(deductCredits({ userId: USER, amount: 5, referenceId: "job" })).rejects.toThrow(
      "You don't have enough credits for this generation.",
    );
  });

  it("treats network failures and empty results as failed operations", async () => {
    mocks.rpc.mockRejectedValue(new Error("fetch failed"));
    await expectCreditError(
      deductCredits({ userId: USER, amount: 5, referenceId: "job" }),
      "CREDIT_OPERATION_FAILED",
    );

    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    await expectCreditError(
      deductCredits({ userId: USER, amount: 5, referenceId: "job" }),
      "CREDIT_OPERATION_FAILED",
    );
  });

  it("reports credits as unavailable when the service-role key is missing", async () => {
    mocks.createAdminClient.mockImplementation(() => {
      throw new mocks.MissingServiceRoleKeyError();
    });
    await expectCreditError(
      deductCredits({ userId: USER, amount: 5, referenceId: "job" }),
      "CREDITS_UNAVAILABLE",
    );
  });
});

describe("deductCredits analytics", () => {
  it("records credits_used for an applied deduction, typed from the credit metadata", async () => {
    mocks.rpc.mockResolvedValue({ data: [row()], error: null });
    await deductCredits({
      userId: USER,
      amount: 30,
      referenceId: "story:v1",
      description: "Story outline",
      metadata: { story_id: "s1", story_version_id: "v1", operation: "outline" },
    });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("credits_used", {
      userId: USER,
      properties: { amount: 30, type: "generation", feature: "story", operation: "outline" },
    });
  });

  it("records a media job's charge and refund under the media feature", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ amount: -10 })], error: null });
    await deductCredits({
      userId: USER,
      amount: 10,
      referenceId: "media_job:j1",
      description: "Character reference image",
      metadata: { media_job_id: "j1", operation: "image" },
    });
    expect(mocks.track).toHaveBeenLastCalledWith("credits_used", {
      userId: USER,
      properties: { amount: 10, type: "generation", feature: "media", operation: "image" },
    });

    mocks.rpc.mockResolvedValue({ data: [row({ amount: 100 })], error: null });
    await refundCredits({ userId: USER, referenceId: "media_job:j2", metadata: { media_job_id: "j2", reason: "EXPIRED" } });
    expect(mocks.track).toHaveBeenLastCalledWith("credits_refunded", {
      userId: USER,
      properties: { amount: 100, feature: "media" },
    });
  });

  it("records nothing for idempotent replays or rejected deductions", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ applied: false })], error: null });
    await deductCredits({ userId: USER, amount: 30, referenceId: "job-1" });

    mocks.rpc.mockResolvedValue({ data: null, error: { code: "CR001", message: "insufficient" } });
    await expectCreditError(deductCredits({ userId: USER, amount: 30, referenceId: "job-2" }), "INSUFFICIENT_CREDITS");

    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("records nothing for grants or initialization", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ amount: 30 })], error: null });
    await grantCredits({ userId: USER, amount: 30, type: "purchase", referenceId: "pi_1" });
    await initializeCredits(USER);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("records credits_refunded for an applied refund (with its feature), and nothing for a replayed one", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ amount: 15 })], error: null });
    await refundCredits({ userId: USER, referenceId: "story:v1", metadata: { story_version_id: "v1", reason: "TIMEOUT" } });
    expect(mocks.track).toHaveBeenCalledWith("credits_refunded", {
      userId: USER,
      properties: { amount: 15, feature: "story" },
    });

    mocks.track.mockClear();
    mocks.rpc.mockResolvedValue({ data: [row({ amount: 15, applied: false })], error: null });
    await refundCredits({ userId: USER, referenceId: "story:v1" });
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("metadata validation", () => {
  it.each([
    [{ big: [1e300] }],
    [{ tiny: 2.5e-7 }],
    [{ nested: { deep: [1, 2, Number.MAX_VALUE] } }],
  ])("rejects numbers Postgres would expand far beyond the size cap %#", async (meta) => {
    await expectCreditError(
      deductCredits({ userId: USER, amount: 5, referenceId: "job", metadata: meta }),
      "CREDIT_OPERATION_FAILED",
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("accepts ordinary JSON metadata", async () => {
    mocks.rpc.mockResolvedValue({ data: [row()], error: null });
    const meta = { model: "configured", n: 0, ratio: 1.5, big: 1e20, small: 0.000001, ids: [1, 2, 3], ok: true, none: null };
    await deductCredits({ userId: USER, amount: 5, referenceId: "job", metadata: meta });
    expect(mocks.rpc).toHaveBeenCalledWith("deduct_credits", expect.objectContaining({ p_metadata: meta }));
  });
});

describe("credit logging", () => {
  it("logs rejected operations (system failures as errors, low balance as info)", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "CR002", message: "conflict" } });
    await deductCredits({ userId: USER, amount: 5, referenceId: "job" }).catch(() => undefined);
    expect(logger.error).toHaveBeenCalledWith(
      "credits.deduct_rejected",
      expect.objectContaining({ userId: USER, code: "CREDIT_TRANSACTION_ALREADY_EXISTS" }),
    );

    mocks.rpc.mockResolvedValue({ data: null, error: { code: "CR001", message: "insufficient" } });
    await deductCredits({ userId: USER, amount: 5, referenceId: "job-2" }).catch(() => undefined);
    expect(logger.info).toHaveBeenCalledWith(
      "credits.deduct_rejected",
      expect.objectContaining({ code: "INSUFFICIENT_CREDITS" }),
    );
  });

  it("logs invalid input by field name only, never the values", async () => {
    await deductCredits({ userId: USER, amount: -7, referenceId: "secret-ref" }).catch(() => undefined);
    expect(logger.warn).toHaveBeenCalledWith("credits.invalid_input", { fields: ["amount"] });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("secret-ref");
  });

  it("logs successful operations with their outcome", async () => {
    mocks.rpc.mockResolvedValue({ data: [row()], error: null });
    await deductCredits({ userId: USER, amount: 30, referenceId: "job-1" });
    expect(logger.info).toHaveBeenCalledWith(
      "credits.deduct",
      expect.objectContaining({ userId: USER, amount: 30, applied: true, balance: 70 }),
    );
  });
});

describe("initializeCredits", () => {
  it("grants exactly the configured signup credits", async () => {
    mocks.rpc.mockResolvedValue({
      data: [row({ amount: FREE_SIGNUP_CREDITS, balance_after: FREE_SIGNUP_CREDITS })],
      error: null,
    });
    await initializeCredits(USER);
    expect(mocks.rpc).toHaveBeenCalledWith("initialize_user_credits", {
      p_user_id: USER,
      p_amount: FREE_SIGNUP_CREDITS,
    });
  });

  it("rejects a malformed user id", async () => {
    await expectCreditError(initializeCredits("nope"), "CREDIT_OPERATION_FAILED");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("refundCredits", () => {
  it("defaults to a full refund of the referenced charge", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ amount: 30, balance_after: 100 })], error: null });
    const result = await refundCredits({ userId: USER, referenceId: "job-1" });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "refund_credits",
      expect.objectContaining({ p_user_id: USER, p_reference_id: "job-1", p_amount: undefined }),
    );
    expect(result.balance).toBe(100);
  });

  it("maps a refund without a matching charge", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "CR004", message: "no charge" } });
    await expectCreditError(refundCredits({ userId: USER, referenceId: "x" }), "REFUND_NOT_ALLOWED");
  });
});

describe("grantCredits", () => {
  it("passes grants through with their type and reference", async () => {
    mocks.rpc.mockResolvedValue({ data: [row({ amount: 500, balance_after: 600 })], error: null });
    await grantCredits({
      userId: USER,
      amount: 500,
      type: "subscription_grant",
      referenceId: "sub:2026-10",
      metadata: { plan: "creator" },
    });
    expect(mocks.rpc).toHaveBeenCalledWith("grant_credits", {
      p_user_id: USER,
      p_amount: 500,
      p_type: "subscription_grant",
      p_reference_id: "sub:2026-10",
      p_description: undefined,
      p_metadata: { plan: "creator" },
    });
  });

  it.each(["initial_grant", "generation", "refund"])(
    "refuses the %s type (only grant types are allowed)",
    async (type) => {
      await expectCreditError(
        grantCredits({ userId: USER, amount: 10, type, referenceId: "r" } as Parameters<
          typeof grantCredits
        >[0]),
        "CREDIT_OPERATION_FAILED",
      );
      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([0, -100])("rejects non-positive grant amount %s", async (amount) => {
    await expectCreditError(
      grantCredits({ userId: USER, amount, type: "admin_grant", referenceId: "r" }),
      "INVALID_CREDIT_AMOUNT",
    );
  });
});

describe("toCreditError", () => {
  it("falls back to a generic failure for unknown or missing codes", () => {
    expect(toCreditError(null).code).toBe("CREDIT_OPERATION_FAILED");
    expect(toCreditError({ code: "CR006" }).code).toBe("UNAUTHORIZED_CREDIT_OPERATION");
    expect(toCreditError({ code: "CR004" }).code).toBe("REFUND_NOT_ALLOWED");
  });
});

describe("credit formatting", () => {
  it("formats balances and signed deltas", () => {
    expect(formatCredits(1000)).toBe("1,000");
    expect(formatCreditDelta(100)).toBe("+100");
    expect(formatCreditDelta(-1500)).toBe("−1,500");
  });

  it("describes plan allowances from configuration", () => {
    expect(formatPlanAllowance("free")).toBe(`${formatCredits(FREE_SIGNUP_CREDITS)} credits on signup`);
    expect(formatPlanAllowance("creator")).toMatch(/credits \/ month$/);
  });
});

describe("credit history pagination", () => {
  it("accepts only positive integer cursors", () => {
    expect(creditCursorSchema.safeParse("42").success).toBe(true);
    for (const bad of ["0", "-1", "1.5", "abc", "1; drop table", "1".repeat(17)]) {
      expect(creditCursorSchema.safeParse(bad).success).toBe(false);
    }
  });

  function fakeClient(rows: Array<Record<string, unknown>>) {
    const calls: Array<[string, ...unknown[]]> = [];
    const builder = {
      select: (...args: unknown[]) => (calls.push(["select", ...args]), builder),
      eq: (...args: unknown[]) => (calls.push(["eq", ...args]), builder),
      order: (...args: unknown[]) => (calls.push(["order", ...args]), builder),
      limit: (...args: unknown[]) => (calls.push(["limit", ...args]), builder),
      lt: (...args: unknown[]) => (calls.push(["lt", ...args]), builder),
      then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
    };
    return { client: { from: () => builder } as never, calls };
  }

  const tx = (seq: number) => ({
    id: `id-${seq}`,
    seq,
    amount: -10,
    balance_after: 90,
    type: "generation",
    description: null,
    created_at: "2026-10-02T12:00:00Z",
  });

  it("returns a cursor when more rows exist and labels each entry", async () => {
    const { client, calls } = fakeClient([tx(30), tx(29), tx(28)]);
    const page = await fetchTransactionPage(client, USER, { limit: 2 });

    expect(page.transactions.map((t) => t.id)).toEqual(["id-30", "id-29"]);
    expect(page.nextCursor).toBe("29");
    expect(page.transactions[0].label).toBe("AI generation");
    expect(calls).toContainEqual(["eq", "user_id", USER]);
    expect(calls).toContainEqual(["limit", 3]);
  });

  it("continues from the cursor and stops at the end", async () => {
    const { client, calls } = fakeClient([tx(5)]);
    const page = await fetchTransactionPage(client, USER, { limit: 2, cursor: "6" });
    expect(calls).toContainEqual(["lt", "seq", 6]);
    expect(page.nextCursor).toBeNull();
  });

  it("rejects a forged cursor", async () => {
    const { client } = fakeClient([]);
    await expect(
      fetchTransactionPage(client, USER, { cursor: "1 or 1=1" }),
    ).rejects.toBeInstanceOf(CreditError);
  });
});
