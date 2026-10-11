import "server-only";

import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import { MEDIA_MIME } from "@/lib/config/media";

/**
 * Validation of generated files before they are stored (decision D-7).
 * Provider output is untrusted: the type comes from the bytes (never a file
 * name, URL or a provider's declared type, which only has to agree), and the
 * file's structure is parsed, not just its first bytes, so HTML, SVG, a PNG
 * labelled as a video, a truncated download or a polyglot with trailing data
 * are refused. Nothing here decodes pixels or samples.
 *
 *   PNG   signature, IHDR first (CRC-checked, valid depth/colour type), every
 *         chunk's CRC, IDAT present and contiguous, IEND last (no trailing
 *         bytes), no animation (APNG).
 *   JPEG  SOI, well-formed segments, exactly one SOF0/SOF1/SOF2 frame
 *         (8-bit, 1 or 3 components), SOS entropy data, EOI last.
 *   MP4   ftyp first with an MP4 brand, boxes (32- and 64-bit sizes) inside
 *         their parents, exactly one moov (mvhd v0/v1 duration), not
 *         fragmented, media data present, one enabled video track
 *         (tkhd dimensions, hdlr 'vide', stsd codec from VIDEO_CODECS), audio
 *         tracks (hdlr 'soun', stsd codec from AUDIO_CODECS).
 *
 * A failure throws MediaValidationError: the job settles as INVALID_OUTPUT.
 */

export type MediaValidationReason =
  | "empty"
  | "too_large"
  /** Not a PNG/JPEG (images) or MP4 (clips) by its bytes, or a variant we don't accept (APNG, lossless JPEG). */
  | "unsupported_type"
  /** The provider declared a different type than the bytes are. */
  | "mime_mismatch"
  | "truncated"
  | "malformed"
  | "dimensions"
  /** Not one of the allowed 9:16 sizes. */
  | "size_not_allowed"
  | "duration"
  | "missing_video"
  | "missing_audio"
  | "unsupported_codec"
  | "fragmented";

export class MediaValidationError extends Error {
  readonly reason: MediaValidationReason;

  constructor(reason: MediaValidationReason) {
    super(`Media validation failed: ${reason}`);
    this.name = "MediaValidationError";
    this.reason = reason;
  }
}

export function isMediaValidationError(error: unknown): error is MediaValidationError {
  return error instanceof MediaValidationError;
}

function fail(reason: MediaValidationReason): never {
  throw new MediaValidationError(reason);
}

/** [width, height] in pixels. */
export type PixelSize = readonly [number, number];

/** Larger sides than this are refused outright (the allowed sizes are far below it). */
export const MAX_MEDIA_DIMENSION = 8_192;

/** Codecs (stsd sample-entry fourcc) of a clip's video track: H.264, H.265, AV1, VP9. */
export const VIDEO_CODECS: readonly string[] = ["avc1", "avc3", "hvc1", "hev1", "av01", "vp09"];
/** Codecs of a clip's audio tracks: AAC, Opus, (E-)AC-3, FLAC. */
export const AUDIO_CODECS: readonly string[] = ["mp4a", "Opus", "ac-3", "ec-3", "fLaC"];

