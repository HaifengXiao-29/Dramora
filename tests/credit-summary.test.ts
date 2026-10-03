import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  initializeCredits: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/credits/service", () => ({ initializeCredits: mocks.initializeCredits }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// The lazy first initialization records signup; never reach the real sinks from unit tests.
vi.mock("@/lib/analytics", () => ({ track: vi.fn(), trackPageView: vi.fn() }));

import { CreditError } from "@/lib/credits/errors";
import { getCreditSummary } from "@/lib/db/credits";

const USER = { id: "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b", email: "a@b.co" };

/** Fake RLS client: returns the queued balance rows, records abortSignal use. */
function fakeSupabase(rows: Array<{ balance: number; lifetime_credits: number } | null>) {
  const reads: Array<{ fresh: boolean }> = [];
  const client = {
    from: () => {
      const read = { fresh: false };
      const builder = {
        select: () => builder,
        eq: () => builder,
        abortSignal: (signal: AbortSignal) => {
          read.fresh = signal instanceof AbortSignal;
          return builder;
        },
        maybeSingle: async () => {
          reads.push(read);
          return { data: rows.shift() ?? null, error: null };
        },
      };
      return builder;
    },
  };
  return { client, reads };
}

beforeEach(() => {
  mocks.getAuthContext.mockReset();
  mocks.initializeCredits.mockReset();
});

describe("getCreditSummary", () => {
  it("returns an existing balance without initializing", async () => {
    const { client } = fakeSupabase([{ balance: 40, lifetime_credits: 100 }]);
    mocks.getAuthContext.mockResolvedValue({ supabase: client, user: USER });

    await expect(getCreditSummary()).resolves.toEqual({
      status: "ready",
      balance: 40,
      lifetimeCredits: 100,
    });
    expect(mocks.initializeCredits).not.toHaveBeenCalled();
  });

  it("initializes a new user and re-reads past Next.js fetch memoization", async () => {
    const { client, reads } = fakeSupabase([null, { balance: 100, lifetime_credits: 100 }]);
    mocks.getAuthContext.mockResolvedValue({ supabase: client, user: USER });
    mocks.initializeCredits.mockResolvedValue({ applied: true, balance: 100, amount: 100, transactionId: "t" });

    await expect(getCreditSummary()).resolves.toEqual({
      status: "ready",
      balance: 100,
      lifetimeCredits: 100,
    });
    expect(mocks.initializeCredits).toHaveBeenCalledWith(USER.id);
    // The second, identical GET must carry its own AbortSignal, otherwise
    // Next.js replays the memoized (empty) first response.
    expect(reads).toEqual([{ fresh: false }, { fresh: true }]);
  });

  it("degrades to unavailable when initialization fails", async () => {
    const { client } = fakeSupabase([null]);
    mocks.getAuthContext.mockResolvedValue({ supabase: client, user: USER });
    mocks.initializeCredits.mockRejectedValue(new CreditError("CREDITS_UNAVAILABLE"));

    await expect(getCreditSummary()).resolves.toEqual({ status: "unavailable" });
  });
});
