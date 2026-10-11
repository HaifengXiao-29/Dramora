import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { IMAGE_SIZES_9X16, MEDIA_LIMITS } from "@/lib/config/media";
import {
  MAX_MEDIA_DIMENSION,
  MediaValidationError,
  isMediaValidationError,
  readCapped,
  validateImage,
  validateVideo,
  type MediaValidationReason,
} from "@/lib/media/validate";
import {
  NOT_MEDIA,
  asciiBytes,
  concatBytes,
  jpegBytes,
  jpegSegment,
  mp4Box,
  mp4Bytes,
  pngBytes,
  pngChunk,
  utf8Bytes,
} from "@/tests/support/fake-media";

const IMAGE = { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: IMAGE_SIZES_9X16 };
const VIDEO = { maxBytes: MEDIA_LIMITS.maxClipBytes, expectedDurationMs: 5_000, toleranceMs: MEDIA_LIMITS.durationToleranceMs, requireAudio: true };

function u32(value: number): Uint8Array {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

/** The reason validation threw (fails the test if it didn't throw a MediaValidationError). */
function reasonOf(run: () => unknown): MediaValidationReason {
  try {
    run();
  } catch (error) {
    expect(isMediaValidationError(error), String(error)).toBe(true);
    return (error as MediaValidationError).reason;
  }
  throw new Error("expected validation to fail");
}

async function asyncReasonOf(run: () => Promise<unknown>): Promise<MediaValidationReason> {
  try {
    await run();
  } catch (error) {
    expect(isMediaValidationError(error), String(error)).toBe(true);
    return (error as MediaValidationError).reason;
  }
  throw new Error("expected validation to fail");
}

/** Index of the first occurrence of a 4-character box/chunk type. */
function indexOfType(bytes: Uint8Array, type: string, from = 0): number {
  const needle = asciiBytes(type);
  for (let i = from; i <= bytes.length - 4; i++) {
    if (needle.every((value, k) => bytes[i + k] === value)) return i;
  }
  throw new Error(`type ${type} not found`);
}

function withByte(bytes: Uint8Array, index: number, value: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index] = value;
  return copy;
}

function withU32(bytes: Uint8Array, index: number, value: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy.set(u32(value), index);
  return copy;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A stream of `chunks` chunks of `size` bytes, counting how many were pulled. */
function countingStream(chunks: number, size: number) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks) {
        controller.close();
        return;
      }
      state.pulled++;
      controller.enqueue(new Uint8Array(size).fill(1));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

describe("readCapped", () => {
  it("reads a stream of several chunks into one array", async () => {
    const { stream } = countingStream(4, 1000);
    const bytes = await readCapped(stream, 4000);
    expect(bytes.byteLength).toBe(4000);
    expect(bytes.every((value) => value === 1)).toBe(true);
  });

  it("refuses a declared Content-Length above the cap before reading anything", async () => {
    const { stream, state } = countingStream(1000, 1000);
    const response = new Response(stream, { headers: { "content-length": "1000000" } });
    expect(await asyncReasonOf(() => readCapped(response, 999_999))).toBe("too_large");
    expect(state.pulled).toBeLessThanOrEqual(1); // a stream may prefetch one chunk; nothing is read
    expect(state.cancelled).toBe(true);
  });

  it("stops reading at the first chunk past the cap, whatever the headers say", async () => {
    const { stream, state } = countingStream(1_000_000, 1024);
    expect(await asyncReasonOf(() => readCapped(new Response(stream), 10 * 1024))).toBe("too_large");
    expect(state.pulled).toBeLessThan(15);
    expect(state.cancelled).toBe(true);

    // A lying Content-Length (smaller than the body) doesn't help either.
    const lying = countingStream(100, 1024);
    const response = new Response(lying.stream, { headers: { "content-length": "10" } });
    expect(await asyncReasonOf(() => readCapped(response, 4096))).toBe("too_large");
  });

  it("accepts exactly the cap, and an empty or bodiless response as empty bytes", async () => {
    expect((await readCapped(new Response(new Uint8Array(4096)), 4096)).byteLength).toBe(4096);
    expect((await readCapped(new Response(null), 10)).byteLength).toBe(0);
  });

  it("rejects with the abort reason and never returns a partial file", async () => {
    const controller = new AbortController();
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(streamController) {
        pulls++;
        streamController.enqueue(new Uint8Array(16));
        if (pulls === 2) controller.abort(new Error("deadline"));
      },
    });
    await expect(readCapped(stream, 1_000_000, controller.signal)).rejects.toThrow("deadline");

    const aborted = AbortSignal.abort(new Error("already"));
    await expect(readCapped(new Response("x"), 10, aborted)).rejects.toThrow("already");
  });

  it("rejects a nonsensical cap", async () => {
    await expect(readCapped(new Response("x"), 0)).rejects.toThrow(RangeError);
    await expect(readCapped(new Response("x"), Number.POSITIVE_INFINITY)).rejects.toThrow(RangeError);
  });
});

