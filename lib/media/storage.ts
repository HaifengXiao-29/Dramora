import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { MEDIA_TIMINGS } from "@/lib/media/config";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

/**
 * Private media storage (decision D-7): one private Supabase Storage bucket,
 * touched only by the server with the service role (the bucket has no
 * storage.objects policies, so no browser or user session can read or write
 * it). Browsers get files only through GET /api/media/assets/[id], which
 * checks ownership and streams them; signed URLs are made only here, for the
 * server itself (short-lived) and for providers fetching input images, and
 * are never logged or sent to a browser.
 *
 * Files are written once (no overwrite) to a path no other file ever uses,
 * after validation (lib/media/validate.ts). Deleting an asset row leaves a
 * tombstone (database trigger) that the worker drains with remove().
 */

export const MEDIA_BUCKET = "media";

export type MediaStorageErrorCode = "NOT_FOUND" | "ALREADY_EXISTS" | "UNAVAILABLE";

/** A storage failure, normalized. The message is fixed: never a URL, token or path. */
export class MediaStorageError extends Error {
  readonly code: MediaStorageErrorCode;
  /** The storage service's HTTP status, when it answered. */
  readonly status?: number;

  constructor(code: MediaStorageErrorCode, options: { status?: number; cause?: unknown } = {}) {
    super(`Media storage error: ${code}`, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "MediaStorageError";
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
  }
}

export function isMediaStorageError(error: unknown): error is MediaStorageError {
  return error instanceof MediaStorageError;
}

export type MediaStreamResult = {
  /** 200 the whole file, 206 the requested byte range, 416 a range outside the file (no body). */
  status: 200 | 206 | 416;
  /** Only content-length, content-range and accept-ranges (the route sets the type from the asset row). */
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
};

export interface MediaStorage {
  /** Stores a new file; never overwrites (ALREADY_EXISTS). */
  upload(path: string, bytes: Uint8Array, mime: string): Promise<void>;
  /** A URL to read the file for `ttlSeconds` (server-side or provider use only; never logged). */
  signedUrl(path: string, ttlSeconds: number): Promise<string>;
  /** Reads the file (one byte range when `range` is a single "bytes=a-b" range). NOT_FOUND when it doesn't exist. */
  stream(path: string, options: { range?: string; signal: AbortSignal }): Promise<MediaStreamResult>;
  /** Deletes files; paths that don't exist are ignored (idempotent). */
  remove(paths: string[]): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type MediaFileExtension = "png" | "jpg" | "mp4";

/** The file extension of a validated file's type. */
export function mediaExtension(mime: string): MediaFileExtension {
  switch (mime) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "video/mp4":
      return "mp4";
    default:
      throw new RangeError("mediaExtension: unsupported type");
  }
}

/**
 * Where a file lives in the bucket: `<user>/<story>/<file id>.<ext>`, built
 * only from lower-case UUIDs (never from user text), so it can't escape its
 * folder or collide. Every upload passes a fresh id, so a path is never
 * reused and a tombstone can only ever delete its own file.
 */
export function mediaPath(userId: string, storyId: string, assetId: string, ext: MediaFileExtension): string {
  if (![userId, storyId, assetId].every((id) => UUID.test(id))) throw new RangeError("mediaPath: ids must be lower-case UUIDs");
  if (!["png", "jpg", "mp4"].includes(ext)) throw new RangeError("mediaPath: unsupported extension");
  return `${userId}/${storyId}/${assetId}.${ext}`;
}

/** Only a single, well-formed byte range is passed on; anything else is served whole (200), as HTTP allows. */
const SINGLE_RANGE = /^bytes=(\d{1,15})?-(\d{1,15})?$/;

export function singleRange(range: string | undefined | null): string | undefined {
  const value = range?.trim();
  if (!value) return undefined;
  const match = SINGLE_RANGE.exec(value);
  if (!match || (match[1] === undefined && match[2] === undefined)) return undefined;
  return value;
}

const PASSED_HEADERS = ["content-length", "content-range", "accept-ranges"] as const;

type StorageApiErrorLike = { status?: unknown; statusCode?: unknown; error?: unknown };

/** storage-js errors → our codes. The service answers a duplicate upload with 400 + statusCode "409". */
function toStorageError(error: unknown): MediaStorageError {
  const value = (error ?? {}) as StorageApiErrorLike;
  const status = typeof value.status === "number" ? value.status : undefined;
  const statusCode = typeof value.statusCode === "string" ? value.statusCode : undefined;
  if (statusCode === "409" || status === 409 || value.error === "Duplicate") {
    return new MediaStorageError("ALREADY_EXISTS", { status, cause: error });
  }
  if (statusCode === "404" || status === 404 || value.error === "not_found") {
    return new MediaStorageError("NOT_FOUND", { status, cause: error });
  }
  return new MediaStorageError("UNAVAILABLE", { status, cause: error });
}

/**
 * The production storage: the "media" bucket through the service-role
 * client. `fetch` (reading signed URLs for streaming) is injectable for tests.
 */
export function createSupabaseMediaStorage(
  options: { client?: SupabaseClient<Database>; fetch?: typeof fetch } = {},
): MediaStorage {
  const client = options.client ?? createAdminClient();
  const doFetch = options.fetch ?? fetch;
  const bucket = () => client.storage.from(MEDIA_BUCKET);

  async function signedUrl(path: string, ttlSeconds: number): Promise<string> {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 24 * 3600) throw new RangeError("signedUrl: invalid ttl");
    let result;
    try {
      result = await bucket().createSignedUrl(path, ttlSeconds);
    } catch (error) {
      throw toStorageError(error);
    }
    if (result.error || !result.data?.signedUrl) throw toStorageError(result.error);
    return result.data.signedUrl;
  }

  return {
    async upload(path, bytes, mime) {
      let result;
      try {
        // Sent as "cache-control: max-age=0": files are served only through our own route, never cached.
        result = await bucket().upload(path, bytes, { contentType: mime, upsert: false, cacheControl: "0" });
      } catch (error) {
        throw toStorageError(error);
      }
      if (result.error) throw toStorageError(result.error);
    },

    signedUrl,

    async stream(path, { range, signal }) {
      // A short-lived URL used once, here; the browser never sees it.
      const url = await signedUrl(path, MEDIA_TIMINGS.signedUrlServerSeconds);
      const passedRange = singleRange(range);
      let response: Response;
      try {
        response = await doFetch(url, {
          headers: passedRange ? { range: passedRange } : {},
          signal,
          redirect: "error",
          cache: "no-store",
        });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new MediaStorageError("UNAVAILABLE", { cause: error });
      }
      const headers = new Headers();
      for (const name of PASSED_HEADERS) {
        const value = response.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      if (response.status === 200 || response.status === 206) {
        return { status: response.status, headers, body: response.body };
      }
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 416) return { status: 416, headers, body: null };
      // Supabase answers an unknown object on a signed URL with 400 or 404.
      if (response.status === 400 || response.status === 404) throw new MediaStorageError("NOT_FOUND", { status: response.status });
      throw new MediaStorageError("UNAVAILABLE", { status: response.status });
    },

    async remove(paths) {
      if (paths.length === 0) return;
      let result;
      try {
        result = await bucket().remove(paths);
      } catch (error) {
        throw toStorageError(error);
      }
      if (result.error) throw toStorageError(result.error);
    },
  };
}
