import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { MEDIA_TIMINGS } from "@/lib/media/config";
import {
  MEDIA_BUCKET,
  MediaStorageError,
  createSupabaseMediaStorage,
  mediaExtension,
  mediaPath,
  singleRange,
} from "@/lib/media/storage";
import type { Database } from "@/types/database";

const USER = "11111111-1111-4111-8111-111111111111";
const STORY = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const SIGNED = "http://127.0.0.1:54321/storage/v1/object/sign/media/u/s/f.mp4?token=secret";

function fakeClient() {
  const bucket = {
    upload: vi.fn<(...args: unknown[]) => Promise<{ data: unknown; error: unknown }>>(async () => ({ data: { path: "p" }, error: null })),
    createSignedUrl: vi.fn<(...args: unknown[]) => Promise<{ data: { signedUrl: string } | null; error: unknown }>>(async () => ({
      data: { signedUrl: SIGNED },
      error: null,
    })),
    remove: vi.fn<(...args: unknown[]) => Promise<{ data: unknown; error: unknown }>>(async () => ({ data: [], error: null })),
  };
  const from = vi.fn(() => bucket);
  const client = { storage: { from } } as unknown as SupabaseClient<Database>;
  return { client, bucket, from };
}

async function rejection(promise: Promise<unknown>): Promise<MediaStorageError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(MediaStorageError);
  return error as MediaStorageError;
}

describe("media paths", () => {
  it("build <user>/<story>/<file>.<ext> from lower-case UUIDs only", () => {
    expect(mediaPath(USER, STORY, FILE, "png")).toBe(`${USER}/${STORY}/${FILE}.png`);
    expect(() => mediaPath("ABCDEF00-1111-4111-8111-111111111111", STORY, FILE, "png")).toThrow(RangeError);
    expect(mediaPath("abcdef00-1111-4111-8111-111111111111", STORY, FILE, "jpg")).toMatch(/^abcdef00-/);
    expect(() => mediaPath("../etc", STORY, FILE, "png")).toThrow(RangeError);
    expect(() => mediaPath(USER, `${STORY}/x`, FILE, "mp4")).toThrow(RangeError);
    expect(() => mediaPath(USER, STORY, FILE, "svg" as "png")).toThrow(RangeError);
  });

  it("map validated types to extensions (nothing else)", () => {
    expect(mediaExtension("image/png")).toBe("png");
    expect(mediaExtension("image/jpeg")).toBe("jpg");
    expect(mediaExtension("video/mp4")).toBe("mp4");
    expect(() => mediaExtension("image/svg+xml")).toThrow(RangeError);
    expect(() => mediaExtension("text/html")).toThrow(RangeError);
  });

  it("pass on only one well-formed byte range", () => {
    expect(singleRange("bytes=0-99")).toBe("bytes=0-99");
    expect(singleRange("bytes=100-")).toBe("bytes=100-");
    expect(singleRange("bytes=-500")).toBe("bytes=-500");
    expect(singleRange(" bytes=1-2 ")).toBe("bytes=1-2");
    for (const ignored of [undefined, null, "", "bytes=-", "bytes=0-1,5-9", "items=0-1", "bytes=a-b", "bytes=0-99\r\nX: y", `bytes=${"9".repeat(16)}-`]) {
      expect(singleRange(ignored)).toBeUndefined();
    }
  });
});

