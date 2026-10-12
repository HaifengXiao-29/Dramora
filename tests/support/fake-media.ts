/**
 * Fake media providers, storage and clock for tests (no network, no keys, no
 * cost). Script what each call should do; every request is recorded, so
 * tests can assert "exactly one provider task per job" and "never fetched
 * an off-list host". Also: builders of tiny, structurally valid PNG / JPEG /
 * MP4 files (no binary fixtures) with knobs to break them.
 *
 * Fakes live only here (decision D-1): the app has no way to select them.
 */
import { createHmac, randomBytes } from "node:crypto";
import { crc32 } from "node:zlib";

import { MEDIA_LIMITS, MEDIA_MIME, VIDEO_DURATIONS } from "@/lib/config/media";
import {
  MediaProviderError,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProvider,
  type ImageSize,
  type MediaProviderErrorCode,
  type MediaProviders,
  type MediaUsage,
  type VideoAudio,
  type VideoProvider,
  type VideoSubmitRequest,
  type VideoTaskStatus,
} from "@/lib/media/providers/types";
import { MediaStorageError, type MediaStorage } from "@/lib/media/storage";

type Bytes = Uint8Array<ArrayBuffer>;

// ================================================================== clock

/** A controllable clock: `now()` only moves when the test says so. */
export class FakeClock {
  private ms: number;

  constructor(start: string | number | Date = "2026-10-10T12:00:00.000Z") {
    this.ms = new Date(start).getTime();
  }

  now = (): Date => new Date(this.ms);

  get nowMs(): number {
    return this.ms;
  }

  advance(ms: number): this {
    this.ms += ms;
    return this;
  }

  set(at: string | number | Date): this {
    this.ms = new Date(at).getTime();
    return this;
  }
}

// ================================================================== byte helpers

