import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/media/assets/[id]: private media delivery. The session gives the
 * user (getAuthContext), the media service decides ownership
 * (getOwnedAsset), and the file streams through our own origin with byte
 * ranges (200 / 206 / 416). Every request that doesn't get the file gets the
 * same empty 404; the storage path and signed URLs never reach the browser.
 *
 * The session and the service are faked; storage is the in-memory fake with
 * the real adapter's interface (tests/support/fake-media.ts).
 */

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getOwnedAsset: vi.fn(),
  storage: { current: null as unknown },
}));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/media/service", () => ({ getMediaService: () => ({ getOwnedAsset: mocks.getOwnedAsset }) }));
vi.mock("@/lib/media/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/media/storage")>()),
  createSupabaseMediaStorage: () => mocks.storage.current,
}));

import * as route from "@/app/api/media/assets/[id]/route";
import { logger } from "@/lib/logger";
import type { MediaAssetRow } from "@/lib/media/repository";
import { MediaStorageError, type MediaStorage } from "@/lib/media/storage";
import { FakeMediaStorage } from "@/tests/support/fake-media";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const STORY = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const ASSET = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const FILE_ID = "7c6d5e4f-3a2b-4c1d-8e9f-a0b1c2d3e4f5";
const PATH = `${USER}/${STORY}/${FILE_ID}.mp4`;
const BYTES = Uint8Array.from({ length: 64 }, (_, i) => i);

function assetRow(overrides: Partial<MediaAssetRow> = {}): MediaAssetRow {
  return {
    id: ASSET,
    user_id: USER,
    story_id: STORY,
    kind: "video_clip",
    character_id: null,
    location_id: null,
    shot_id: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
    job_id: ASSET,
    bucket: "media",
    path: PATH,
    mime: "video/mp4",
    byte_size: BYTES.byteLength,
    width: 720,
    height: 1280,
    duration_ms: 5000,
    video_codec: "avc1",
    has_audio: true,
    sha256: "a".repeat(64),
    provider: "fake-video",
    model: "fake-video-1",
    status: "ready",
    created_at: "2026-10-10T12:00:00.000Z",
    ...overrides,
  };
}

let storage: FakeMediaStorage;

function get(id = ASSET, headers: Record<string, string> = {}, query = "", signal?: AbortSignal) {
  const request = new Request(`https://dramora.example/api/media/assets/${id}${query}`, { headers, signal });
  return route.GET(request, { params: Promise.resolve({ id }) });
}

