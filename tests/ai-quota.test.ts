import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/ai/quota.ts: the production per-user AI quota counts the user's runs
 * processing right now across every paid text tool — the analyzer, stories,
 * episodes and the visual bible (review item R-15) — from their own tables
 * (service role), each past its own stale threshold left out, so a burst of
 * visual-bible drafts can't get past RUNNING_LIMIT.
 */

type Query = { table: string; columns: string; eq: [string, unknown][]; neq: [string, unknown][]; gte: [string, string][]; limit: number | null };

const mocks = vi.hoisted(() => ({
  queries: [] as Query[],
  /** Processing rows per table (ids only matter: the count is the rows returned). */
  rows: {} as Record<string, number>,
  consume: vi.fn(),
  isLimited: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: mocks.consume,
  isRateLimited: mocks.isLimited,
  userSubject: (id: string) => `user:${id}`,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const query: Query = { table, columns: "", eq: [], neq: [], gte: [], limit: null };
      const builder = {
        select(columns: string) {
          query.columns = columns;
          return builder;
        },
        eq(column: string, value: unknown) {
          query.eq.push([column, value]);
          return builder;
        },
        neq(column: string, value: unknown) {
          query.neq.push([column, value]);
          return builder;
        },
        gte(column: string, value: string) {
          query.gte.push([column, value]);
          return builder;
        },
        limit(count: number) {
          query.limit = count;
          return builder;
        },
        then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
          mocks.queries.push(query);
          const count = Math.min(mocks.rows[table] ?? 0, query.limit ?? Infinity);
          const data = Array.from({ length: count }, (_, index) => ({ id: `${table}-${index}` }));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  }),
}));

import { getAIQuota } from "@/lib/ai/quota";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const NOW = new Date("2026-10-13T12:00:00.000Z");

beforeEach(() => {
  mocks.queries.length = 0;
  mocks.rows = {};
  mocks.consume.mockReset().mockResolvedValue(true);
  mocks.isLimited.mockReset().mockResolvedValue(false);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getAIQuota — running runs", () => {
  it("counts the user's processing visual-bible runs (newer than their stale threshold) with the other text tools'", async () => {
    await expect(getAIQuota().admit(USER)).resolves.toBeNull();

    const visual = mocks.queries.find((query) => query.table === "visual_bible_runs");
    expect(visual).toEqual({
      table: "visual_bible_runs",
      columns: "id",
      eq: [
        ["user_id", USER],
        ["status", "processing"],
      ],
      neq: [],
      gte: [["updated_at", new Date(NOW.getTime() - VISUAL_BIBLE_STALE_AFTER_MS).toISOString()]],
      limit: RATE_LIMITS.aiInFlight.limit + 1,
    });
    expect(mocks.queries.map((query) => query.table).sort()).toEqual(
      ["drama_analyses", "episode_versions", "story_versions", "visual_bible_runs"].sort(),
    );
  });

  it("refuses a new run at the limit when visual-bible runs make up the running count", async () => {
    mocks.rows = { visual_bible_runs: 2, story_versions: 1 };
    await expect(getAIQuota().admit(USER)).resolves.toBe("RUNNING_LIMIT");
    // Refused before the attempt was counted.
    expect(mocks.consume).not.toHaveBeenCalled();

    mocks.rows = { visual_bible_runs: RATE_LIMITS.aiInFlight.limit - 1 };
    await expect(getAIQuota().admit(USER)).resolves.toBeNull();
    expect(mocks.consume).toHaveBeenCalledWith("aiAttempts", `user:${USER}`);
  });

  it("holds the limit right after a claim: confirm() counts visual-bible runs too", async () => {
    mocks.rows = { visual_bible_runs: RATE_LIMITS.aiInFlight.limit };
    await expect(getAIQuota().confirm(USER)).resolves.toBeNull();
    mocks.rows = { visual_bible_runs: RATE_LIMITS.aiInFlight.limit + 1 };
    await expect(getAIQuota().confirm(USER)).resolves.toBe("RUNNING_LIMIT");
  });
});