export function concatBytes(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function asciiBytes(text: string): Bytes {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

export function utf8Bytes(text: string): Bytes {
  return Uint8Array.from(Buffer.from(text, "utf8"));
}

function u16(value: number): Bytes {
  return Uint8Array.of((value >>> 8) & 0xff, value & 0xff);
}

function u32(value: number): Bytes {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function u64(value: number): Bytes {
  return concatBytes(u32(Math.floor(value / 0x1_0000_0000)), u32(value >>> 0));
}

function filler(length: number, seed = 7): Bytes {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed) & 0x7f; // never 0xFF: no accidental JPEG markers
  return out;
}

// ================================================================== PNG

/** One PNG chunk: length, type, data, CRC (over type + data). */
export function pngChunk(type: string, data: Uint8Array = new Uint8Array(0)): Bytes {
  const typeBytes = asciiBytes(type);
  return concatBytes(u32(data.byteLength), typeBytes, data, u32(crc32(concatBytes(typeBytes, data)) >>> 0));
}

export const PNG_SIGNATURE_BYTES = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

export type PngOptions = {
  width?: number;
  height?: number;
  bitDepth?: number;
  colorType?: number;
  /** Bytes of (fake, never decoded) image data in one IDAT chunk. */
  idatBytes?: number;
  /** Chunks inserted after IHDR (before IDAT), e.g. pngChunk("tEXt", …), pngChunk("acTL", …). */
  extraChunks?: Uint8Array[];
  /** Chunks inserted between IDAT and IEND. */
  afterData?: Uint8Array[];
  omitIend?: boolean;
  /** Appended after IEND (a polyglot's payload). */
  trailing?: Uint8Array;
};

/** A structurally valid PNG (768×1376 RGBA by default) with knobs to break it. */
export function pngBytes(options: PngOptions = {}): Bytes {
  const ihdr = concatBytes(
    u32(options.width ?? 768),
    u32(options.height ?? 1376),
    Uint8Array.of(options.bitDepth ?? 8, options.colorType ?? 6, 0, 0, 0),
  );
  const palette = (options.colorType ?? 6) === 3 ? [pngChunk("PLTE", Uint8Array.of(0, 0, 0, 255, 255, 255))] : [];
  return concatBytes(
    PNG_SIGNATURE_BYTES,
    pngChunk("IHDR", ihdr),
    ...palette,
    ...(options.extraChunks ?? []),
    pngChunk("IDAT", filler(options.idatBytes ?? 32)),
    ...(options.afterData ?? []),
    ...(options.omitIend ? [] : [pngChunk("IEND")]),
    options.trailing ?? new Uint8Array(0),
  );
}

// ================================================================== JPEG

function jpegSegment(marker: number, data: Uint8Array): Bytes {
  return concatBytes(Uint8Array.of(0xff, marker), u16(data.byteLength + 2), data);
}

export type JpegOptions = {
  width?: number;
  height?: number;
  /** The frame marker: 0xC0 baseline (default), 0xC1, 0xC2 progressive, or e.g. 0xC3 lossless (refused). */
  sof?: number;
  components?: number;
  precision?: number;
  /** Two scans (as a progressive file has). */
  twoScans?: boolean;
  omitSof?: boolean;
  omitScan?: boolean;
  omitEoi?: boolean;
  /** Segments inserted after APP0 (e.g. a second SOF). */
  extraSegments?: Uint8Array[];
  trailing?: Uint8Array;
};

/** One JPEG segment (marker, length, data), for building broken files. */
export { jpegSegment };

/** A structurally valid JPEG (768×1376, 3 components, baseline by default) with knobs to break it. */
export function jpegBytes(options: JpegOptions = {}): Bytes {
  const components = options.components ?? 3;
  const sof = jpegSegment(
    options.sof ?? 0xc0,
    concatBytes(
      Uint8Array.of(options.precision ?? 8),
      u16(options.height ?? 1376),
      u16(options.width ?? 768),
      Uint8Array.of(components),
      ...Array.from({ length: components }, (_, i) => Uint8Array.of(i + 1, 0x11, 0)),
    ),
  );
  const scan = () =>
    concatBytes(
      jpegSegment(0xda, concatBytes(Uint8Array.of(components), ...Array.from({ length: components }, (_, i) => Uint8Array.of(i + 1, 0)), Uint8Array.of(0, 63, 0))),
      // Entropy-coded data with a stuffed 0xFF and a restart marker in it.
      filler(24, 3),
      Uint8Array.of(0xff, 0x00),
      filler(8, 5),
      Uint8Array.of(0xff, 0xd0),
      filler(8, 9),
    );
  return concatBytes(
    Uint8Array.of(0xff, 0xd8),
    jpegSegment(0xe0, concatBytes(asciiBytes("JFIF\0"), Uint8Array.of(1, 1, 0, 0, 1, 0, 1, 0, 0))),
    ...(options.extraSegments ?? []),
    jpegSegment(0xdb, concatBytes(Uint8Array.of(0), filler(64, 1))),
    ...(options.omitSof ? [] : [sof]),
    jpegSegment(0xc4, concatBytes(Uint8Array.of(0), filler(16, 2), Uint8Array.of(1))),
    ...(options.omitScan ? [] : [scan()]),
    ...(options.twoScans && !options.omitScan ? [jpegSegment(0xc4, concatBytes(Uint8Array.of(0x10), filler(16, 4), Uint8Array.of(1))), scan()] : []),
    ...(options.omitEoi ? [] : [Uint8Array.of(0xff, 0xd9)]),
    options.trailing ?? new Uint8Array(0),
  );
}

// ================================================================== MP4

/** An ISO-BMFF box (32-bit size; `large` writes size 1 + a 64-bit largesize). */
export function mp4Box(type: string, payload: Uint8Array = new Uint8Array(0), large = false): Bytes {
  return large
    ? concatBytes(u32(1), asciiBytes(type), u64(16 + payload.byteLength), payload)
    : concatBytes(u32(8 + payload.byteLength), asciiBytes(type), payload);
}

function fullBox(type: string, version: number, flags: number, payload: Uint8Array): Bytes {
  return mp4Box(type, concatBytes(Uint8Array.of(version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff), payload));
}

const IDENTITY_MATRIX = concatBytes(u32(0x0001_0000), u32(0), u32(0), u32(0), u32(0x0001_0000), u32(0), u32(0), u32(0), u32(0x4000_0000));

export type Mp4Options = {
  width?: number;
  height?: number;
  durationMs?: number;
  timescale?: number;
  /** Raw mvhd duration (overrides durationMs), e.g. 0xFFFFFFFF = unknown. */
  rawDuration?: number;
  mvhdVersion?: 0 | 1;
  tkhdVersion?: 0 | 1;
  audio?: boolean;
  videoCodec?: string;
  audioCodec?: string;
  videoEnabled?: boolean;
  audioEnabled?: boolean;
  /** A second enabled video track. */
  secondVideo?: boolean;
  majorBrand?: string;
  compatibleBrands?: string[];
  /** Write mdat with a 64-bit size. */
  largeMdat?: boolean;
  /** Write moov with a 64-bit size. */
  largeMoov?: boolean;
  mdatBytes?: number;
  /** moov after mdat (not "fast start"). */
  moovLast?: boolean;
  /** Add an mvex box (fragmented MP4). */
  mvex?: boolean;
  /** Extra top-level boxes appended at the end (e.g. mp4Box("moof")). */
  extraTopLevel?: Uint8Array[];
  omitMoov?: boolean;
  omitMdat?: boolean;
};

function visualSampleEntry(codec: string, width: number, height: number): Bytes {
  return mp4Box(
    codec,
    concatBytes(
      new Uint8Array(6),
      u16(1), // data_reference_index
      new Uint8Array(16),
      u16(width),
      u16(height),
      u32(0x0048_0000),
      u32(0x0048_0000),
      u32(0),
      u16(1),
      new Uint8Array(32),
      u16(0x0018),
      u16(0xffff),
    ),
  );
}

function audioSampleEntry(codec: string): Bytes {
  return mp4Box(codec, concatBytes(new Uint8Array(6), u16(1), new Uint8Array(8), u16(2), u16(16), u16(0), u16(0), u32(48_000 * 0x1_0000)));
}

function track(options: {
  id: number;
  handler: "vide" | "soun";
  enabled: boolean;
  width: number;
  height: number;
  duration: number;
  timescale: number;
  tkhdVersion: 0 | 1;
  entry: Uint8Array;
}): Bytes {
  const { tkhdVersion } = options;
  const times = tkhdVersion === 0 ? concatBytes(u32(0), u32(0)) : concatBytes(u64(0), u64(0));
  const tkhd = fullBox(
    "tkhd",
    tkhdVersion,
    options.enabled ? 0x000003 : 0x000002,
    concatBytes(
      times,
      u32(options.id),
      u32(0),
      tkhdVersion === 0 ? u32(options.duration) : u64(options.duration),
      new Uint8Array(8),
      u16(0),
      u16(0),
      u16(options.handler === "soun" ? 0x0100 : 0),
      u16(0),
      IDENTITY_MATRIX,
      u32(options.width * 0x1_0000),
      u32(options.height * 0x1_0000),
    ),
  );
  const mdhd = fullBox("mdhd", 0, 0, concatBytes(u32(0), u32(0), u32(options.timescale), u32(options.duration), u16(0x55c4), u16(0)));
  const hdlr = fullBox("hdlr", 0, 0, concatBytes(u32(0), asciiBytes(options.handler), new Uint8Array(12), asciiBytes("Handler\0")));
  const stbl = mp4Box(
    "stbl",
    concatBytes(
      fullBox("stsd", 0, 0, concatBytes(u32(1), options.entry)),
      fullBox("stts", 0, 0, u32(0)),
      fullBox("stsc", 0, 0, u32(0)),
      fullBox("stsz", 0, 0, concatBytes(u32(0), u32(0))),
      fullBox("stco", 0, 0, u32(0)),
    ),
  );
  const mediaHeader = options.handler === "vide" ? fullBox("vmhd", 0, 1, new Uint8Array(8)) : fullBox("smhd", 0, 0, new Uint8Array(4));
  const minf = mp4Box("minf", concatBytes(mediaHeader, mp4Box("dinf", fullBox("dref", 0, 0, u32(0))), stbl));
  return mp4Box("trak", concatBytes(tkhd, mp4Box("mdia", concatBytes(mdhd, hdlr, minf))));
}

/** A structurally valid MP4 (720×1280, 5 s, H.264 + AAC by default) with knobs to break it. */
export function mp4Bytes(options: Mp4Options = {}): Bytes {
  const width = options.width ?? 720;
  const height = options.height ?? 1280;
  const timescale = options.timescale ?? 1000;
  const duration = options.rawDuration ?? Math.round(((options.durationMs ?? 5_000) * timescale) / 1000);
  const mvhdVersion = options.mvhdVersion ?? 0;
  const tkhdVersion = options.tkhdVersion ?? 0;
  const brands = [options.majorBrand ?? "isom", ...(options.compatibleBrands ?? ["isom", "iso2", "avc1", "mp41"])];

  const ftyp = mp4Box("ftyp", concatBytes(asciiBytes(brands[0]), u32(0x200), ...brands.slice(1).map(asciiBytes)));
  const times = mvhdVersion === 0 ? concatBytes(u32(0), u32(0)) : concatBytes(u64(0), u64(0));
  const mvhd = fullBox(
    "mvhd",
    mvhdVersion,
    0,
    concatBytes(
      times,
      u32(timescale),
      mvhdVersion === 0 ? u32(duration) : u64(duration),
      u32(0x0001_0000),
      u16(0x0100),
      new Uint8Array(10),
      IDENTITY_MATRIX,
      new Uint8Array(24),
      u32(3),
    ),
  );
  const tracks = [
    track({
      id: 1,
      handler: "vide",
      enabled: options.videoEnabled ?? true,
      width,
      height,
      duration,
      timescale,
      tkhdVersion,
      entry: visualSampleEntry(options.videoCodec ?? "avc1", width, height),
    }),
  ];
  if (options.secondVideo) {
    tracks.push(
      track({ id: 3, handler: "vide", enabled: true, width, height, duration, timescale, tkhdVersion, entry: visualSampleEntry("avc1", width, height) }),
    );
  }
  if (options.audio ?? true) {
    tracks.push(
      track({
        id: 2,
        handler: "soun",
        enabled: options.audioEnabled ?? true,
        width: 0,
        height: 0,
        duration,
        timescale,
        tkhdVersion,
        entry: audioSampleEntry(options.audioCodec ?? "mp4a"),
      }),
    );
  }
  const moov = mp4Box(
    "moov",
    concatBytes(mvhd, ...tracks, ...(options.mvex ? [mp4Box("mvex", fullBox("trex", 0, 0, new Uint8Array(20)))] : [])),
    options.largeMoov,
  );
  const mdat = mp4Box("mdat", filler(options.mdatBytes ?? 64, 11), options.largeMdat);
  const body = options.moovLast ? [mdat, moov] : [moov, mdat];
  return concatBytes(
    ftyp,
    ...body.filter((box) => !(box === moov && options.omitMoov) && !(box === mdat && options.omitMdat)),
    ...(options.extraTopLevel ?? []),
  );
}

/** Bytes that are not media at all, sometimes dressed up as it. */
export const NOT_MEDIA = {
  html: utf8Bytes("<!doctype html><html><body><script>alert(document.cookie)</script></body></html>"),
  svg: utf8Bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="9" height="16"/></svg>'),
  gif: concatBytes(asciiBytes("GIF89a"), filler(32)),
  webp: concatBytes(asciiBytes("RIFF"), u32(32), asciiBytes("WEBPVP8 "), filler(24)),
  quicktime: concatBytes(mp4Box("ftyp", concatBytes(asciiBytes("qt  "), u32(0), asciiBytes("qt  "))), mp4Box("mdat", filler(16))),
  text: utf8Bytes("just some text"),
} as const;

// ================================================================== providers

export const FAKE_IMAGE_PROVIDER = "fake-image";
export const FAKE_VIDEO_PROVIDER = "fake-video";
/** The only host the fake video provider serves results from. */
export const FAKE_RESULT_HOST = "results.fake-video.test";

/** The fake image price table: Gemini's documented 1K / 2K prices, in micro-dollars. */
export const FAKE_IMAGE_PRICES: Record<ImageSize, number> = { "1K": 33_600, "2K": 50_400 };
/** The fake video price table per second (0.8 / 0.6 units of $0.14), in micro-dollars. */
export const FAKE_VIDEO_PRICES_PER_SECOND: Record<VideoAudio, number> = { native: 112_000, off: 84_000 };

const SIZE_PIXELS: Record<ImageSize, readonly [number, number]> = { "1K": [768, 1376], "2K": [1536, 2752] };

/** Waits `ms`, or rejects as soon as `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return signal.aborted ? Promise.reject(new MediaProviderError("TIMEOUT")) : Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new MediaProviderError("TIMEOUT"));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Never settles until `signal` aborts (then rejects with `onAbort()`). */
function hangUntilAborted(signal: AbortSignal, onAbort: () => Error): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(onAbort());
    else signal.addEventListener("abort", () => reject(onAbort()), { once: true });
  });
}