describe("the Supabase media storage", () => {
  it("uploads to the private bucket without overwriting", async () => {
    const { client, bucket, from } = fakeClient();
    const storage = createSupabaseMediaStorage({ client });
    const bytes = new Uint8Array([1, 2, 3]);
    await storage.upload("u/s/f.png", bytes, "image/png");
    expect(from).toHaveBeenCalledWith(MEDIA_BUCKET);
    expect(bucket.upload).toHaveBeenCalledWith("u/s/f.png", bytes, { contentType: "image/png", upsert: false, cacheControl: "0" });
  });

  it("maps storage errors to fixed codes (never the service's message)", async () => {
    const { client, bucket } = fakeClient();
    const storage = createSupabaseMediaStorage({ client });
    bucket.upload.mockResolvedValueOnce({ data: null, error: { status: 400, statusCode: "409", error: "Duplicate", message: "The resource already exists" } });
    expect((await rejection(storage.upload("p", new Uint8Array(1), "image/png"))).code).toBe("ALREADY_EXISTS");
    bucket.upload.mockResolvedValueOnce({ data: null, error: { status: 500, statusCode: "500", message: "boom with a token=abc" } });
    const unavailable = await rejection(storage.upload("p", new Uint8Array(1), "image/png"));
    expect(unavailable.code).toBe("UNAVAILABLE");
    expect(unavailable.message).toBe("Media storage error: UNAVAILABLE");
    bucket.upload.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await rejection(storage.upload("p", new Uint8Array(1), "image/png"))).code).toBe("UNAVAILABLE");
    bucket.createSignedUrl.mockResolvedValueOnce({ data: null, error: { status: 400, statusCode: "404", message: "Object not found" } });
    expect((await rejection(storage.signedUrl("p", 60))).code).toBe("NOT_FOUND");
  });

  it("signs URLs for a bounded time only", async () => {
    const { client, bucket } = fakeClient();
    const storage = createSupabaseMediaStorage({ client });
    await expect(storage.signedUrl("u/s/f.png", MEDIA_TIMINGS.signedUrlProviderSeconds)).resolves.toBe(SIGNED);
    expect(bucket.createSignedUrl).toHaveBeenCalledWith("u/s/f.png", 3600);
    for (const ttl of [0, -1, 1.5, 24 * 3600 + 1, Number.NaN]) await expect(storage.signedUrl("p", ttl)).rejects.toThrow(RangeError);
  });

  it("streams through a short-lived signed URL with a single byte range, passing only length/range headers", async () => {
    const { client, bucket } = fakeClient();
    const fetch = vi.fn<(...args: unknown[]) => Promise<Response>>(
      async () =>
        new Response("abc", {
          status: 206,
          headers: {
            "content-length": "3",
            "content-range": "bytes 0-2/10",
            "accept-ranges": "bytes",
            "content-type": "text/html",
            "set-cookie": "a=b",
          },
        }),
    );
    const storage = createSupabaseMediaStorage({ client, fetch: fetch as unknown as typeof globalThis.fetch });
    const signal = new AbortController().signal;

    const result = await storage.stream("u/s/f.mp4", { range: "bytes=0-2", signal });

    expect(bucket.createSignedUrl).toHaveBeenCalledWith("u/s/f.mp4", MEDIA_TIMINGS.signedUrlServerSeconds);
    expect(fetch).toHaveBeenCalledWith(SIGNED, { headers: { range: "bytes=0-2" }, signal, redirect: "error", cache: "no-store" });
    expect(result.status).toBe(206);
    expect([...result.headers.keys()].sort()).toEqual(["accept-ranges", "content-length", "content-range"]);
    expect(await new Response(result.body).text()).toBe("abc");

    await storage.stream("u/s/f.mp4", { range: "bytes=0-1,4-5", signal });
    expect(fetch.mock.calls[1][1]).toMatchObject({ headers: {} });
  });

  it("maps the file's answers: 200, 416 without a body, missing → NOT_FOUND, others → UNAVAILABLE", async () => {
    const { client } = fakeClient();
    const answers = [
      new Response("whole", { status: 200, headers: { "content-length": "5" } }),
      new Response("", { status: 416, headers: { "content-range": "bytes */5" } }),
      new Response("{}", { status: 400 }),
      new Response("{}", { status: 404 }),
      new Response("{}", { status: 503 }),
    ];
    const fetch = vi.fn(async () => answers.shift() as Response);
    const storage = createSupabaseMediaStorage({ client, fetch: fetch as unknown as typeof globalThis.fetch });
    const signal = new AbortController().signal;

    await expect(storage.stream("p", { signal })).resolves.toMatchObject({ status: 200 });
    await expect(storage.stream("p", { signal, range: "bytes=9-" })).resolves.toMatchObject({ status: 416, body: null });
    expect((await rejection(storage.stream("p", { signal }))).code).toBe("NOT_FOUND");
    expect((await rejection(storage.stream("p", { signal }))).code).toBe("NOT_FOUND");
    expect((await rejection(storage.stream("p", { signal }))).code).toBe("UNAVAILABLE");

    fetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await rejection(storage.stream("p", { signal }))).code).toBe("UNAVAILABLE");
  });

  it("removes files in one call (none for an empty list)", async () => {
    const { client, bucket } = fakeClient();
    const storage = createSupabaseMediaStorage({ client });
    await storage.remove([]);
    expect(bucket.remove).not.toHaveBeenCalled();
    await storage.remove(["a", "b"]);
    expect(bucket.remove).toHaveBeenCalledWith(["a", "b"]);
    bucket.remove.mockResolvedValueOnce({ data: null, error: { status: 500, message: "x" } });
    expect((await rejection(storage.remove(["a"]))).code).toBe("UNAVAILABLE");
  });
});