/** ftyp brands of MP4 files (ISO base media); QuickTime ("qt  "), HEIF/AVIF images etc. are refused. */
const MP4_BRANDS = new Set(["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "M4V "]);

/** Without an explicit size list, a clip must be 9:16 within this relative tolerance (output sizes aren't documented). */
const ASPECT_9X16 = 9 / 16;
const ASPECT_TOLERANCE = 0.01;

/** Work bounds for hostile files (far above anything real). */
const MAX_PNG_CHUNKS = 10_000;
const MAX_JPEG_SEGMENTS = 10_000;
const MAX_MP4_BOXES = 10_000;

// ------------------------------------------------------------------ reading

/**
 * Reads a stream (or a fetch Response's body) into memory, refusing more than
 * `maxBytes` (MediaValidationError "too_large"): a declared Content-Length
 * above the cap is refused before reading, and reading stops at the first
 * chunk past it. An aborted `signal` cancels the read and rethrows its reason.
 */
export async function readCapped(
  source: ReadableStream<Uint8Array> | Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError("readCapped: invalid maxBytes");
  let stream: ReadableStream<Uint8Array> | null;
  if (source instanceof Response) {
    const declared = source.headers.get("content-length")?.trim();
    if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
      await source.body?.cancel().catch(() => undefined);
      fail("too_large");
    }
    stream = source.body;
  } else {
    stream = source;
  }
  if (!stream) return new Uint8Array(0);

  const abortReason = () => signal?.reason ?? new DOMException("The read was aborted.", "AbortError");
  if (signal?.aborted) {
    await stream.cancel().catch(() => undefined);
    throw abortReason();
  }

  const reader = stream.getReader();
  const onAbort = () => void reader.cancel().catch(() => undefined);
  signal?.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      // A cancelled read ends like a finished one: never return a partial file as complete.
      if (signal?.aborted) throw abortReason();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail("malformed");
      total += value.byteLength;
      if (total > maxBytes) fail("too_large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// ------------------------------------------------------------------ helpers

function u16(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}

function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

/** A 64-bit big-endian integer, or null when it exceeds Number.MAX_SAFE_INTEGER. */
function u64(b: Uint8Array, o: number): number | null {
  const high = u32(b, o);
  const low = u32(b, o + 4);
  if (high > 0x1f_ffff) return null;
  return high * 0x1_0000_0000 + low;
}

function ascii(b: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...b.subarray(start, start + length));
}

function startsWith(b: Uint8Array, prefix: readonly number[], at = 0): boolean {
  return b.length >= at + prefix.length && prefix.every((value, index) => b[at + index] === value);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SOI = [0xff, 0xd8, 0xff];
const FTYP = [0x66, 0x74, 0x79, 0x70];

/** The file type its bytes say (signature only; parsing decides whether it is well-formed). */
function sniff(b: Uint8Array): "png" | "jpeg" | "mp4" | null {
  if (startsWith(b, PNG_SIGNATURE)) return "png";
  if (startsWith(b, JPEG_SOI)) return "jpeg";
  if (startsWith(b, FTYP, 4)) return "mp4";
  return null;
}

/** "image/PNG; charset=binary" → "image/png"; the common "image/jpg" alias counts as JPEG. */
function normalizeMime(value: string): string {
  const type = value.split(";")[0].trim().toLowerCase();
  return type === "image/jpg" ? MEDIA_MIME.jpeg : type;
}

function checkByteSize(bytes: Uint8Array, maxBytes: number) {
  if (!(bytes instanceof Uint8Array)) fail("malformed");
  if (bytes.byteLength === 0) fail("empty");
  if (bytes.byteLength > maxBytes) fail("too_large");
}

function checkDimensions(width: number, height: number) {
  if (!(width > 0 && height > 0 && width <= MAX_MEDIA_DIMENSION && height <= MAX_MEDIA_DIMENSION)) fail("dimensions");
}

function isAllowedSize(width: number, height: number, allowed: readonly PixelSize[]): boolean {
  return allowed.some(([w, h]) => w === width && h === height);
}

// ------------------------------------------------------------------ PNG

/** Allowed bit depths per PNG colour type. */
const PNG_DEPTHS: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const APNG_CHUNKS = new Set(["acTL", "fcTL", "fdAT"]);
const KNOWN_CRITICAL = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);

function parsePng(b: Uint8Array): { width: number; height: number } {
  let offset = PNG_SIGNATURE.length;
  let chunks = 0;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let sawPalette = false;
  let sawData = false;
  let dataEnded = false;

  for (;;) {
    if (offset + 12 > b.length) fail("truncated");
    const length = u32(b, offset);
    if (length > 0x7fff_ffff) fail("malformed");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > b.length) fail("truncated");
    for (let i = offset + 4; i < dataStart; i++) {
      const c = b[i];
      if (!((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a))) fail("malformed");
    }
    const type = ascii(b, offset + 4, 4);
    if ((crc32(b.subarray(offset + 4, dataEnd)) >>> 0) !== u32(b, dataEnd)) fail("malformed");
    if (++chunks > MAX_PNG_CHUNKS) fail("malformed");

    if (chunks === 1) {
      if (type !== "IHDR" || length !== 13) fail("malformed");
      width = u32(b, dataStart);
      height = u32(b, dataStart + 4);
      const depth = b[dataStart + 8];
      colorType = b[dataStart + 9];
      const [compression, filter, interlace] = [b[dataStart + 10], b[dataStart + 11], b[dataStart + 12]];
      if (!PNG_DEPTHS[colorType]?.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) fail("malformed");
    } else if (type === "IHDR") {
      fail("malformed");
    } else if (APNG_CHUNKS.has(type)) {
      fail("unsupported_type");
    } else if (type === "PLTE") {
      if (sawData || sawPalette) fail("malformed");
      sawPalette = true;
    } else if (type === "IDAT") {
      // Image data chunks must be consecutive.
      if (dataEnded) fail("malformed");
      sawData = true;
    } else if (type === "IEND") {
      if (length !== 0) fail("malformed");
      offset = dataEnd + 4;
      break;
    } else if (type.charCodeAt(0) < 0x61 && !KNOWN_CRITICAL.has(type)) {
      // An unknown critical chunk (upper-case first letter): a decoder must refuse the file.
      fail("malformed");
    }
    if (sawData && type !== "IDAT") dataEnded = true;
    offset = dataEnd + 4;
  }

  // Nothing may follow IEND (a polyglot's payload would).
  if (offset !== b.length) fail("malformed");
  if (!sawData || (colorType === 3 && !sawPalette)) fail("malformed");
  checkDimensions(width, height);
  return { width, height };
}

// ------------------------------------------------------------------ JPEG

/** SOFn markers (C4 DHT, C8 JPG and CC DAC are not frames). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** Skips entropy-coded data after SOS; returns the offset of the next marker's 0xFF. */
function skipEntropyData(b: Uint8Array, start: number): number {
  let i = start;
  for (;;) {
    i = b.indexOf(0xff, i);
    if (i === -1 || i + 1 >= b.length) fail("truncated");
    const next = b[i + 1];
    // Stuffed 0xFF, restart markers and fill bytes belong to the data.
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) i += 2;
    else if (next === 0xff) i += 1;
    else return i;
  }
}