// ------------------------------------------------------------------ image

export type ImageStep =
  /** A valid image of the requested size (or the given one), PNG or JPEG. */
  | { kind: "image"; format?: "png" | "jpeg"; width?: number; height?: number; declaredMime?: string; usage?: MediaUsage }
  /** Exactly these bytes, declared as `mime`. */
  | { kind: "bytes"; bytes: Uint8Array; mime: string; usage?: MediaUsage }
  | { kind: "error"; code: MediaProviderErrorCode; retryable?: boolean; providerRequestId?: string }
  /** Never answers; rejects with TIMEOUT when the caller aborts. */
  | { kind: "hang" }
  | { kind: "crash"; error: Error };

/** Scriptable image provider: queue what each `generate` call does (default: a valid PNG of the requested size). */
export class FakeImageProvider implements ImageProvider {
  readonly name: string;
  readonly model = "fake-image-1";
  readonly priceVersion = "fake-image-2026-10";
  /** Every request, in order. */
  readonly requests: ImageGenerationRequest[] = [];
  /** Delay (ms) before answering, to let concurrent calls overlap (abortable). */
  latencyMs = 0;
  private steps: ImageStep[] = [];

  constructor(name = FAKE_IMAGE_PROVIDER) {
    this.name = name;
  }

  get calls(): number {
    return this.requests.length;
  }

