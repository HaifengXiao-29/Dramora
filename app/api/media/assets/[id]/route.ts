import { getAuthContext } from "@/lib/auth/session";
import { brand } from "@/lib/config/brand";
import { MEDIA_MIME } from "@/lib/config/media";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS } from "@/lib/media/config";
import type { MediaAssetRow } from "@/lib/media/repository";
import { getMediaService } from "@/lib/media/service";
import {
  MEDIA_BUCKET,
  createSupabaseMediaStorage,
  isMediaStorageError,
  mediaExtension,
  singleRange,
  type MediaStreamResult,
} from "@/lib/media/storage";
import { assetIdSchema } from "@/lib/validation/media";

/**
 * Private media delivery (decision record D-7): GET /api/media/assets/<id>
 * streams one of the signed-in user's stored files through our own origin,
 * so the browser never sees a storage URL or path (the CSP stays
 * same-origin). Byte ranges are honoured for video seeking.
 *
 *   200  the whole file          206  one byte range (Content-Range)
 *   416  a range outside the file (Content-Range: bytes * /size)
 *   404  everything else a viewer could ask for: signed out, a malformed id,
 *        someone else's file, an unknown or deleted one — all identical, so
 *        the answer never tells whether a file exists
 *   503  the database or storage is unavailable
 *
 * Ownership comes from the session (getAuthContext) and is checked by the
 * media service (getOwnedAsset: the user's own, ready asset). The type is the
 * validated one stored with the asset; responses are `private, no-store`
 * (nosniff is set for every route in next.config.ts). `?download=1` asks the
 * browser to save the file instead of showing it.
 */

/** Waiting for storage to start answering stops after this; the body itself streams for as long as it takes. */
const STORAGE_RESPONSE_TIMEOUT_MS = MEDIA_TIMINGS.assetStorageResponseTimeoutMs;

const SERVED_TYPES: ReadonlySet<string> = new Set(Object.values(MEDIA_MIME));

const CONTENT_RANGE = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/;
const UNSATISFIED_RANGE = /^bytes \*\/\d{1,15}$/;
const LENGTH = /^\d{1,15}$/;

/** The same answer for every request that doesn't get the file. */
function notFound(): Response {
  return new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });
}

function unavailable(): Response {
  return new Response(null, { status: 503, headers: { "Cache-Control": "private, no-store" } });
}

/** A filename prefix from the product name (lib/config/brand.ts), ASCII only: "ShortDrama AI" → "shortdrama-ai". */
function filenamePrefix(): string {
  const slug = brand.productName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "media";
}

/** `<product>-<kind>-<first 8 of the id>.<ext>`: built only from fixed values, enums and the id (never user text). */
function filename(asset: MediaAssetRow): string {
  return `${filenamePrefix()}-${asset.kind}-${asset.id.slice(0, 8)}.${mediaExtension(asset.mime)}`;
}

/** The response headers for the file, from the asset row (type) and storage's answer (lengths and ranges). */
function fileHeaders(asset: MediaAssetRow, file: MediaStreamResult, download: boolean): Headers | null {
  const headers = new Headers({ "Cache-Control": "private, no-store", "Accept-Ranges": "bytes" });
  const length = file.headers.get("content-length")?.trim();
  const range = file.headers.get("content-range")?.trim();

  if (file.status === 416) {
    headers.set("Content-Range", range && UNSATISFIED_RANGE.test(range) ? range : `bytes */${asset.byte_size}`);
    return headers;
  }

  // The validated type stored with the asset, never storage's (or the file's) own claim.
  headers.set("Content-Type", asset.mime);

  if (file.status === 206) {
    const match = range ? CONTENT_RANGE.exec(range) : null;
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    const size = Number(match[3]);
    if (end < start || end >= size) return null;
    const expected = end - start + 1;
    if (length && (!LENGTH.test(length) || Number(length) !== expected)) return null;
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    headers.set("Content-Length", String(expected));
  } else if (length && LENGTH.test(length)) {
    headers.set("Content-Length", length);
  }

  headers.set("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${filename(asset)}"`);
  return headers;
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id: raw } = await context.params;
  const id = assetIdSchema.safeParse(raw);
  if (!id.success) return notFound();

  const auth = await getAuthContext();
  if (!auth) return notFound();

  let asset: MediaAssetRow | null;
  try {
    // Ownership from the session only: the user's own, ready asset, or null.
    asset = await getMediaService().getOwnedAsset(auth.user.id, id.data);
  } catch (error) {
    logger.error("media.asset_lookup_failed", { error });
    return unavailable();
  }
  if (!asset) return notFound();
  if (!SERVED_TYPES.has(asset.mime) || asset.bucket !== MEDIA_BUCKET) {
    // The database only stores these; never serve anything else.
    logger.error("media.asset_unservable", { assetId: asset.id });
    return notFound();
  }

  // One well-formed byte range, unless the request makes it conditional
  // (If-Range: we send no validators, so the whole file is the safe answer).
  const range = request.headers.has("if-range") ? undefined : singleRange(request.headers.get("range"));
  const download = new URL(request.url).searchParams.get("download") === "1";

  // Aborted when the viewer goes away, or when storage doesn't start answering in time.
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (request.signal.aborted) abort();
  else request.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, STORAGE_RESPONSE_TIMEOUT_MS);

  let file: MediaStreamResult;
  try {
    file = await createSupabaseMediaStorage().stream(asset.path, { range, signal: controller.signal });
  } catch (error) {
    if (isMediaStorageError(error) && error.code === "NOT_FOUND") {
      // The row says ready but the file is gone: an inconsistency worth knowing about.
      logger.error("media.asset_file_missing", { assetId: asset.id });
      return notFound();
    }
    if (request.signal.aborted) return unavailable(); // the viewer went away: nobody to answer
    logger.error("media.asset_stream_failed", {
      assetId: asset.id,
      code: isMediaStorageError(error) ? error.code : controller.signal.aborted ? "TIMEOUT" : "UNKNOWN",
    });
    return unavailable();
  } finally {
    clearTimeout(timer);
  }

  const headers = fileHeaders(asset, file, download);
  if (!headers) {
    await file.body?.cancel().catch(() => undefined);
    logger.error("media.asset_stream_failed", { assetId: asset.id, code: "BAD_RANGE_RESPONSE" });
    return unavailable();
  }
  if (file.status === 416) {
    await file.body?.cancel().catch(() => undefined);
    return new Response(null, { status: 416, headers });
  }
  return new Response(file.body, { status: file.status, headers });
}