function parseJpeg(b: Uint8Array): { width: number; height: number } {
  let offset = 2;
  let frame: { width: number; height: number } | null = null;
  let scanned = false;
  let segments = 0;

  for (;;) {
    if (offset >= b.length) fail("truncated");
    if (b[offset] !== 0xff) fail("malformed");
    while (offset < b.length && b[offset] === 0xff) offset++;
    if (offset >= b.length) fail("truncated");
    const marker = b[offset++];

    if (marker === 0xd9) {
      // EOI: the file must end here, after a frame and its scan data.
      if (!frame || !scanned) fail("malformed");
      if (offset !== b.length) fail("malformed");
      return frame as { width: number; height: number };
    }
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) fail("malformed");
    if (++segments > MAX_JPEG_SEGMENTS) fail("malformed");
    if (marker === 0x01) continue; // TEM: no length

    if (offset + 2 > b.length) fail("truncated");
    const length = u16(b, offset);
    if (length < 2) fail("malformed");
    const end = offset + length;
    if (end > b.length) fail("truncated");
    const data = b.subarray(offset + 2, end);

    if (isStartOfFrame(marker)) {
      // Baseline, extended sequential and progressive Huffman only.
      if (marker !== 0xc0 && marker !== 0xc1 && marker !== 0xc2) fail("unsupported_type");
      if (frame) fail("malformed");
      if (data.length < 6) fail("malformed");
      const components = data[5];
      if (data[0] !== 8 || (components !== 1 && components !== 3) || data.length !== 6 + 3 * components) fail("malformed");
      const height = u16(data, 1);
      const width = u16(data, 3);
      checkDimensions(width, height);
      frame = { width, height };
    }

    offset = end;
    if (marker === 0xda) {
      // SOS: a frame must come first; its header names 1–4 components.
      const components = data[0];
      if (!frame || data.length !== 4 + 2 * components || components < 1 || components > 4) fail("malformed");
      scanned = true;
      offset = skipEntropyData(b, offset);
    }
  }
}

// ------------------------------------------------------------------ MP4

type Mp4Box = { type: string; start: number; dataStart: number; end: number };

/** The boxes in [start, end): sizes checked against the parent (64-bit sizes; size 0 = to the end, top level only). */
function mp4Boxes(b: Uint8Array, start: number, end: number, topLevel: boolean, budget: { boxes: number }): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  const overflow: MediaValidationReason = topLevel ? "truncated" : "malformed";
  let offset = start;
  while (offset < end) {
    if (end - offset < 8) fail(overflow);
    if (--budget.boxes < 0) fail("malformed");
    let size: number | null = u32(b, offset);
    let header = 8;
    if (size === 1) {
      if (end - offset < 16) fail(overflow);
      size = u64(b, offset + 8);
      if (size === null) fail("malformed");
      header = 16;
    } else if (size === 0) {
      if (!topLevel) fail("malformed");
      size = end - offset;
    }
    const boxSize = size as number;
    if (boxSize < header) fail("malformed");
    if (offset + boxSize > end) fail(overflow);
    for (let i = offset + 4; i < offset + 8; i++) if (b[i] < 0x20 || b[i] > 0x7e) fail("malformed");
    boxes.push({ type: ascii(b, offset + 4, 4), start: offset, dataStart: offset + header, end: offset + boxSize });
    offset += boxSize;
  }
  return boxes;
}