  estimateUsdMicros(request: { size: ImageSize; referenceImageCount: number }): number {
    return FAKE_IMAGE_PRICES[request.size];
  }

  /** What the next generate() call does (queued in order). */
  queue(step: ImageStep): this {
    this.steps.push(step);
    return this;
  }

  respondWithImage(options: Omit<Extract<ImageStep, { kind: "image" }>, "kind"> = {}): this {
    return this.queue({ kind: "image", ...options });
  }

  respondWithBytes(bytes: Uint8Array, mime: string): this {
    return this.queue({ kind: "bytes", bytes, mime });
  }

  failWith(code: MediaProviderErrorCode, options: { retryable?: boolean; providerRequestId?: string } = {}): this {
    return this.queue({ kind: "error", code, ...options });
  }

  /** The provider refuses the content (prompt or reference). */
  rejectContent(): this {
    return this.failWith("CONTENT_REJECTED");
  }

  /** A transient outage (HTTP 5xx). */
  failTransiently(times = 1): this {
    for (let i = 0; i < times; i++) this.failWith("UNAVAILABLE");
    return this;
  }

  hang(): this {
    return this.queue({ kind: "hang" });
  }

  crashWith(error: Error): this {
    return this.queue({ kind: "crash", error });
  }

  /** Invalid outputs, each refused by validateImage. */
  respondOversize(): this {
    return this.respondWithBytes(pngBytes({ idatBytes: MEDIA_LIMITS.maxImageBytes }), MEDIA_MIME.png);
  }

  respondWrongSize(): this {
    return this.respondWithImage({ width: 1024, height: 1024 });
  }

  respondHtml(): this {
    return this.respondWithBytes(NOT_MEDIA.html, MEDIA_MIME.png);
  }

  respondSvg(): this {
    return this.respondWithBytes(NOT_MEDIA.svg, MEDIA_MIME.png);
  }

  /** PNG bytes declared as JPEG. */
  respondWrongSignature(): this {
    return this.respondWithBytes(pngBytes(), MEDIA_MIME.jpeg);
  }

  respondTruncated(): this {
    const bytes = pngBytes();
    return this.respondWithBytes(bytes.subarray(0, bytes.length - 6), MEDIA_MIME.png);
  }

  async generate(request: ImageGenerationRequest, signal: AbortSignal): Promise<ImageGenerationResult> {
    this.requests.push({ ...request, referenceImages: [...request.referenceImages] });
    const step = this.steps.shift() ?? { kind: "image" };
    if (step.kind === "hang") return hangUntilAborted(signal, () => new MediaProviderError("TIMEOUT"));
    await wait(this.latencyMs, signal);
    const usage = (extra?: MediaUsage): MediaUsage => extra ?? { units: 1, costUsdMicros: FAKE_IMAGE_PRICES[request.size] };
    switch (step.kind) {
      case "error":
        throw new MediaProviderError(step.code, { retryable: step.retryable, providerRequestId: step.providerRequestId });
      case "crash":
        throw step.error;
      case "bytes":
        return { bytes: step.bytes, mime: step.mime, usage: usage(step.usage) };
      case "image": {
        const [defaultWidth, defaultHeight] = SIZE_PIXELS[request.size];
        const size = { width: step.width ?? defaultWidth, height: step.height ?? defaultHeight };
        const format = step.format ?? "png";
        const bytes = format === "png" ? pngBytes(size) : jpegBytes(size);
        return { bytes, mime: step.declaredMime ?? MEDIA_MIME[format], usage: usage(step.usage) };
      }
    }
  }
}

// ------------------------------------------------------------------ video

