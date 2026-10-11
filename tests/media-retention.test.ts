import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { logger } from "@/lib/logger";
import { MEDIA_RETENTION_MAX_DAYS, MEDIA_RETENTION_MIN_DAYS } from "@/lib/media/config";
import { createMediaRetentionStore, type MediaRetentionCutoffs, type MediaRetentionStore } from "@/lib/media/repository";
import {
  MEDIA_RETENTION_BATCH,
  MEDIA_RETENTION_CUTOFF_MARGIN_MS,
  runMediaRetention,
  type MediaRetentionRun,
} from "@/lib/media/retention";
import { TOMBSTONE_BATCH } from "@/lib/media/tombstones";
import type { Database } from "@/types/database";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const MARGIN = MEDIA_RETENTION_CUTOFF_MARGIN_MS;

function fakeStore(result: { unapproved: number; approved: number } | Error = { unapproved: 0, approved: 0 }) {
  const calls: { cutoffs: MediaRetentionCutoffs; limit: number }[] = [];
  const store: MediaRetentionStore = {
    markExpiredAssets: vi.fn(async (cutoffs: MediaRetentionCutoffs, limit: number) => {
      calls.push({ cutoffs, limit });
      if (result instanceof Error) throw result;
      return result;
    }),
  };
  return { store, calls };
}