async function bodyBytes(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

/** Every header the response carries, as an object (to compare whole answers). */
const headersOf = (response: Response) => Object.fromEntries(response.headers.entries());

beforeEach(async () => {
  vi.clearAllMocks();
  storage = new FakeMediaStorage();
  await storage.upload(PATH, BYTES, "video/mp4");
  mocks.storage.current = storage;
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "owner@example.com" }, supabase: {} });
  mocks.getOwnedAsset.mockResolvedValue(assetRow());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/media/assets/[id]", () => {
  it("exposes only GET", () => {
    expect(Object.keys(route).filter((key) => key !== "default")).toEqual(["GET"]);
  });

  it("streams the owner's whole file with the stored type, private and uncached", async () => {
    const response = await get();

    expect(response.status).toBe(200);
    expect(headersOf(response)).toEqual({
      "content-type": "video/mp4",
      "content-length": String(BYTES.byteLength),
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "content-disposition": expect.stringMatching(/^inline; filename="[a-z0-9]+(?:-[a-z0-9]+)*-video_clip-1a2b3c4d\.mp4"$/),
    });
    expect(await bodyBytes(response)).toEqual(BYTES);
    // Ownership from the session's user, never from the request.
    expect(mocks.getOwnedAsset).toHaveBeenCalledWith(USER, ASSET);
    expect(storage.streams).toEqual([{ path: PATH, range: undefined }]);
  });

  it("normalizes the id before asking the service", async () => {
    await get(ASSET.toUpperCase());
    expect(mocks.getOwnedAsset).toHaveBeenCalledWith(USER, ASSET);
  });

  it("takes the type from the asset row, never from storage", async () => {
    mocks.storage.current = {
      ...storage,
      stream: async () => ({
        status: 200,
        headers: new Headers({ "content-length": "4", "content-type": "text/html" }),
        body: new Response("<b>").body,
      }),
    } satisfies Partial<MediaStorage>;
    mocks.getOwnedAsset.mockResolvedValue(assetRow({ mime: "image/png", kind: "keyframe" }));

    const response = await get();

    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-disposition")).toMatch(/-keyframe-1a2b3c4d\.png"$/);
  });

  it.each([
    ["bytes=0-3", 0, 3],
    ["bytes=10-", 10, BYTES.byteLength - 1],
    ["bytes=-5", BYTES.byteLength - 5, BYTES.byteLength - 1],
    ["bytes=60-9999", 60, BYTES.byteLength - 1],
    [" bytes=0-0 ", 0, 0],
  ])("answers the range %s with 206 and exact Content-Range / Content-Length", async (range, start, end) => {
    const response = await get(ASSET, { range });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/${BYTES.byteLength}`);
    expect(response.headers.get("content-length")).toBe(String(end - start + 1));
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await bodyBytes(response)).toEqual(BYTES.subarray(start, end + 1));
  });

  it.each(["bytes=64-", "bytes=100-200", "bytes=-0"])("answers %s (outside the file) with 416 and the file size", async (range) => {
    const response = await get(ASSET, { range });

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe(`bytes */${BYTES.byteLength}`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-type")).toBeNull();
    expect(response.headers.get("content-disposition")).toBeNull();
    expect((await bodyBytes(response)).byteLength).toBe(0);
  });

  it("fills in the file size for a 416 that storage answered without one", async () => {
    mocks.storage.current = {
      ...storage,
      stream: async () => ({ status: 416, headers: new Headers(), body: null }),
    } satisfies Partial<MediaStorage>;
    const response = await get(ASSET, { range: "bytes=100-" });
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe(`bytes */${BYTES.byteLength}`);
  });

  it.each([
    ["several ranges", { range: "bytes=0-1,4-5" }],
    ["another unit", { range: "items=0-1" }],
    ["a malformed range", { range: "bytes=abc" }],
    ["a reversed range", { range: "bytes=9-3" }],
    ["a conditional range (If-Range: we send no validators)", { range: "bytes=0-3", "if-range": '"some-etag"' }],
  ])("serves the whole file (200) for %s", async (_label, headers) => {
    const response = await get(ASSET, headers);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-range")).toBeNull();
    expect(response.headers.get("content-length")).toBe(String(BYTES.byteLength));
    expect(await bodyBytes(response)).toEqual(BYTES);
  });

  it("passes only a single well-formed range on to storage", async () => {
    await get(ASSET, { range: "bytes=0-1,4-5" });
    await get(ASSET, { range: "bytes=0-3", "if-range": "Wed, 21 Oct 2026 07:28:00 GMT" });
    await get(ASSET, { range: "bytes=2-5" });
    expect(storage.streams.map((entry) => entry.range)).toEqual([undefined, undefined, "bytes=2-5"]);
  });

  it("asks the browser to save the file with ?download=1", async () => {
    const response = await get(ASSET, {}, "?download=1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="[a-z0-9]+(?:-[a-z0-9]+)*-video_clip-1a2b3c4d\.mp4"$/,
    );

    for (const [mime, kind, ext] of [
      ["image/png", "character_reference", "png"],
      ["image/jpeg", "keyframe", "jpg"],
    ] as const) {
      mocks.getOwnedAsset.mockResolvedValueOnce(assetRow({ mime, kind }));
      const image = await get(ASSET, {}, "?download=1");
      expect(image.headers.get("content-disposition")).toMatch(new RegExp(`-${kind}-1a2b3c4d\\.${ext}"$`));
      expect(image.headers.get("content-type")).toBe(mime);
    }

    // Anything but "1" shows the file.
    expect((await get(ASSET, {}, "?download=true")).headers.get("content-disposition")).toMatch(/^inline;/);
  });

  it("answers every request that doesn't get the file with the same empty 404", async () => {
    const answers: Response[] = [];

    // Signed out (no session, an anonymous one, or one the proxy couldn't verify).
    mocks.getAuthContext.mockResolvedValueOnce(null);
    answers.push(await get());
    expect(mocks.getOwnedAsset).not.toHaveBeenCalled();

    // Someone else's file, an unknown id, or a deleted file: the service returns null for all of them.
    mocks.getOwnedAsset.mockResolvedValueOnce(null);
    answers.push(await get());
    mocks.getOwnedAsset.mockResolvedValueOnce(null);
    answers.push(await get("00000000-0000-4000-8000-000000000000"));

    // A malformed id: refused before the session or the database is asked.
    const calls = mocks.getAuthContext.mock.calls.length;
    for (const id of ["not-a-uuid", "", `${ASSET}x`, `${ASSET}.mp4`, "../secret", "%00"]) answers.push(await get(id));
    expect(mocks.getAuthContext.mock.calls.length).toBe(calls);

    for (const response of answers) {
      expect(response.status).toBe(404);
      expect(headersOf(response)).toEqual({ "cache-control": "private, no-store" });
      expect((await bodyBytes(response)).byteLength).toBe(0);
    }
    // No file was read for any of them.
    expect(storage.streams).toEqual([]);
  });

  it("never sends the storage path, a signed URL or a redirect to the browser", async () => {
    for (const headers of [{}, { range: "bytes=0-3" }, { range: "bytes=999-" }] as Record<string, string>[]) {
      const response = await get(ASSET, headers, "?download=1");
      expect(response.headers.get("location")).toBeNull();
      const visible = JSON.stringify(headersOf(response));
      for (const secret of [PATH, FILE_ID, USER, STORY, "token=", "storage", "media/"]) {
        expect(visible).not.toContain(secret);
      }
    }
    // The route streams; it never asks for a signed URL to hand out.
    const source = readFileSync(join(__dirname, "..", "app/api/media/assets/[id]/route.ts"), "utf8");
    expect(source).not.toMatch(/\.signedUrl\(|redirect\(|Response\.redirect|[Ll]ocation/);
  });

  it("refuses to serve a row with a type or bucket outside the allow-list", async () => {
    for (const row of [assetRow({ mime: "text/html" }), assetRow({ mime: "image/svg+xml" }), assetRow({ bucket: "public" })]) {
      mocks.getOwnedAsset.mockResolvedValueOnce(row);
      const response = await get();
      expect(response.status).toBe(404);
    }
    expect(storage.streams).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith("media.asset_unservable", { assetId: ASSET });
  });

  it("answers 404 when the file is gone from storage, logging the inconsistency", async () => {
    await storage.remove([PATH]);
    const response = await get();
    expect(response.status).toBe(404);
    expect(headersOf(response)).toEqual({ "cache-control": "private, no-store" });
    expect(logger.error).toHaveBeenCalledWith("media.asset_file_missing", { assetId: ASSET });
  });

  it("answers 503 when the database or storage is unavailable", async () => {
    mocks.getOwnedAsset.mockRejectedValueOnce(new Error("db down"));
    expect((await get()).status).toBe(503);
    expect(logger.error).toHaveBeenCalledWith("media.asset_lookup_failed", expect.anything());

    storage.failNext("stream");
    const response = await get();
    expect(response.status).toBe(503);
    expect(headersOf(response)).toEqual({ "cache-control": "private, no-store" });
    expect(logger.error).toHaveBeenCalledWith("media.asset_stream_failed", { assetId: ASSET, code: "UNAVAILABLE" });
  });

  it("answers 503 for a range answer from storage it can't vouch for", async () => {
    for (const headers of [
      new Headers({ "content-length": "4" }),
      new Headers({ "content-range": "bytes 0-3/64", "content-length": "5" }),
      new Headers({ "content-range": "bytes 9-3/64" }),
      new Headers({ "content-range": "bytes 0-64/64" }),
    ]) {
      mocks.storage.current = {
        ...storage,
        stream: async () => ({ status: 206, headers, body: new Response("abcd").body }),
      } satisfies Partial<MediaStorage>;
      expect((await get(ASSET, { range: "bytes=0-3" })).status).toBe(503);
    }
    expect(logger.error).toHaveBeenCalledWith("media.asset_stream_failed", { assetId: ASSET, code: "BAD_RANGE_RESPONSE" });
  });

  it("stops reading from storage when the viewer goes away", async () => {
    let seen: AbortSignal | null = null;
    mocks.storage.current = {
      ...storage,
      stream: async (_path: string, options: { signal: AbortSignal }) => {
        seen = options.signal;
        return { status: 200, headers: new Headers({ "content-length": "4" }), body: new Response("abcd").body };
      },
    } satisfies Partial<MediaStorage>;
    const viewer = new AbortController();

    const response = await get(ASSET, {}, "", viewer.signal);
    expect(response.status).toBe(200);
    expect(seen!.aborted).toBe(false);
    viewer.abort();
    expect(seen!.aborted).toBe(true);

    // Gone before storage answered: no error logged (nobody to answer).
    vi.mocked(logger.error).mockClear();
    mocks.storage.current = {
      ...storage,
      stream: async (_path: string, options: { signal: AbortSignal }) => {
        if (options.signal.aborted) throw new DOMException("aborted", "AbortError");
        throw new Error("unexpected");
      },
    } satisfies Partial<MediaStorage>;
    const gone = new AbortController();
    gone.abort();
    expect((await get(ASSET, {}, "", gone.signal)).status).toBe(503);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("gives up when storage doesn't start answering in time", async () => {
    vi.useFakeTimers();
    mocks.storage.current = {
      ...storage,
      stream: (_path: string, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          // Like the real adapter: an aborted fetch rethrows the abort.
          options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
        }),
    } satisfies Partial<MediaStorage>;

    const pending = get();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(logger.error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;

    expect(response.status).toBe(503);
    expect(logger.error).toHaveBeenCalledWith("media.asset_stream_failed", { assetId: ASSET, code: "TIMEOUT" });
  });

  it("logs a storage error by its code only", async () => {
    mocks.storage.current = {
      ...storage,
      stream: async () => {
        throw new MediaStorageError("UNAVAILABLE", { status: 500 });
      },
    } satisfies Partial<MediaStorage>;
    expect((await get()).status).toBe(503);
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(PATH);
  });
});