/** What a finished task's result URL serves. */
export type VideoOutput =
  /** A valid MP4 of the requested duration (and audio), unless overridden. */
  | { kind: "valid"; durationMs?: number; audio?: boolean; width?: number; height?: number }
  | { kind: "bytes"; bytes: Uint8Array; contentType?: string }
  /** Larger than MEDIA_LIMITS.maxClipBytes. */
  | { kind: "oversize" }
  /** Two seconds longer than requested. */
  | { kind: "wrong_duration" }
  /** No audio track (for a clip that asked for native audio). */
  | { kind: "missing_audio" }
  /** PNG bytes served as video/mp4. */
  | { kind: "wrong_signature" }
  /** A redirect (e.g. to a host off the allow-list). */
  | { kind: "redirect"; location: string }
  /** The result is gone (404). */
  | { kind: "gone" };

export type TaskOutcome =
  | { kind: "completed"; output?: VideoOutput; usage?: MediaUsage }
  | { kind: "failed"; contentRejected: boolean; code?: MediaProviderErrorCode; usage?: MediaUsage }
  /** Stays "processing" forever (until setOutcome). */
  | { kind: "never" };

export type TaskScript = {
  /** States reported by the first status() calls before the outcome (default: queued, processing). */
  states?: Array<"queued" | "processing">;
  outcome?: TaskOutcome;
  /** Lookups by job id that don't see the task yet (eventual consistency). */
  hiddenFromLookups?: number;
};

export type SubmitStep =
  /** The task is created and its id returned. */
  | { kind: "accept"; task?: TaskScript }
  /** Refused before any task exists (content, request, rate/concurrency limits, outage). */
  | { kind: "error"; code: "CONTENT_REJECTED" | "INVALID_REQUEST" | "RATE_LIMITED" | "CONCURRENCY_LIMITED" | "UNAVAILABLE" }
  /** The answer is lost (AMBIGUOUS or TIMEOUT thrown); `created` = the provider DID create the task. */
  | { kind: "ambiguous"; created: boolean; code?: "AMBIGUOUS" | "TIMEOUT"; task?: TaskScript }
  /** Never answers until the caller aborts (then TIMEOUT); `created` = the task exists anyway. */
  | { kind: "hang"; created: boolean; task?: TaskScript };

export type SubmitRecord = VideoSubmitRequest & {
  outcome: "accepted" | "refused" | "ambiguous_created" | "ambiguous_not_created" | "hang_created" | "hang_not_created" | "duplicate";
  taskId?: string;
};

export type FakeTask = {
  taskId: string;
  jobId: string;
  request: VideoSubmitRequest;
  states: Array<"queued" | "processing">;
  outcome: TaskOutcome;
  /** status() calls so far. */
  polls: number;
  hiddenFromLookups: number;
  resultToken: string;
};

/**
 * Scriptable image-to-video provider with a task state machine: queue what
 * each `submit` does and how each task progresses (per status() call).
 * Records every submit, task, lookup and result fetch.
 */
export class FakeVideoProvider implements VideoProvider {
  readonly name: string;
  readonly model = "fake-video-1";
  readonly durations: readonly number[] = VIDEO_DURATIONS;
  readonly priceVersion = "fake-video-2026-10";
  readonly submits: SubmitRecord[] = [];
  readonly tasks = new Map<string, FakeTask>();
  /** Every findByJobId call (job ids), and every URL `fetch` was asked for. */
  readonly lookups: string[] = [];
  readonly fetches: string[] = [];
  readonly statusCalls: string[] = [];
  /** What a submit with a job id that already has a task does (external task ids are unique per account). */
  duplicateJobId: "reject" | "create" = "reject";
  /**
   * VideoProvider.supportsSameIdResubmit: true (the default, like P1.1's
   * engine assumed) lets the worker resubmit with the same job id after two
   * lookup misses; false behaves like Kling (never resubmitted: EXPIRED +
   * refund after the misses).
   */
  supportsSameIdResubmit: boolean;
  /**
   * VideoProvider.downloadResult (the local simulator's hook): unset by
   * default, like every real provider. Assign one to serve "simulated:"
   * result URLs.
   */
  downloadResult?: (resultUrl: string, signal: AbortSignal) => Promise<Uint8Array>;
  latencyMs = 0;
  private submitSteps: SubmitStep[] = [];
  private taskScripts: TaskScript[] = [];
  private statusFailures = 0;
  private lookupFailures = 0;
  private sequence = 0;

  constructor(name = FAKE_VIDEO_PROVIDER, options: { supportsSameIdResubmit?: boolean } = {}) {
    this.name = name;
    this.supportsSameIdResubmit = options.supportsSameIdResubmit ?? true;
  }

  estimateUsdMicros(request: { durationSeconds: number; audio: VideoAudio }): number {
    return FAKE_VIDEO_PRICES_PER_SECOND[request.audio] * request.durationSeconds;
  }

  // ---------------------------------------------------------------- scripting

  /** What the next submit does (queued in order; default: accept). */
  onSubmit(step: SubmitStep): this {
    this.submitSteps.push(step);
    return this;
  }

  /** How the next accepted task progresses (queued in order; default: queued → processing → valid result). */
  nextTask(script: TaskScript): this {
    this.taskScripts.push(script);
    return this;
  }

  rejectContentAtSubmit(): this {
    return this.onSubmit({ kind: "error", code: "CONTENT_REJECTED" });
  }

  /** Transient errors before a task exists (HTTP 5xx by default). */
  failSubmitTransiently(times = 1, code: "UNAVAILABLE" | "RATE_LIMITED" | "CONCURRENCY_LIMITED" = "UNAVAILABLE"): this {
    for (let i = 0; i < times; i++) this.onSubmit({ kind: "error", code });
    return this;
  }