function only(boxes: Mp4Box[], type: string): Mp4Box {
  const found = boxes.filter((box) => box.type === type);
  if (found.length !== 1) fail("malformed");
  return found[0];
}

function children(b: Uint8Array, box: Mp4Box, budget: { boxes: number }): Mp4Box[] {
  return mp4Boxes(b, box.dataStart, box.end, false, budget);
}

/** mvhd → duration in milliseconds. */
function movieDurationMs(b: Uint8Array, mvhd: Mp4Box): number {
  const ds = mvhd.dataStart;
  const length = mvhd.end - ds;
  const version = b[ds];
  let timescale: number;
  let duration: number | null;
  if (version === 0) {
    if (length < 100) fail("malformed");
    timescale = u32(b, ds + 12);
    duration = u32(b, ds + 16);
    if (duration === 0xffff_ffff) fail("duration"); // unknown duration
  } else if (version === 1) {
    if (length < 112) fail("malformed");
    timescale = u32(b, ds + 20);
    if (u32(b, ds + 24) === 0xffff_ffff && u32(b, ds + 28) === 0xffff_ffff) fail("duration");
    duration = u64(b, ds + 24);
    if (duration === null) fail("malformed");
  } else {
    return fail("malformed");
  }
  if (timescale === 0) fail("malformed");
  const ms = Math.round(((duration as number) * 1000) / timescale);
  if (!Number.isSafeInteger(ms) || ms <= 0) fail("duration");
  return ms;
}

type Mp4Track = { handler: string; enabled: boolean; width: number; height: number; codec: string };

function parseTrack(b: Uint8Array, trak: Mp4Box, budget: { boxes: number }): Mp4Track {
  const trakChildren = children(b, trak, budget);
  const tkhd = only(trakChildren, "tkhd");
  const ds = tkhd.dataStart;
  const length = tkhd.end - ds;
  const version = b[ds];
  if (version > 1 || length < (version === 0 ? 84 : 96)) fail("malformed");
  const flags = (b[ds + 1] << 16) | (b[ds + 2] << 8) | b[ds + 3];
  const sizeAt = ds + (version === 0 ? 76 : 88);
  // 16.16 fixed point.
  const width = Math.round(u32(b, sizeAt) / 0x1_0000);
  const height = Math.round(u32(b, sizeAt + 4) / 0x1_0000);

  const mdia = only(trakChildren, "mdia");
  const mdiaChildren = children(b, mdia, budget);
  const hdlr = only(mdiaChildren, "hdlr");
  if (hdlr.end - hdlr.dataStart < 24) fail("malformed");
  const handler = ascii(b, hdlr.dataStart + 8, 4);
  const stbl = only(children(b, only(mdiaChildren, "minf"), budget), "stbl");
  const stsd = only(children(b, stbl, budget), "stsd");
  if (stsd.end - stsd.dataStart < 8 || u32(b, stsd.dataStart + 4) < 1) fail("malformed");
  const entries = mp4Boxes(b, stsd.dataStart + 8, stsd.end, false, budget);
  if (entries.length === 0) fail("malformed");
  return { handler, enabled: (flags & 1) === 1, width, height, codec: entries[0].type };
}

