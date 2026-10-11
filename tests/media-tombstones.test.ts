import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "@/lib/logger";
import { isMediaStorageError } from "@/lib/media/storage";
import { TOMBSTONE_BATCH, drainMediaTombstones, withDeadline } from "@/lib/media/tombstones";
import { FakeClock, FakeMediaStorage, pngBytes } from "@/tests/support/fake-media";
import { FakeMediaRepository } from "@/tests/support/fake-media-repository";

function setup() {
  const clock = new FakeClock();
  const repo = new FakeMediaRepository(clock.now);
  const storage = new FakeMediaStorage(clock);
  return { repo, storage };
}

describe("drainMediaTombstones (deleted files; Storage and the database only)", () => {
  it("removes the tombstoned files of the media bucket, then the tombstones", async () => {
    const { repo, storage } = setup();
    await storage.upload("u/s/a.png", pngBytes(), "image/png");
    await storage.upload("u/s/b.png", pngBytes(), "image/png");
    await repo.addTombstone("media", "u/s/a.png");
    await repo.addTombstone("media", "u/s/b.png");
    await repo.addTombstone("media", "u/s/a.png"); // idempotent
    await repo.addTombstone("elsewhere", "x/y.png"); // another bucket: never touched

    await expect(drainMediaTombstones({ repo, storage })).resolves.toEqual({ removed: 2, failed: false });
    expect(storage.has("u/s/a.png")).toBe(false);
    expect(storage.has("u/s/b.png")).toBe(false);
    expect([...repo.tombstones.values()].map((row) => row.bucket)).toEqual(["elsewhere"]);
    expect(storage.removed.sort()).toEqual(["u/s/a.png", "u/s/b.png"]);

    // Nothing left in the media bucket: no storage call.
    await expect(drainMediaTombstones({ repo, storage })).resolves.toEqual({ removed: 0, failed: false });
    expect(storage.removed).toHaveLength(2);
  });

  it("keeps the tombstones (one attempt more) when removal fails or hangs, and reports it", async () => {
    const { repo, storage } = setup();
    await repo.addTombstone("media", "u/s/a.png");
    storage.failNext("remove");
    await expect(drainMediaTombstones({ repo, storage })).resolves.toEqual({ removed: 0, failed: true });
    expect([...repo.tombstones.values()][0].attempts).toBe(1);
    expect(logger.error).toHaveBeenCalledWith("media.tombstones_remove_failed", expect.objectContaining({ count: 1 }));

    const hanging = { remove: () => new Promise<void>(() => undefined) };
    await expect(drainMediaTombstones({ repo, storage: hanging, timings: { storageCallTimeoutMs: 10 } })).resolves.toEqual({
      removed: 0,
      failed: true,
    });
    expect([...repo.tombstones.values()][0].attempts).toBe(2);

    await expect(drainMediaTombstones({ repo, storage })).resolves.toEqual({ removed: 1, failed: false });
    expect(repo.tombstones.size).toBe(0);
  });

  it("never throws: a failed lookup is reported", async () => {
    const { repo, storage } = setup();
    repo.failNext("listTombstones");
    await expect(drainMediaTombstones({ repo, storage })).resolves.toEqual({ removed: 0, failed: true });
    expect(logger.error).toHaveBeenCalledWith("media.tombstones_lookup_failed", expect.anything());
  });

  it("reads one bounded batch", async () => {
    const { repo, storage } = setup();
    for (let i = 0; i < TOMBSTONE_BATCH + 5; i++) await repo.addTombstone("media", `u/s/${i}.png`);
    await expect(drainMediaTombstones({ repo, storage })).resolves.toEqual({ removed: TOMBSTONE_BATCH, failed: false });
    expect(repo.tombstones.size).toBe(5);
  });
});

describe("withDeadline", () => {
  it("passes a settled call through and turns a hanging one into a storage UNAVAILABLE error", async () => {
    await expect(withDeadline(Promise.resolve(7), 50)).resolves.toBe(7);
    await expect(withDeadline(Promise.reject(new Error("boom")), 50)).rejects.toThrow("boom");
    const error = await withDeadline(new Promise(() => undefined), 5).catch((reason: unknown) => reason);
    expect(isMediaStorageError(error) && error.code === "UNAVAILABLE").toBe(true);
  });
});