  /** The submit's answer is lost after the provider created the task. */
  ambiguousSubmitCreated(task?: TaskScript): this {
    return this.onSubmit({ kind: "ambiguous", created: true, task });
  }

  /** The submit's answer is lost and the provider never created a task. */
  ambiguousSubmitNotCreated(): this {
    return this.onSubmit({ kind: "ambiguous", created: false });
  }

  /** The next status() calls fail transiently. */
  failStatus(times = 1): this {
    this.statusFailures += times;
    return this;
  }

  /** The next findByJobId() calls fail transiently. */
  failLookups(times = 1): this {
    this.lookupFailures += times;
    return this;
  }

  /** Changes a task's outcome (e.g. a late success after the job expired). */
  setOutcome(taskId: string, outcome: TaskOutcome): this {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`fake video: no task ${taskId}`);
    task.outcome = outcome;
    task.states = [];
    return this;
  }

  // ---------------------------------------------------------------- assertions

  submitsFor(jobId: string): SubmitRecord[] {
    return this.submits.filter((submit) => submit.jobId === jobId);
  }

  tasksFor(jobId: string): FakeTask[] {
    return [...this.tasks.values()].filter((task) => task.jobId === jobId);
  }

  resultUrl(taskId: string): string {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`fake video: no task ${taskId}`);
    return `https://${FAKE_RESULT_HOST}/results/${task.taskId}.mp4?token=${task.resultToken}`;
  }

  // ---------------------------------------------------------------- provider API

  private createTask(request: VideoSubmitRequest, script: TaskScript | undefined): FakeTask {
    const plan = script ?? this.taskScripts.shift() ?? {};
    const task: FakeTask = {
      taskId: `fake-task-${++this.sequence}`,
      jobId: request.jobId,
      request: { ...request },
      states: [...(plan.states ?? ["queued", "processing"])],
      outcome: plan.outcome ?? { kind: "completed" },
      polls: 0,
      hiddenFromLookups: plan.hiddenFromLookups ?? 0,
      resultToken: randomBytes(12).toString("hex"),
    };
    this.tasks.set(task.taskId, task);
    return task;
  }

  /** Whether the provider would create a task for this job id now (external task ids are unique per account). */
  private accepts(jobId: string): boolean {
    return this.duplicateJobId === "create" || this.tasksFor(jobId).length === 0;
  }

  async submit(request: VideoSubmitRequest, signal: AbortSignal): Promise<{ taskId: string }> {
    const record: SubmitRecord = { ...request, outcome: "refused" };
    this.submits.push(record);
    const step = this.submitSteps.shift() ?? { kind: "accept" };

    if (step.kind === "hang") {
      const created = step.created && this.accepts(request.jobId);
      if (created) record.taskId = this.createTask(request, step.task).taskId;
      record.outcome = created ? "hang_created" : "hang_not_created";
      return hangUntilAborted(signal, () => new MediaProviderError("TIMEOUT"));
    }
    await wait(this.latencyMs, signal);

    switch (step.kind) {
      case "error":
        throw new MediaProviderError(step.code);
      case "ambiguous": {
        // The answer is lost either way; a duplicate job id was refused (no second task).
        const created = step.created && this.accepts(request.jobId);
        if (created) record.taskId = this.createTask(request, step.task).taskId;
        record.outcome = created ? "ambiguous_created" : "ambiguous_not_created";
        throw new MediaProviderError(step.code ?? "AMBIGUOUS");
      }
      case "accept": {
        if (!this.accepts(request.jobId)) {
          record.outcome = "duplicate";
          throw new MediaProviderError("INVALID_REQUEST");
        }
        const task = this.createTask(request, step.task);
        record.outcome = "accepted";
        record.taskId = task.taskId;
        return { taskId: task.taskId };
      }
    }
  }

  /** What the next status() call will report, without counting a poll (lookups report this too). */
  peek(task: FakeTask): VideoTaskStatus {
    if (task.polls < task.states.length) return { state: task.states[task.polls] };
    switch (task.outcome.kind) {
      case "never":
        return { state: "processing" };
      case "failed":
        return {
          state: "failed",
          code: task.outcome.code ?? (task.outcome.contentRejected ? "CONTENT_REJECTED" : "UNAVAILABLE"),
          contentRejected: task.outcome.contentRejected,
          ...(task.outcome.usage ? { usage: task.outcome.usage } : {}),
        };
      case "completed":
        return {
          state: "completed",
          resultUrl: this.resultUrl(task.taskId),
          usage: task.outcome.usage ?? {
            units: task.request.durationSeconds,
            costUsdMicros: this.estimateUsdMicros({ durationSeconds: task.request.durationSeconds, audio: task.request.audio }),
          },
        };
    }
  }

  async status(taskId: string, signal: AbortSignal): Promise<VideoTaskStatus> {
    this.statusCalls.push(taskId);
    await wait(this.latencyMs, signal);
    if (this.statusFailures > 0) {
      this.statusFailures--;
      throw new MediaProviderError("UNAVAILABLE");
    }
    const task = this.tasks.get(taskId);
    if (!task) throw new MediaProviderError("NOT_FOUND");
    // The first polls walk through the scripted states, then the outcome.
    const status = this.peek(task);
    task.polls++;
    return status;
  }

  async findByJobId(jobId: string, signal: AbortSignal): Promise<{ taskId: string; status: VideoTaskStatus } | null> {
    this.lookups.push(jobId);
    await wait(this.latencyMs, signal);
    if (this.lookupFailures > 0) {
      this.lookupFailures--;
      throw new MediaProviderError("UNAVAILABLE");
    }
    const task = this.tasksFor(jobId)[0];
    if (!task) return null;
    if (task.hiddenFromLookups > 0) {
      task.hiddenFromLookups--;
      return null;
    }
    return { taskId: task.taskId, status: this.peek(task) };
  }

  // ---------------------------------------------------------------- result delivery

  private outputBytes(task: FakeTask, output: VideoOutput): { bytes: Uint8Array; contentType: string } {
    const durationMs = task.request.durationSeconds * 1000;
    const audio = task.request.audio === "native";
    switch (output.kind) {
      case "valid":
        return {
          bytes: mp4Bytes({
            durationMs: output.durationMs ?? durationMs,
            audio: output.audio ?? audio,
            width: output.width,
            height: output.height,
          }),
          contentType: MEDIA_MIME.mp4,
        };
      case "bytes":
        return { bytes: output.bytes, contentType: output.contentType ?? MEDIA_MIME.mp4 };
      case "oversize":
        return { bytes: mp4Bytes({ durationMs, audio, mdatBytes: MEDIA_LIMITS.maxClipBytes }), contentType: MEDIA_MIME.mp4 };
      case "wrong_duration":
        return { bytes: mp4Bytes({ durationMs: durationMs + 2_000, audio }), contentType: MEDIA_MIME.mp4 };
      case "missing_audio":
        return { bytes: mp4Bytes({ durationMs, audio: false }), contentType: MEDIA_MIME.mp4 };
      case "wrong_signature":
        return { bytes: pngBytes(), contentType: MEDIA_MIME.mp4 };
      case "redirect":
      case "gone":
        throw new Error("fake video: no bytes for a redirect or a gone result");
    }
  }

  /**
   * A `fetch` for result URLs (inject it into the worker): serves each
   * completed task's output from FAKE_RESULT_HOST, 404 for anything unknown,
   * and fails like a network error for any other host. Redirects follow
   * `init.redirect` ("manual" → the 3xx response, "error" → TypeError,
   * otherwise followed). Every requested URL is recorded in `fetches`.
   */
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    this.fetches.push(href);
    const url = new URL(href);
    if (url.hostname !== FAKE_RESULT_HOST) throw new TypeError("fetch failed (fake: unknown host)");
    const match = /^\/results\/([^/]+)\.mp4$/.exec(url.pathname);
    const task = match ? this.tasks.get(match[1]) : undefined;
    if (!task || url.searchParams.get("token") !== task.resultToken || task.outcome.kind !== "completed") {
      return new Response("not found", { status: 404 });
    }
    const output = task.outcome.output ?? { kind: "valid" };
    if (output.kind === "gone") return new Response("gone", { status: 404 });
    if (output.kind === "redirect") {
      if (init?.redirect === "error") throw new TypeError("fetch failed (fake: redirect)");
      if (init?.redirect === "manual") return new Response(null, { status: 302, headers: { location: output.location } });
      return this.fetch(output.location, init);
    }
    const { bytes, contentType } = this.outputBytes(task, output);
    return new Response(Uint8Array.from(bytes), {
      status: 200,
      headers: { "content-type": contentType, "content-length": String(bytes.byteLength) },
    });
  };

  /**
   * A signed callback for a task (Standard Webhooks), as the provider would
   * send it: the current shape by default, `legacy` for the old one. Send it
   * twice to test duplicate callbacks.
   */
  callbackFor(taskId: string, options: { secret: string; now: Date; legacy?: boolean; id?: string }): SignedCallback {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`fake video: no task ${taskId}`);
    const status = this.peek(task);
    // The provider's own spelling on the wire (Kling: submitted / processing / succeeded / failed), not ours.
    const wireStatus = { queued: "submitted", processing: "processing", completed: "succeeded", failed: "failed" }[status.state];
    const fields = {
      task_id: task.taskId,
      task_status: wireStatus,
      task_info: { external_task_id: task.jobId },
      ...(status.state === "completed" ? { task_result: { videos: [{ url: status.resultUrl }] } } : {}),
    };
    const body = JSON.stringify(options.legacy ? fields : { type: "task.updated", data: fields });
    return signCallback({ secret: options.secret, body, now: options.now, id: options.id });
  }
}