function run(
  retention: { unapprovedDays: number | null; approvedDays: number | null },
  store: MediaRetentionStore,
  limit?: number,
): Promise<MediaRetentionRun> {
  return runMediaRetention({ store, retention, now: () => NOW }, limit);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runMediaRetention (off by default)", () => {
  it("does nothing at all without a configured rule: no database call, reported as skipped", async () => {
    const { store } = fakeStore({ unapproved: 5, approved: 5 });
    await expect(run({ unapprovedDays: null, approvedDays: null }, store)).resolves.toEqual({
      status: "skipped",
      unapprovedDays: null,
      approvedDays: null,
      unapproved: null,
      approved: null,
      more: false,
    });
    expect(store.markExpiredAssets).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("never deletes on a day count outside 7–3650 or not a whole number (that rule is treated as off)", async () => {
    const { store, calls } = fakeStore();
    for (const days of [0, 1, 6, 6.5, 30.5, -30, 3651, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(run({ unapprovedDays: days, approvedDays: days }, store), String(days)).resolves.toMatchObject({
        status: "skipped",
        unapprovedDays: null,
        approvedDays: null,
      });
    }
    expect(store.markExpiredAssets).not.toHaveBeenCalled();
    // One bad rule doesn't turn the other one off.
    await run({ unapprovedDays: 3, approvedDays: 90 }, store);
    expect(calls).toEqual([
      { cutoffs: { unapprovedBefore: null, approvedBefore: new Date(NOW.getTime() - 90 * DAY - MARGIN) }, limit: MEDIA_RETENTION_BATCH },
    ]);
  });

  it("passes each configured rule's cutoff (now minus its days and the margin) and null for a rule that is off", async () => {
    const { store, calls } = fakeStore({ unapproved: 2, approved: 0 });
    const result = await run({ unapprovedDays: 30, approvedDays: null }, store);
    expect(calls).toEqual([
      { cutoffs: { unapprovedBefore: new Date("2026-09-11T10:00:00.000Z"), approvedBefore: null }, limit: MEDIA_RETENTION_BATCH },
    ]);
    expect(result).toEqual({ status: "ran", unapprovedDays: 30, approvedDays: null, unapproved: 2, approved: 0, more: false });
    expect(logger.info).toHaveBeenCalledWith("media.retention", result);

    calls.length = 0;
    await run({ unapprovedDays: MEDIA_RETENTION_MIN_DAYS, approvedDays: MEDIA_RETENTION_MAX_DAYS }, store);
    expect(calls[0].cutoffs).toEqual({
      unapprovedBefore: new Date(NOW.getTime() - 7 * DAY - MARGIN),
      approvedBefore: new Date(NOW.getTime() - 3650 * DAY - MARGIN),
    });
  });

  it("keeps a margin below the database's 7-day floor, so a 7-day rule survives clock skew and a daylight-saving change", async () => {
    // The database refuses a cutoff later than its own now() - interval '7 days'.
    expect(MARGIN).toBeGreaterThanOrEqual(2 * 60 * 60_000);
    expect(MARGIN).toBeLessThan(DAY);
    const { store, calls } = fakeStore();
    await run({ unapprovedDays: MEDIA_RETENTION_MIN_DAYS, approvedDays: MEDIA_RETENTION_MIN_DAYS }, store);
    const sevenDaysAgo = NOW.getTime() - MEDIA_RETENTION_MIN_DAYS * DAY;
    for (const cutoff of [calls[0].cutoffs.unapprovedBefore, calls[0].cutoffs.approvedBefore]) {
      // Worst case: the database's clock an hour behind the app's, and 7 calendar days 169 hours long (DST ends).
      const databaseFloor = sevenDaysAgo - 60 * 60_000 - 60 * 60_000;
      expect(cutoff?.getTime()).toBeLessThanOrEqual(databaseFloor);
    }
  });

  it("reports a full batch as `more` (the next run continues) and logs only when something was marked", async () => {
    const full = fakeStore({ unapproved: 60, approved: 40 });
    await expect(run({ unapprovedDays: 30, approvedDays: 90 }, full.store)).resolves.toMatchObject({
      status: "ran",
      unapproved: 60,
      approved: 40,
      more: true,
    });
    const small = fakeStore({ unapproved: 1, approved: 0 });
    await expect(run({ unapprovedDays: 30, approvedDays: 90 }, small.store, 1)).resolves.toMatchObject({ more: true });
    expect(small.calls[0].limit).toBe(1);

    vi.mocked(logger.info).mockClear();
    const none = fakeStore({ unapproved: 0, approved: 0 });
    await expect(run({ unapprovedDays: 30, approvedDays: 90 }, none.store)).resolves.toMatchObject({
      status: "ran",
      unapproved: 0,
      approved: 0,
      more: false,
    });
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("never throws: a failed call is reported (the next run retries) with the days only", async () => {
    const { store } = fakeStore(new Error("connection refused for service-role-secret"));
    await expect(run({ unapprovedDays: 30, approvedDays: 90 }, store)).resolves.toEqual({
      status: "failed",
      unapprovedDays: 30,
      approvedDays: 90,
      unapproved: null,
      approved: null,
      more: false,
    });
    expect(logger.error).toHaveBeenCalledWith(
      "media.retention_failed",
      expect.objectContaining({ unapprovedDays: 30, approvedDays: 90, error: expect.any(Error) }),
    );
  });

  it("marks no more per run than the maintenance sweep's tombstone drain removes after it", () => {
    expect(MEDIA_RETENTION_BATCH).toBeGreaterThan(0);
    expect(MEDIA_RETENTION_BATCH).toBeLessThanOrEqual(TOMBSTONE_BATCH);
    expect(MEDIA_RETENTION_BATCH).toBeLessThanOrEqual(500); // media_retention_sweep's limit
  });

  it("is database-only: no provider, no fetch, no Storage, no credits", () => {
    const source = readFileSync(join(__dirname, "..", "lib", "media", "retention.ts"), "utf8");
    expect(source).toMatch(/^import "server-only";/);
    for (const forbidden of ["providers/", "fetch(", "storage", "@/lib/credits", "createAdminClient"]) {
      expect(source.replace(/\/\*[\s\S]*?\*\//g, ""), forbidden).not.toContain(forbidden);
    }
  });
});

describe("createMediaRetentionStore (media_retention_sweep over the service role)", () => {
  function client(response: { data: unknown; error: unknown }) {
    const rpc = vi.fn(async () => response);
    return { rpc, db: { rpc } as unknown as SupabaseClient<Database> };
  }

  it("calls media_retention_sweep with ISO cutoffs, an explicit null for a rule that is off, and the limit", async () => {
    const { rpc, db } = client({ data: [{ unapproved: 3, approved: 1 }], error: null });
    const store = createMediaRetentionStore(db);
    await expect(
      store.markExpiredAssets({ unapprovedBefore: new Date("2026-09-11T12:00:00.000Z"), approvedBefore: null }, 100),
    ).resolves.toEqual({ unapproved: 3, approved: 1 });
    expect(rpc).toHaveBeenCalledWith("media_retention_sweep", {
      p_unapproved_before: "2026-09-11T12:00:00.000Z",
      p_approved_before: null,
      p_limit: 100,
    });
    // null, not undefined: a missing key wouldn't match the function's signature.
    const [, args] = rpc.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(Object.keys(args).sort()).toEqual(["p_approved_before", "p_limit", "p_unapproved_before"]);
  });

  it("throws on a database error (code kept, the caller reports it) and on an answer without counts", async () => {
    const failing = client({ data: null, error: { code: "22023", message: "a cutoff must be at least 7 days ago" } });
    await expect(
      createMediaRetentionStore(failing.db).markExpiredAssets({ unapprovedBefore: new Date(), approvedBefore: null }, 10),
    ).rejects.toThrow(/markExpiredAssets failed: 22023/);
    for (const data of [null, [], [{}], [{ unapproved: "1", approved: 0 }], [{ unapproved: 1.5, approved: 0 }]]) {
      const odd = client({ data, error: null });
      await expect(
        createMediaRetentionStore(odd.db).markExpiredAssets({ unapprovedBefore: null, approvedBefore: new Date() }, 10),
        JSON.stringify(data),
      ).rejects.toThrow(/no counts/);
    }
  });
});