describe("validateImage: accepted files", () => {
  it.each(IMAGE_SIZES_9X16.map(([width, height]) => [width, height]))("accepts a %d×%d PNG and reports its metadata", (width, height) => {
    const bytes = pngBytes({ width, height });
    expect(validateImage(bytes, IMAGE)).toEqual({ mime: "image/png", width, height, byteSize: bytes.byteLength, sha256: sha256(bytes) });
  });

  it.each([
    ["baseline", { sof: 0xc0 }],
    ["extended sequential", { sof: 0xc1 }],
    ["progressive (two scans)", { sof: 0xc2, twoScans: true }],
    ["greyscale", { components: 1 }],
  ])("accepts a %s JPEG", (_, options) => {
    const bytes = jpegBytes({ width: 1536, height: 2752, ...options });
    expect(validateImage(bytes, IMAGE)).toMatchObject({ mime: "image/jpeg", width: 1536, height: 2752, byteSize: bytes.byteLength });
  });

  it("accepts PNG ancillary chunks, a palette image and 16-bit colour", () => {
    expect(validateImage(pngBytes({ extraChunks: [pngChunk("tEXt", asciiBytes("Software\0fake"))] }), IMAGE).width).toBe(768);
    expect(validateImage(pngBytes({ colorType: 3, bitDepth: 8 }), IMAGE).width).toBe(768);
    expect(validateImage(pngBytes({ colorType: 2, bitDepth: 16 }), IMAGE).width).toBe(768);
  });

  it("accepts a declared type that agrees with the bytes (parameters, case and the image/jpg alias ignored)", () => {
    expect(validateImage(pngBytes(), { ...IMAGE, declaredMime: "image/PNG; charset=binary" }).mime).toBe("image/png");
    expect(validateImage(jpegBytes(), { ...IMAGE, declaredMime: "image/jpg" }).mime).toBe("image/jpeg");
  });
});