// ------------------------------------------------------------------ callbacks

export type SignedCallback = { headers: Headers; body: string };

/** A Standard Webhooks secret for tests: "whsec_" + base64 of 32 bytes. */
export function fakeCallbackSecret(seed = "fake-callback-secret"): string {
  const key = createHmac("sha256", "fake-media").update(seed).digest();
  return `whsec_${key.toString("base64")}`;
}

/** Signs `body` like a Standard Webhooks sender (v1, HMAC-SHA256 over id.timestamp.body). */
export function signCallback(options: { secret: string; body: string; now: Date; id?: string; timestamp?: string }): SignedCallback {
  const id = options.id ?? `msg_${randomBytes(8).toString("hex")}`;
  const timestamp = options.timestamp ?? String(Math.floor(options.now.getTime() / 1000));
  const key = Buffer.from(options.secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${options.body}`).digest("base64");
  return {
    body: options.body,
    headers: new Headers({
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${signature}`,
    }),
  };
}

/** Providers for the media service's deps: the given fakes, their callback secret and result host. */
export function fakeMediaProviders(
  options: { image?: FakeImageProvider | null; video?: FakeVideoProvider | null; callbackSecret?: string } = {},
): MediaProviders {
  const image = options.image === undefined ? new FakeImageProvider() : options.image;
  const video = options.video === undefined ? new FakeVideoProvider() : options.video;
  return {
    image,
    video,
    callbackSecrets: video ? { [video.name]: options.callbackSecret ?? fakeCallbackSecret() } : {},
    resultHosts: video ? { [video.name]: [FAKE_RESULT_HOST] } : {},
  };
}