function parseMp4(b: Uint8Array): { width: number; height: number; durationMs: number; hasAudio: boolean; videoCodec: string } {
  const budget = { boxes: MAX_MP4_BOXES };
  const top = mp4Boxes(b, 0, b.length, true, budget);

  const ftyp = top[0];
  if (ftyp?.type !== "ftyp") fail("unsupported_type");
  const brandBytes = ftyp.end - ftyp.dataStart;
  if (brandBytes < 8 || brandBytes % 4 !== 0) fail("malformed");
  const brands = [ascii(b, ftyp.dataStart, 4)];
  for (let o = ftyp.dataStart + 8; o < ftyp.end; o += 4) brands.push(ascii(b, o, 4));
  if (!brands.some((brand) => MP4_BRANDS.has(brand))) fail("unsupported_type");
  if (top.filter((box) => box.type === "ftyp").length !== 1) fail("malformed");

  if (top.some((box) => ["moof", "mfra", "sidx", "styp", "ssix"].includes(box.type))) fail("fragmented");
  const moov = only(top, "moov");
  if (!top.some((box) => box.type === "mdat" && box.end > box.dataStart)) fail("malformed");

  const moovChildren = children(b, moov, budget);
  if (moovChildren.some((box) => box.type === "mvex")) fail("fragmented");
  const durationMs = movieDurationMs(b, only(moovChildren, "mvhd"));

  const tracks = moovChildren.filter((box) => box.type === "trak").map((trak) => parseTrack(b, trak, budget));
  const video = tracks.filter((track) => track.enabled && track.handler === "vide");
  if (video.length === 0) fail("missing_video");
  if (video.length > 1) fail("malformed");
  const [track] = video;
  if (!VIDEO_CODECS.includes(track.codec)) fail("unsupported_codec");
  checkDimensions(track.width, track.height);

  const audio = tracks.filter((entry) => entry.enabled && entry.handler === "soun");
  if (audio.some((entry) => !AUDIO_CODECS.includes(entry.codec))) fail("unsupported_codec");

  return { width: track.width, height: track.height, durationMs, hasAudio: audio.length > 0, videoCodec: track.codec };
}

// ------------------------------------------------------------------ public

export type ValidatedImage = {
  mime: typeof MEDIA_MIME.png | typeof MEDIA_MIME.jpeg;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
};

/**
 * A generated image (character reference or keyframe): PNG or JPEG by its
 * bytes, well-formed, at most `maxBytes`, exactly one of `allowedSizes`.
 * `declaredMime` (the provider's answer), when given, must agree.
 */
export function validateImage(
  bytes: Uint8Array,
  options: { maxBytes: number; allowedSizes: readonly PixelSize[]; declaredMime?: string },
): ValidatedImage {
  checkByteSize(bytes, options.maxBytes);
  const type = sniff(bytes);
  if (type !== "png" && type !== "jpeg") return fail("unsupported_type");
  const mime = MEDIA_MIME[type];
  if (options.declaredMime !== undefined && normalizeMime(options.declaredMime) !== mime) fail("mime_mismatch");
  const { width, height } = type === "png" ? parsePng(bytes) : parseJpeg(bytes);
  if (!isAllowedSize(width, height, options.allowedSizes)) fail("size_not_allowed");
  return { mime, width, height, byteSize: bytes.byteLength, sha256: sha256(bytes) };
}

export type ValidatedVideo = {
  mime: typeof MEDIA_MIME.mp4;
  width: number;
  height: number;
  durationMs: number;
  hasAudio: boolean;
  videoCodec: string;
  byteSize: number;
  sha256: string;
};

/**
 * A generated clip: MP4 by its bytes, well-formed, at most `maxBytes`, its
 * duration within `toleranceMs` of `expectedDurationMs`, an audio track when
 * `requireAudio`, and one of `allowedSizes` — or, without a list, 9:16
 * portrait within 1 % (the provider's exact output sizes aren't documented).
 */
export function validateVideo(
  bytes: Uint8Array,
  options: {
    maxBytes: number;
    expectedDurationMs: number;
    toleranceMs: number;
    requireAudio: boolean;
    allowedSizes?: readonly PixelSize[];
    declaredMime?: string;
  },
): ValidatedVideo {
  if (!(options.expectedDurationMs > 0) || !(options.toleranceMs >= 0)) throw new RangeError("validateVideo: invalid duration options");
  checkByteSize(bytes, options.maxBytes);
  if (sniff(bytes) !== "mp4") fail("unsupported_type");
  if (options.declaredMime !== undefined && normalizeMime(options.declaredMime) !== MEDIA_MIME.mp4) fail("mime_mismatch");
  const parsed = parseMp4(bytes);
  const { width, height } = parsed;
  const sizeOk = options.allowedSizes
    ? isAllowedSize(width, height, options.allowedSizes)
    : Math.abs(width / height - ASPECT_9X16) <= ASPECT_9X16 * ASPECT_TOLERANCE;
  if (!sizeOk) fail("size_not_allowed");
  if (options.requireAudio && !parsed.hasAudio) fail("missing_audio");
  if (Math.abs(parsed.durationMs - options.expectedDurationMs) > options.toleranceMs) fail("duration");
  return { mime: MEDIA_MIME.mp4, ...parsed, byteSize: bytes.byteLength, sha256: sha256(bytes) };
}