describe("validateImage: refused files", () => {
  it("refuses empty and oversized files", () => {
    expect(reasonOf(() => validateImage(new Uint8Array(0), IMAGE))).toBe("empty");
    const big = pngBytes({ idatBytes: 2048 });
    expect(reasonOf(() => validateImage(big, { ...IMAGE, maxBytes: big.byteLength - 1 }))).toBe("too_large");
    expect(validateImage(big, { ...IMAGE, maxBytes: big.byteLength }).byteSize).toBe(big.byteLength);
  });

  it.each(Object.entries(NOT_MEDIA))("refuses %s bytes, even when declared as image/png", (_, bytes) => {
    expect(reasonOf(() => validateImage(bytes, { ...IMAGE, declaredMime: "image/png" }))).toBe("unsupported_type");
  });

  it("refuses HTML or SVG behind a PNG-looking start", () => {
    // Starts like a PNG, then is a web page.
    const html = concatBytes(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), NOT_MEDIA.html);
    expect(["malformed", "truncated"]).toContain(reasonOf(() => validateImage(html, IMAGE)));
    // A valid PNG with a script appended (a polyglot).
    expect(reasonOf(() => validateImage(pngBytes({ trailing: NOT_MEDIA.html }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(utf8Bytes(`<?xml version="1.0"?>${new TextDecoder().decode(NOT_MEDIA.svg)}`), IMAGE))).toBe(
      "unsupported_type",
    );
  });

  it("refuses video bytes as an image and a declared type that disagrees with the bytes", () => {
    expect(reasonOf(() => validateImage(mp4Bytes(), IMAGE))).toBe("unsupported_type");
    expect(reasonOf(() => validateImage(pngBytes(), { ...IMAGE, declaredMime: "image/jpeg" }))).toBe("mime_mismatch");
    expect(reasonOf(() => validateImage(pngBytes(), { ...IMAGE, declaredMime: "video/mp4" }))).toBe("mime_mismatch");
    expect(reasonOf(() => validateImage(jpegBytes(), { ...IMAGE, declaredMime: "image/png" }))).toBe("mime_mismatch");
    expect(reasonOf(() => validateImage(pngBytes(), { ...IMAGE, declaredMime: "image/svg+xml" }))).toBe("mime_mismatch");
  });

  it.each([
    [1024, 1024],
    [1376, 768],
    [769, 1376],
    [768, 1377],
    [720, 1280],
  ])("refuses a %d×%d image (not an allowed 9:16 size)", (width, height) => {
    expect(reasonOf(() => validateImage(pngBytes({ width, height }), IMAGE))).toBe("size_not_allowed");
    expect(reasonOf(() => validateImage(jpegBytes({ width, height }), IMAGE))).toBe("size_not_allowed");
  });

  it("refuses zero and absurd dimensions", () => {
    expect(reasonOf(() => validateImage(pngBytes({ width: 0 }), IMAGE))).toBe("dimensions");
    expect(reasonOf(() => validateImage(pngBytes({ height: MAX_MEDIA_DIMENSION + 1 }), IMAGE))).toBe("dimensions");
    expect(reasonOf(() => validateImage(jpegBytes({ height: 0 }), IMAGE))).toBe("dimensions");
  });

  it("refuses every truncation of a valid PNG and JPEG", () => {
    for (const bytes of [pngBytes(), jpegBytes(), jpegBytes({ sof: 0xc2, twoScans: true })]) {
      for (let length = 1; length < bytes.length; length++) {
        const reason = reasonOf(() => validateImage(bytes.subarray(0, length), IMAGE));
        expect(["truncated", "malformed", "unsupported_type"], `cut at ${length}`).toContain(reason);
      }
    }
  });

  it("refuses PNGs whose chunks are corrupt or out of order", () => {
    const valid = pngBytes();
    const idat = indexOfType(valid, "IDAT");
    expect(reasonOf(() => validateImage(withByte(valid, idat + 6, valid[idat + 6] ^ 0x01), IMAGE))).toBe("malformed"); // CRC
    expect(reasonOf(() => validateImage(withByte(valid, idat, 0x31), IMAGE))).toBe("malformed"); // type not letters
    expect(reasonOf(() => validateImage(pngBytes({ omitIend: true }), IMAGE))).toBe("truncated");

    const ihdrData = concatBytes(u32(768), u32(1376), Uint8Array.of(8, 6, 0, 0, 0));
    const signature = valid.subarray(0, 8);
    const build = (...chunks: Uint8Array[]) => concatBytes(signature, ...chunks);
    // IHDR must come first, once, with 13 bytes.
    expect(reasonOf(() => validateImage(build(pngChunk("tEXt", asciiBytes("a\0b")), pngChunk("IHDR", ihdrData), pngChunk("IDAT", Uint8Array.of(1)), pngChunk("IEND")), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(build(pngChunk("IHDR", ihdrData), pngChunk("IHDR", ihdrData), pngChunk("IDAT", Uint8Array.of(1)), pngChunk("IEND")), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(build(pngChunk("IHDR", concatBytes(ihdrData, Uint8Array.of(0))), pngChunk("IDAT", Uint8Array.of(1)), pngChunk("IEND")), IMAGE))).toBe("malformed");
    // No image data, split image data, a non-empty IEND, an unknown critical chunk.
    expect(reasonOf(() => validateImage(build(pngChunk("IHDR", ihdrData), pngChunk("IEND")), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(pngBytes({ afterData: [pngChunk("tEXt", asciiBytes("a\0b")), pngChunk("IDAT", Uint8Array.of(1))] }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(build(pngChunk("IHDR", ihdrData), pngChunk("IDAT", Uint8Array.of(1)), pngChunk("IEND", Uint8Array.of(0))), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(pngBytes({ extraChunks: [pngChunk("ZZZZ", Uint8Array.of(1))] }), IMAGE))).toBe("malformed");
  });

  it("refuses invalid PNG headers, a palette image without a palette, and animated PNGs", () => {
    expect(reasonOf(() => validateImage(pngBytes({ colorType: 2, bitDepth: 4 }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(pngBytes({ colorType: 5 }), IMAGE))).toBe("malformed");
    const signature = pngBytes().subarray(0, 8);
    const ihdr = pngChunk("IHDR", concatBytes(u32(768), u32(1376), Uint8Array.of(8, 3, 0, 0, 0)));
    expect(reasonOf(() => validateImage(concatBytes(signature, ihdr, pngChunk("IDAT", Uint8Array.of(1)), pngChunk("IEND")), IMAGE))).toBe("malformed");
    const acTL = pngChunk("acTL", concatBytes(u32(2), u32(0)));
    expect(reasonOf(() => validateImage(pngBytes({ extraChunks: [acTL] }), IMAGE))).toBe("unsupported_type");
  });

  it("refuses JPEGs that aren't baseline/progressive 8-bit, or whose segments are broken", () => {
    expect(reasonOf(() => validateImage(jpegBytes({ sof: 0xc3 }), IMAGE))).toBe("unsupported_type"); // lossless
    expect(reasonOf(() => validateImage(jpegBytes({ sof: 0xc9 }), IMAGE))).toBe("unsupported_type"); // arithmetic
    expect(reasonOf(() => validateImage(jpegBytes({ precision: 12 }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(jpegBytes({ components: 4 }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(jpegBytes({ omitSof: true }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(jpegBytes({ omitScan: true }), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(jpegBytes({ omitEoi: true }), IMAGE))).toBe("truncated");
    expect(reasonOf(() => validateImage(jpegBytes({ trailing: NOT_MEDIA.html }), IMAGE))).toBe("malformed");
    const secondFrame = jpegSegment(0xc0, concatBytes(Uint8Array.of(8, 0x05, 0x60, 0x03, 0x00, 1, 1, 0x11, 0)));
    expect(reasonOf(() => validateImage(jpegBytes({ extraSegments: [secondFrame] }), IMAGE))).toBe("malformed");
    // A segment whose length is below 2, or past the end of the file.
    expect(reasonOf(() => validateImage(concatBytes(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01)), IMAGE))).toBe("malformed");
    expect(reasonOf(() => validateImage(concatBytes(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x40, 0x00, 1, 2, 3)), IMAGE))).toBe("truncated");
  });
});

describe("validateVideo: accepted files", () => {
  it("accepts a 9:16 H.264 + AAC clip and reports its metadata", () => {
    const bytes = mp4Bytes();
    expect(validateVideo(bytes, VIDEO)).toEqual({
      mime: "video/mp4",
      width: 720,
      height: 1280,
      durationMs: 5_000,
      hasAudio: true,
      videoCodec: "avc1",
      byteSize: bytes.byteLength,
      sha256: sha256(bytes),
    });
  });

  it("accepts a silent clip when no audio is required", () => {
    const bytes = mp4Bytes({ durationMs: 8_000, audio: false });
    expect(validateVideo(bytes, { ...VIDEO, expectedDurationMs: 8_000, requireAudio: false })).toMatchObject({ durationMs: 8_000, hasAudio: false });
  });

  it.each([
    ["mvhd and tkhd version 1 (64-bit times)", { mvhdVersion: 1, tkhdVersion: 1 } as const],
    ["64-bit box sizes (largesize)", { largeMdat: true, largeMoov: true }],
    ["moov after mdat", { moovLast: true }],
    ["a 90 kHz timescale", { timescale: 90_000 }],
    ["H.265 video", { videoCodec: "hvc1" }],
    ["an mp42 brand only", { majorBrand: "mp42", compatibleBrands: ["mp42"] }],
  ])("accepts %s", (_, options) => {
    expect(validateVideo(mp4Bytes(options), VIDEO).durationMs).toBe(5_000);
  });

  it("accepts a duration within the tolerance and refuses one outside it", () => {
    for (const durationMs of [4_000, 4_400, 5_600, 6_000]) {
      expect(validateVideo(mp4Bytes({ durationMs }), VIDEO).durationMs).toBe(durationMs);
    }
    for (const durationMs of [3_999, 6_001, 10_000, 1]) {
      expect(reasonOf(() => validateVideo(mp4Bytes({ durationMs }), VIDEO)), String(durationMs)).toBe("duration");
    }
  });

  it("checks an explicit size list, otherwise 9:16 portrait within 1 %", () => {
    expect(validateVideo(mp4Bytes(), { ...VIDEO, allowedSizes: [[720, 1280]] }).width).toBe(720);
    expect(reasonOf(() => validateVideo(mp4Bytes(), { ...VIDEO, allowedSizes: [[1080, 1920]] }))).toBe("size_not_allowed");
    expect(validateVideo(mp4Bytes({ width: 1080, height: 1920 }), VIDEO).width).toBe(1080);
    expect(validateVideo(mp4Bytes({ width: 768, height: 1376 }), VIDEO).width).toBe(768);
    for (const [width, height] of [
      [1280, 720],
      [720, 720],
      [720, 1000],
      [700, 1280],
    ]) {
      expect(reasonOf(() => validateVideo(mp4Bytes({ width, height }), VIDEO)), `${width}×${height}`).toBe("size_not_allowed");
    }
    expect(reasonOf(() => validateVideo(mp4Bytes({ width: 0, height: 0 }), VIDEO))).toBe("dimensions");
  });
});

describe("validateVideo: refused files", () => {
  it("refuses empty and oversized files", () => {
    expect(reasonOf(() => validateVideo(new Uint8Array(0), VIDEO))).toBe("empty");
    const bytes = mp4Bytes({ mdatBytes: 4096 });
    expect(reasonOf(() => validateVideo(bytes, { ...VIDEO, maxBytes: bytes.byteLength - 1 }))).toBe("too_large");
  });

  it("refuses a PNG claiming to be an MP4, web pages and other containers", () => {
    expect(reasonOf(() => validateVideo(pngBytes(), { ...VIDEO, declaredMime: "video/mp4" }))).toBe("unsupported_type");
    expect(reasonOf(() => validateVideo(jpegBytes(), VIDEO))).toBe("unsupported_type");
    for (const [name, bytes] of Object.entries(NOT_MEDIA)) {
      expect(reasonOf(() => validateVideo(bytes, VIDEO)), name).toBe("unsupported_type");
    }
    expect(reasonOf(() => validateVideo(mp4Bytes({ majorBrand: "heic", compatibleBrands: ["mif1"] }), VIDEO))).toBe("unsupported_type");
    expect(reasonOf(() => validateVideo(mp4Bytes(), { ...VIDEO, declaredMime: "image/png" }))).toBe("mime_mismatch");
  });

  it("refuses a clip without the required audio track (missing or disabled)", () => {
    expect(reasonOf(() => validateVideo(mp4Bytes({ audio: false }), VIDEO))).toBe("missing_audio");
    expect(reasonOf(() => validateVideo(mp4Bytes({ audioEnabled: false }), VIDEO))).toBe("missing_audio");
  });

  it("refuses clips without exactly one enabled video track, or with codecs browsers can't play", () => {
    expect(reasonOf(() => validateVideo(mp4Bytes({ videoEnabled: false }), VIDEO))).toBe("missing_video");
    expect(reasonOf(() => validateVideo(mp4Bytes({ secondVideo: true }), VIDEO))).toBe("malformed");
    expect(reasonOf(() => validateVideo(mp4Bytes({ videoCodec: "encv" }), VIDEO))).toBe("unsupported_codec");
    expect(reasonOf(() => validateVideo(mp4Bytes({ videoCodec: "mp4v" }), VIDEO))).toBe("unsupported_codec");
    expect(reasonOf(() => validateVideo(mp4Bytes({ audioCodec: "enca" }), VIDEO))).toBe("unsupported_codec");
  });

  it("refuses unknown, zero and unreadable durations", () => {
    expect(reasonOf(() => validateVideo(mp4Bytes({ rawDuration: 0xffff_ffff }), VIDEO))).toBe("duration");
    expect(reasonOf(() => validateVideo(mp4Bytes({ rawDuration: 0 }), VIDEO))).toBe("duration");
    expect(reasonOf(() => validateVideo(mp4Bytes({ timescale: 0, rawDuration: 5_000 }), VIDEO))).toBe("malformed");
    // mvhd v1 with a duration above 2^53.
    const v1 = mp4Bytes({ mvhdVersion: 1 });
    const mvhd = indexOfType(v1, "mvhd");
    expect(reasonOf(() => validateVideo(withU32(v1, mvhd + 4 + 24, 0x0020_0000), VIDEO))).toBe("malformed");
    // An mvhd version that doesn't exist.
    expect(reasonOf(() => validateVideo(withByte(mp4Bytes(), indexOfType(mp4Bytes(), "mvhd") + 4, 2), VIDEO))).toBe("malformed");
  });

  it("refuses fragmented MP4s", () => {
    expect(reasonOf(() => validateVideo(mp4Bytes({ extraTopLevel: [mp4Box("moof", mp4Box("mfhd", new Uint8Array(8)))] }), VIDEO))).toBe("fragmented");
    expect(reasonOf(() => validateVideo(mp4Bytes({ mvex: true }), VIDEO))).toBe("fragmented");
  });

  it("refuses files without exactly one moov or without media data", () => {
    expect(reasonOf(() => validateVideo(mp4Bytes({ omitMoov: true }), VIDEO))).toBe("malformed");
    expect(reasonOf(() => validateVideo(mp4Bytes({ omitMdat: true }), VIDEO))).toBe("malformed");
    expect(reasonOf(() => validateVideo(mp4Bytes({ mdatBytes: 0 }), VIDEO))).toBe("malformed");
    const valid = mp4Bytes();
    const moovStart = indexOfType(valid, "moov") - 4;
    const moovSize = (valid[moovStart] << 24) | (valid[moovStart + 1] << 16) | (valid[moovStart + 2] << 8) | valid[moovStart + 3];
    const moov = valid.subarray(moovStart, moovStart + moovSize);
    expect(reasonOf(() => validateVideo(concatBytes(valid, moov), VIDEO))).toBe("malformed");
  });

  it("refuses every truncation of a valid MP4", () => {
    for (const bytes of [mp4Bytes(), mp4Bytes({ moovLast: true }), mp4Bytes({ largeMdat: true })]) {
      for (let length = 1; length < bytes.length; length++) {
        const reason = reasonOf(() => validateVideo(bytes.subarray(0, length), VIDEO));
        expect(["truncated", "malformed", "unsupported_type", "empty"], `cut at ${length}`).toContain(reason);
      }
    }
  });

  it("refuses boxes whose sizes don't fit their parent", () => {
    const ftyp = mp4Box("ftyp", concatBytes(asciiBytes("isom"), u32(0), asciiBytes("isom")));
    const mdat = mp4Box("mdat", new Uint8Array(16));
    // A child larger than its parent.
    const oversizedChild = mp4Box("moov", concatBytes(u32(500), asciiBytes("mvhd"), new Uint8Array(8)));
    expect(reasonOf(() => validateVideo(concatBytes(ftyp, oversizedChild, mdat), VIDEO))).toBe("malformed");
    // A box smaller than its own header, a size-0 ("to the end") box inside a container.
    expect(reasonOf(() => validateVideo(concatBytes(ftyp, u32(4), asciiBytes("free"), mdat), VIDEO))).toBe("malformed");
    const sizeZeroChild = mp4Box("moov", concatBytes(u32(0), asciiBytes("mvhd"), new Uint8Array(8)));
    expect(reasonOf(() => validateVideo(concatBytes(ftyp, sizeZeroChild, mdat), VIDEO))).toBe("malformed");
    // A 64-bit size beyond 2^53, and a top-level box running past the end of the file.
    const huge = concatBytes(u32(1), asciiBytes("mdat"), u32(0x0020_0000), u32(0), new Uint8Array(8));
    expect(reasonOf(() => validateVideo(concatBytes(mp4Bytes(), huge), VIDEO))).toBe("malformed");
    expect(reasonOf(() => validateVideo(concatBytes(mp4Bytes(), u32(4096), asciiBytes("free")), VIDEO))).toBe("truncated");
    // A box type that isn't printable.
    expect(reasonOf(() => validateVideo(concatBytes(mp4Bytes(), u32(8), Uint8Array.of(0, 1, 2, 3)), VIDEO))).toBe("malformed");
  });

  it("refuses an mvhd or tkhd too short for its version, and missing track boxes", () => {
    const valid = mp4Bytes();
    const tkhd = indexOfType(valid, "tkhd");
    // tkhd claims version 1 (96 bytes) but carries version 0's 84.
    expect(reasonOf(() => validateVideo(withByte(valid, tkhd + 4, 1), VIDEO))).toBe("malformed");
    // Rename the hdlr box: the track has no handler.
    const hdlr = indexOfType(valid, "hdlr");
    const renamed = Uint8Array.from(valid);
    renamed.set(asciiBytes("hdlx"), hdlr);
    expect(reasonOf(() => validateVideo(renamed, VIDEO))).toBe("malformed");
  });

  it("rejects nonsensical duration options", () => {
    expect(() => validateVideo(mp4Bytes(), { ...VIDEO, expectedDurationMs: 0 })).toThrow(RangeError);
    expect(() => validateVideo(mp4Bytes(), { ...VIDEO, toleranceMs: -1 })).toThrow(RangeError);
  });
});

describe("MediaValidationError", () => {
  it("carries only the reason, never file content", () => {
    const error = new MediaValidationError("malformed");
    expect(error.message).toBe("Media validation failed: malformed");
    expect(error.reason).toBe("malformed");
    expect(isMediaValidationError(error)).toBe(true);
    expect(isMediaValidationError(new Error("malformed"))).toBe(false);
  });
});