// ================================================================== storage

type StoredObject = { bytes: Bytes; mime: string };
type StorageOperation = "upload" | "signedUrl" | "stream" | "remove";

export type StreamResult = { status: 200 | 206 | 416; headers: Headers; body: ReadableStream<Uint8Array> | null };

/** The MediaStorage interface (lib/media/storage.ts), kept under its earlier name for the fakes' own tests. */
export type MediaStorageContract = MediaStorage;

/** A storage error with a code: a MediaStorageError, like the real adapter's. */
export class FakeStorageError extends MediaStorageError {
  constructor(code: MediaStorageError["code"]) {
    super(code);
    this.message = `fake storage: ${code}`;
    this.name = "FakeStorageError";
  }
}

/** `bytes=a-b`, `bytes=a-`, `bytes=-n` → the range; null = ignore the header (serve 200); "unsatisfiable" → 416. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  // "a-b" with b < a is syntactically invalid: ignored, like a malformed header.
  if (match[2] !== "" && Number(match[2]) < start) return null;
  if (start >= size) return "unsatisfiable";
  const last = match[2] === "" ? size - 1 : Number(match[2]);
  return { start, end: Math.min(last, size - 1) };
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.from(bytes));
      controller.close();
    },
  });
}

/**
 * In-memory private storage with the MediaStorage shape (lib/media/storage.ts):
 * upload (no overwrite), signed URLs that expire by the given clock
 * (resolveSignedUrl), byte-range streaming (200 / 206 / 416) and removal,
 * with failure injection and a record of every call.
 */
export class FakeMediaStorage implements MediaStorage {
  readonly bucket = "media";
  readonly objects = new Map<string, StoredObject>();
  readonly uploads: { path: string; mime: string; byteSize: number }[] = [];
  readonly removed: string[] = [];
  readonly signed: { path: string; ttlSeconds: number; url: string; expiresAtMs: number }[] = [];
  readonly streams: { path: string; range?: string }[] = [];
  private failures: Record<StorageOperation, number> = { upload: 0, signedUrl: 0, stream: 0, remove: 0 };

  constructor(private readonly clock: { now(): Date } = new FakeClock()) {}

  /** The next `times` calls of `operation` throw (UNAVAILABLE). */
  failNext(operation: StorageOperation, times = 1): this {
    this.failures[operation] += times;
    return this;
  }

  private maybeFail(operation: StorageOperation) {
    if (this.failures[operation] > 0) {
      this.failures[operation]--;
      throw new FakeStorageError("UNAVAILABLE");
    }
  }

  has(path: string): boolean {
    return this.objects.has(path);
  }

  async upload(path: string, bytes: Uint8Array, mime: string): Promise<void> {
    this.maybeFail("upload");
    if (this.objects.has(path)) throw new FakeStorageError("ALREADY_EXISTS");
    this.objects.set(path, { bytes: Uint8Array.from(bytes), mime });
    this.uploads.push({ path, mime, byteSize: bytes.byteLength });
  }

  async signedUrl(path: string, ttlSeconds: number): Promise<string> {
    this.maybeFail("signedUrl");
    if (!this.objects.has(path)) throw new FakeStorageError("NOT_FOUND");
    const token = randomBytes(16).toString("hex");
    const url = `https://storage.fake.test/object/sign/${this.bucket}/${encodeURI(path)}?token=${token}`;
    this.signed.push({ path, ttlSeconds, url, expiresAtMs: this.clock.now().getTime() + ttlSeconds * 1000 });
    return url;
  }

  /** What fetching a signed URL would give now: 200 with the bytes, 400 once expired, 404 if unknown or removed. */
  resolveSignedUrl(url: string): { status: 200; bytes: Uint8Array; mime: string } | { status: 400 | 404 } {
    const grant = this.signed.find((entry) => entry.url === url);
    if (!grant) return { status: 404 };
    if (this.clock.now().getTime() >= grant.expiresAtMs) return { status: 400 };
    const object = this.objects.get(grant.path);
    return object ? { status: 200, bytes: Uint8Array.from(object.bytes), mime: object.mime } : { status: 404 };
  }

  async stream(path: string, options: { range?: string; signal: AbortSignal }): Promise<StreamResult> {
    this.streams.push({ path, range: options.range });
    if (options.signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    this.maybeFail("stream");
    const object = this.objects.get(path);
    if (!object) throw new FakeStorageError("NOT_FOUND");
    const size = object.bytes.byteLength;
    const range = parseRange(options.range, size);
    if (range === "unsatisfiable") {
      return { status: 416, headers: new Headers({ "content-range": `bytes */${size}` }), body: null };
    }
    if (range === null) {
      return {
        status: 200,
        headers: new Headers({ "content-length": String(size), "accept-ranges": "bytes" }),
        body: streamOf(object.bytes),
      };
    }
    const slice = object.bytes.subarray(range.start, range.end + 1);
    return {
      status: 206,
      headers: new Headers({
        "content-length": String(slice.byteLength),
        "content-range": `bytes ${range.start}-${range.end}/${size}`,
        "accept-ranges": "bytes",
      }),
      body: streamOf(slice),
    };
  }

  async remove(paths: string[]): Promise<void> {
    this.maybeFail("remove");
    for (const path of paths) {
      this.objects.delete(path);
      this.removed.push(path);
    }
  }
}
