/**
 * The local video simulator (lib/media/providers/simulated-video.ts) and its
 * H.264 / MP4 writers (h264.ts, mp4.ts). The files are checked twice: by
 * lib/media/validate.ts (what the worker runs on every result) and by an
 * independent parser here (Exp-Golomb bit reader, box walker) that reads the
 * bitstream back field by field. Playback itself was checked by hand on a
 * development Mac with /usr/bin/avconvert and QuickLook (never in tests).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { MEDIA_LIMITS } from "@/lib/config/media";
import {
  BitWriter,
  addEmulationPrevention,
  encodeStillClip,
  macroblocks,
  nalUnit,
  ppsRbsp,
  removeEmulationPrevention,
  skipRbsp,
  spsRbsp,
} from "@/lib/media/providers/h264";
import { SIMULATED_FONT, simulatedTextWidth } from "@/lib/media/providers/simulated-image";
import {
  SIMULATED_AAC_CONFIG,
  SIMULATED_AAC_SILENT_FRAME,
  SIMULATED_RESULT_SCHEME,
  SIMULATED_VIDEO_MODEL,
  SIMULATED_VIDEO_PRICE_VERSION,
  SIMULATED_VIDEO_PROVIDER_NAME,
  SIMULATED_VIDEO_RENDER_MS,
  createSimulatedVideoProvider,
  parseSimulatedTaskId,
  renderSimulatedFrame,
  renderSimulatedMp4,
  rgbToYcbcr,
  simulatedPromptHash,
  simulatedTaskId,
  simulatedVideoLines,
} from "@/lib/media/providers/simulated-video";
import { MediaProviderError, type VideoSubmitRequest } from "@/lib/media/providers/types";
import { validateVideo } from "@/lib/media/validate";

const JOB_ID = "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
const PROMPT = "Animate this opening frame: Lin Yue turns towards the harbour.";
const HASH = simulatedPromptHash(PROMPT);
const STREAM = { width: 360, height: 640, fps: 24 };

afterEach(() => {
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------ an independent reader

/** Reads an RBSP bit by bit (u(n), ue(v), se(v)) — written from the H.264 syntax, not from h264.ts. */
class BitReader {
  private position = 0;

  constructor(private readonly bytes: Uint8Array) {}

  get bitsLeft(): number {
    return this.bytes.length * 8 - this.position;
  }

  get aligned(): boolean {
    return this.position % 8 === 0;
  }

  bit(): number {
    if (this.position >= this.bytes.length * 8) throw new Error("read past the end");
    const value = (this.bytes[this.position >> 3] >> (7 - (this.position & 7))) & 1;
    this.position++;
    return value;
  }

  u(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++) value = value * 2 + this.bit();
    return value;
  }

  ue(): number {
    let zeros = 0;
    while (this.bit() === 0) zeros++;
    return 2 ** zeros - 1 + this.u(zeros);
  }

  se(): number {
    const k = this.ue();
    return k === 0 ? 0 : k % 2 === 1 ? (k + 1) / 2 : -(k / 2);
  }

  byte(): number {
    if (!this.aligned) throw new Error("not aligned");
    return this.u(8);
  }

  /** rbsp_trailing_bits: a one, then zeros to the end (nothing after). */
  expectTrailing(): void {
    expect(this.bit()).toBe(1);
    while (!this.aligned) expect(this.bit()).toBe(0);
    expect(this.bitsLeft).toBe(0);
  }
}

/** The NAL unit's header fields and its RBSP (emulation prevention removed). */
function readNal(nal: Uint8Array) {
  return { forbidden: nal[0] >> 7, refIdc: (nal[0] >> 5) & 3, type: nal[0] & 31, rbsp: removeEmulationPrevention(nal.subarray(1)) };
}

/**
 * Whether a NAL unit's payload breaks 7.4.1: 0x000000, 0x000001 and 0x000002
 * must never occur, and 0x000003 only as an emulation prevention byte (then
 * followed by a byte ≤ 3, or ending the unit).
 */
function hasStartCodeEmulation(payload: Uint8Array): boolean {
  for (let i = 0; i + 2 < payload.length; i++) {
    if (payload[i] !== 0 || payload[i + 1] !== 0) continue;
    if (payload[i + 2] <= 2) return true;
    if (payload[i + 2] === 3 && i + 3 < payload.length && payload[i + 3] > 3) return true;
  }
  return false;
}

type Box = { type: string; start: number; data: number; end: number };

function boxes(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Box[] = [];
  for (let offset = start; offset < end; ) {
    const size = view.getUint32(offset);
    expect(size).toBeGreaterThanOrEqual(8);
    out.push({ type: String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), start: offset, data: offset + 8, end: offset + size });
    offset += size;
    expect(offset).toBeLessThanOrEqual(end);
  }
  return out;
}

function child(bytes: Uint8Array, parent: Box, type: string, skip = 0): Box {
  const found = boxes(bytes, parent.data + skip, parent.end).filter((box) => box.type === type);
  expect(found, type).toHaveLength(1);
  return found[0];
}

function path(bytes: Uint8Array, parent: Box, ...types: string[]): Box {
  return types.reduce((box, type) => child(bytes, box, type), parent);
}

const u32 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at);
const u16 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint16(at);

/**
 * The esds box's ES_Descriptor (ISO/IEC 14496-1 §7.2.6), parsed field by
 * field — every descriptor here has a one-byte length — so a strict demuxer's
 * checks are pinned: the DecoderConfigDescriptor's objectTypeIndication and
 * stream byte, the DecoderSpecificInfo, the SLConfigDescriptor, and nothing
 * left over in any of them.
 */
function parseEsds(esds: Uint8Array) {
  expect([...esds.subarray(0, 4)], "esds version and flags").toEqual([0, 0, 0, 0]);
  const descriptorAt = (at: number, tag: number) => {
    expect(esds[at], `descriptor tag at ${at}`).toBe(tag);
    const length = esds[at + 1];
    expect(length, `descriptor ${tag} length (one byte)`).toBeLessThan(0x80);
    return { start: at + 2, end: at + 2 + length };
  };
  const es = descriptorAt(4, 0x03); // ES_Descriptor
  expect(es.end, "ES_Descriptor fills the box").toBe(esds.length);
  expect([u16(esds, es.start), esds[es.start + 2]]).toEqual([0, 0]); // ES_ID 0; no dependence, URL or OCR; priority 0
  const config = descriptorAt(es.start + 3, 0x04); // DecoderConfigDescriptor
  const info = descriptorAt(config.start + 13, 0x05); // DecoderSpecificInfo
  expect(info.end, "DecoderSpecificInfo ends the DecoderConfigDescriptor").toBe(config.end);
  const sl = descriptorAt(config.end, 0x06); // SLConfigDescriptor
  expect(sl.end, "SLConfigDescriptor ends the ES_Descriptor").toBe(es.end);
  return {
    objectTypeIndication: esds[config.start],
    /** streamType (6 bits), upStream (1), reserved (1). */
    streamByte: esds[config.start + 1],
    bufferSizeDB: (esds[config.start + 2] << 16) | u16(esds, config.start + 3),
    maxBitrate: u32(esds, config.start + 5),
    avgBitrate: u32(esds, config.start + 9),
    audioSpecificConfig: [...esds.subarray(info.start, info.end)],
    sl: [...esds.subarray(sl.start, sl.end)],
  };
}

/** A track's sample table: per-sample sizes and offsets, timing and sync samples. */
function sampleTable(bytes: Uint8Array, trak: Box) {
  const stbl = path(bytes, trak, "mdia", "minf", "stbl");
  const stts = child(bytes, stbl, "stts");
  const stsz = child(bytes, stbl, "stsz");
  const stco = child(bytes, stbl, "stco");
  const stsc = child(bytes, stbl, "stsc");
  const uniform = u32(bytes, stsz.data + 4);
  const count = u32(bytes, stsz.data + 8);
  const sizes = Array.from({ length: count }, (_, i) => (uniform !== 0 ? uniform : u32(bytes, stsz.data + 12 + 4 * i)));
  expect(u32(bytes, stco.data + 4)).toBe(1); // one chunk
  expect(u32(bytes, stsc.data + 4)).toBe(1);
  expect([u32(bytes, stsc.data + 8), u32(bytes, stsc.data + 12), u32(bytes, stsc.data + 16)]).toEqual([1, count, 1]);
  expect(u32(bytes, stts.data + 4)).toBe(1);
  const offset = u32(bytes, stco.data + 8);
  const stss = boxes(bytes, stbl.data, stbl.end).find((box) => box.type === "stss");
  return {
    stbl,
    sizes,
    offset,
    timing: { count: u32(bytes, stts.data + 8), delta: u32(bytes, stts.data + 12) },
    sync: stss ? Array.from({ length: u32(bytes, stss.data + 4) }, (_, i) => u32(bytes, stss.data + 8 + 4 * i)) : null,
    samples: () => {
      let at = offset;
      return sizes.map((size) => {
        const sample = bytes.subarray(at, at + size);
        at += size;
        return sample;
      });
    },
  };
}

// ------------------------------------------------------------------ h264.ts

describe("the H.264 bit writer", () => {
  it("writes Exp-Golomb codes as the standard defines them", () => {
    const bits = (write: (w: BitWriter) => void) => {
      const w = new BitWriter();
      write(w);
      w.alignZero();
      return [...w.finish()].map((byte) => byte.toString(2).padStart(8, "0")).join("");
    };
    expect(bits((w) => w.ue(0))).toBe("10000000");
    expect(bits((w) => w.ue(1))).toBe("01000000");
    expect(bits((w) => w.ue(2))).toBe("01100000");
    expect(bits((w) => w.ue(25))).toBe("0000110100000000"); // I_PCM's mb_type
    expect(bits((w) => w.se(1))).toBe("01000000");
    expect(bits((w) => w.se(-1))).toBe("01100000");
    expect(bits((w) => w.u(32, 0xffff_ffff))).toBe("1".repeat(32));
    for (const value of [0, 1, 7, 25, 920, 65_535, 2 ** 31]) {
      const w = new BitWriter().ue(value).se(-3).se(4).trailing();
      const r = new BitReader(w.finish());
      expect([r.ue(), r.se(), r.se()]).toEqual([value, -3, 4]);
      r.expectTrailing();
    }
    expect(() => new BitWriter().u(3, 8)).toThrow(RangeError);
    expect(() => new BitWriter().ue(-1)).toThrow(RangeError);
    expect(() => new BitWriter().u(1, 1).finish()).toThrow();
    expect(() => new BitWriter().u(1, 1).bytes(new Uint8Array(1))).toThrow();
  });

  it("adds emulation prevention wherever two zero bytes precede a byte ≤ 3, and only there", () => {
    expect([...addEmulationPrevention(Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4, 0x80))]).toEqual([
      0, 0, 3, 0, 0, 3, 1, 0, 0, 3, 2, 0, 0, 3, 3, 0, 0, 4, 0x80,
    ]);
    expect([...addEmulationPrevention(Uint8Array.of(1, 2, 3, 0, 5, 0, 0x80))]).toEqual([1, 2, 3, 0, 5, 0, 0x80]);
    // Every NAL unit gets it: header byte, then the escaped RBSP.
    expect([...nalUnit(1, 2, Uint8Array.of(0, 0, 1, 0, 0, 0, 0x80))]).toEqual([0x41, 0, 0, 3, 1, 0, 0, 3, 0, 0x80]);
    expect([...nalUnit(5, 3, Uint8Array.of(0x88, 0x80))]).toEqual([0x65, 0x88, 0x80]);
    expect(() => nalUnit(0, 3, Uint8Array.of(0x80))).toThrow(RangeError);
    expect(() => nalUnit(5, 4, Uint8Array.of(0x80))).toThrow(RangeError);
    for (let i = 0; i < 50; i++) {
      const rbsp = Uint8Array.from({ length: 64 }, (_, j) => ((j * 7 + i) % 5 === 0 ? 0 : (j * i) % 4));
      rbsp[63] = 0x80;
      const nal = addEmulationPrevention(rbsp);
      expect(hasStartCodeEmulation(nal)).toBe(false);
      expect([...removeEmulationPrevention(nal)]).toEqual([...rbsp]);
    }
  });
});

describe("the H.264 stream (read back by an independent parser)", () => {
  it("has a Constrained Baseline SPS: 360×640 (23×40 macroblocks, 8 columns cropped), POC type 2, one reference, 24 fps", () => {
    const { refIdc, type, rbsp } = readNal(nalUnit(7, 3, spsRbsp(STREAM)));
    expect([refIdc, type]).toEqual([3, 7]);
    const r = new BitReader(rbsp);
    expect(r.u(8)).toBe(66); // profile_idc: Baseline
    expect(r.u(8)).toBe(0xc0); // constraint_set0 and constraint_set1: Constrained Baseline
    expect(r.u(8)).toBe(30); // level 3.0
    expect(r.ue()).toBe(0); // seq_parameter_set_id
    expect(r.ue()).toBe(4); // log2_max_frame_num_minus4 → frame_num has 8 bits
    expect(r.ue()).toBe(2); // pic_order_cnt_type
    expect(r.ue()).toBe(1); // max_num_ref_frames
    expect(r.u(1)).toBe(0); // gaps_in_frame_num_value_allowed_flag
    expect(r.ue() + 1).toBe(23); // width in macroblocks
    expect(r.ue() + 1).toBe(40); // height in map units
    expect(r.u(1)).toBe(1); // frame_mbs_only_flag
    expect(r.u(1)).toBe(1); // direct_8x8_inference_flag
    expect(r.u(1)).toBe(1); // frame_cropping_flag
    expect([r.ue(), r.ue(), r.ue(), r.ue()]).toEqual([0, 4, 0, 0]); // 2 × 4 = 8 columns off the right: 368 → 360
    expect(r.u(1)).toBe(1); // vui_parameters_present_flag
    expect([r.u(1), r.u(1), r.u(1), r.u(1)]).toEqual([0, 0, 0, 0]);
    expect(r.u(1)).toBe(1); // timing_info_present_flag
    expect([r.u(32), r.u(32), r.u(1)]).toEqual([1, 48, 1]); // 48 ticks/s, two per frame: 24 fps, fixed
    expect([r.u(1), r.u(1), r.u(1)]).toEqual([0, 0, 0]); // no HRD, no pic_struct
    expect(r.u(1)).toBe(1); // bitstream_restriction_flag
    expect(r.u(1)).toBe(1);
    expect([r.ue(), r.ue(), r.ue(), r.ue()]).toEqual([0, 0, 10, 10]);
    expect(r.ue()).toBe(0); // max_num_reorder_frames
    expect(r.ue()).toBe(1); // max_dec_frame_buffering
    r.expectTrailing();
  });

  it("has a CAVLC PPS with deblocking control present", () => {
    const { type, rbsp } = readNal(nalUnit(8, 3, ppsRbsp()));
    expect(type).toBe(8);
    const r = new BitReader(rbsp);
    expect([r.ue(), r.ue(), r.u(1), r.u(1), r.ue(), r.ue(), r.ue(), r.u(1), r.u(2), r.se(), r.se(), r.se(), r.u(1), r.u(1), r.u(1)]).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0,
    ]);
    r.expectTrailing();
  });

  it("encodes the IDR picture as I_PCM macroblocks holding exactly the picture's samples, then P_Skip pictures", () => {
    const { columns, rows, count } = macroblocks(STREAM);
    expect([columns, rows, count]).toEqual([23, 40, 920]);
    // A picture with a different value per macroblock and position, so a misplaced sample shows.
    const lumaStride = columns * 16;
    const chromaStride = columns * 8;
    const picture = {
      y: Uint8Array.from({ length: lumaStride * rows * 16 }, (_, i) => 16 + ((i * 7) % 220)),
      cb: Uint8Array.from({ length: chromaStride * rows * 8 }, (_, i) => 16 + ((i * 3) % 225)),
      cr: Uint8Array.from({ length: chromaStride * rows * 8 }, (_, i) => 16 + ((i * 5) % 225)),
    };
    const clip = encodeStillClip(STREAM, picture, 5);
    expect(clip.samples).toHaveLength(5);

    const lengthOf = (sample: Uint8Array) => u32(sample, 0);
    const idrNal = clip.samples[0].subarray(4);
    expect(lengthOf(clip.samples[0])).toBe(idrNal.length);
    expect(hasStartCodeEmulation(idrNal.subarray(1))).toBe(false);
    const idr = readNal(idrNal);
    expect([idr.forbidden, idr.refIdc, idr.type]).toEqual([0, 3, 5]);
    const r = new BitReader(idr.rbsp);
    expect(r.ue()).toBe(0); // first_mb_in_slice
    expect(r.ue()).toBe(7); // slice_type: I (all slices)
    expect(r.ue()).toBe(0); // pic_parameter_set_id
    expect(r.u(8)).toBe(0); // frame_num
    expect(r.ue()).toBe(0); // idr_pic_id
    expect([r.u(1), r.u(1)]).toEqual([0, 0]); // dec_ref_pic_marking
    expect(r.se()).toBe(0); // slice_qp_delta
    expect(r.ue()).toBe(1); // deblocking off
    for (let mb = 0; mb < count; mb++) {
      expect(r.ue()).toBe(25); // I_PCM
      while (!r.aligned) expect(r.bit()).toBe(0);
      const mbX = mb % columns;
      const mbY = Math.floor(mb / columns);
      for (let i = 0; i < 256; i++) {
        const expected = picture.y[(mbY * 16 + (i >> 4)) * lumaStride + mbX * 16 + (i & 15)];
        const actual = r.byte();
        if (actual !== expected) expect(actual, `luma of macroblock ${mb}`).toBe(expected);
      }
      for (const plane of [picture.cb, picture.cr]) {
        for (let i = 0; i < 64; i++) {
          const expected = plane[(mbY * 8 + (i >> 3)) * chromaStride + mbX * 8 + (i & 7)];
          const actual = r.byte();
          if (actual !== expected) expect(actual, `chroma of macroblock ${mb}`).toBe(expected);
        }
      }
    }
    r.expectTrailing();

    for (let frame = 1; frame < 5; frame++) {
      const nal = clip.samples[frame].subarray(4);
      const p = readNal(nal);
      expect([p.refIdc, p.type]).toEqual([2, 1]); // a reference picture (POC type 2 needs that), non-IDR slice
      const s = new BitReader(p.rbsp);
      expect(s.ue()).toBe(0);
      expect(s.ue()).toBe(5); // slice_type: P (all slices)
      expect(s.ue()).toBe(0);
      expect(s.u(8)).toBe(frame); // frame_num counts reference pictures
      expect(s.u(1)).toBe(0); // num_ref_idx_active_override_flag
      expect(s.u(1)).toBe(0); // ref_pic_list_modification_flag_l0
      expect(s.u(1)).toBe(0); // adaptive_ref_pic_marking_mode_flag
      expect(s.se()).toBe(0);
      expect(s.ue()).toBe(1);
      expect(s.ue()).toBe(count); // mb_skip_run: every macroblock skipped
      s.expectTrailing();
    }
    // frame_num has 8 bits: it wraps (a 15 s clip at 24 fps never gets there).
    expect(skipRbsp(STREAM, 257)).toEqual(skipRbsp(STREAM, 1));
    expect(() => skipRbsp(STREAM, 0)).toThrow(RangeError);
  });

  it("keeps I_PCM samples within the video range (no zero bytes inside the macroblock data)", () => {
    const { columns, rows } = macroblocks(STREAM);
    const picture = {
      y: new Uint8Array(columns * 16 * rows * 16).fill(0),
      cb: new Uint8Array(columns * 8 * rows * 8).fill(255),
      cr: new Uint8Array(columns * 8 * rows * 8).fill(0),
    };
    const nal = encodeStillClip(STREAM, picture, 1).samples[0].subarray(4);
    const r = new BitReader(readNal(nal).rbsp);
    [r.ue(), r.ue(), r.ue(), r.u(8), r.ue(), r.u(2), r.se(), r.ue()].forEach(() => undefined);
    expect(r.ue()).toBe(25);
    while (!r.aligned) r.bit();
    const luma = Array.from({ length: 256 }, () => r.byte());
    const cb = Array.from({ length: 64 }, () => r.byte());
    const cr = Array.from({ length: 64 }, () => r.byte());
    expect(new Set(luma)).toEqual(new Set([16]));
    expect(new Set(cb)).toEqual(new Set([240]));
    expect(new Set(cr)).toEqual(new Set([16]));
  });

  it("refuses sizes and frame counts it can't encode", () => {
    for (const stream of [{ ...STREAM, width: 361 }, { ...STREAM, height: 8 }, { ...STREAM, fps: 0 }, { ...STREAM, width: 5000 }]) {
      expect(() => spsRbsp(stream)).toThrow(RangeError);
    }
    const { columns, rows } = macroblocks(STREAM);
    const picture = { y: new Uint8Array(columns * 16 * rows * 16), cb: new Uint8Array(columns * 8 * rows * 8), cr: new Uint8Array(columns * 8 * rows * 8) };
    expect(() => encodeStillClip(STREAM, picture, 0)).toThrow(RangeError);
    expect(() => encodeStillClip(STREAM, { ...picture, y: new Uint8Array(10) }, 1)).toThrow(RangeError);
  });
});

// ------------------------------------------------------------------ the MP4

describe("the simulated MP4", () => {
  const CASES = [
    [5, "native"],
    [8, "native"],
    [5, "off"],
    [8, "off"],
  ] as const;

  it.each(CASES)("is a valid %i s clip (%s audio) by the worker's own validation", (durationSeconds, audio) => {
    const bytes = renderSimulatedMp4(durationSeconds, audio, HASH);
    // Exactly the requested duration: valid even with no tolerance at all.
    for (const toleranceMs of [MEDIA_LIMITS.durationToleranceMs, 0]) {
      expect(
        validateVideo(bytes, { maxBytes: MEDIA_LIMITS.maxClipBytes, expectedDurationMs: durationSeconds * 1000, toleranceMs, requireAudio: audio === "native" }),
      ).toMatchObject({ mime: "video/mp4", width: 360, height: 640, durationMs: durationSeconds * 1000, hasAudio: audio === "native", videoCodec: "avc1" });
    }
    // Small: one I_PCM picture (~350 KB) plus a few bytes per skipped picture.
    expect(bytes.byteLength).toBeLessThan(400_000);
  });

  it.each(CASES)("is structurally what a player needs (%i s, %s): avcC, sample tables, data where stco points", (durationSeconds, audio) => {
    const bytes = renderSimulatedMp4(durationSeconds, audio, HASH);
    const top = boxes(bytes);
    expect(top.map((box) => box.type)).toEqual(["ftyp", "moov", "mdat"]); // fast start
    const ftyp = top[0];
    expect(String.fromCharCode(...bytes.subarray(ftyp.data, ftyp.end))).toBe("isom\0\0\x02\0isomiso2avc1mp41");
    const moov = top[1];
    const mdat = top[2];
    const mvhd = child(bytes, moov, "mvhd");
    expect([u32(bytes, mvhd.data + 12), u32(bytes, mvhd.data + 16)]).toEqual([1000, durationSeconds * 1000]);
    const traks = boxes(bytes, moov.data, moov.end).filter((box) => box.type === "trak");
    expect(traks).toHaveLength(audio === "native" ? 2 : 1);

    // Video: avc1 + avcC with the encoder's own parameter sets.
    const video = sampleTable(bytes, traks[0]);
    const mdhd = path(bytes, traks[0], "mdia", "mdhd");
    expect([u32(bytes, mdhd.data + 12), u32(bytes, mdhd.data + 16)]).toEqual([12_288, durationSeconds * 12_288]);
    expect(video.timing).toEqual({ count: durationSeconds * 24, delta: 512 });
    expect(video.sync).toEqual([1]);
    expect(video.offset).toBe(mdat.data);
    const stsd = child(bytes, video.stbl, "stsd");
    const avc1 = child(bytes, stsd, "avc1", 8);
    expect([u16(bytes, avc1.data + 24), u16(bytes, avc1.data + 26)]).toEqual([360, 640]);
    const avcC = child(bytes, avc1, "avcC", 78);
    const c = bytes.subarray(avcC.data, avcC.end);
    expect([c[0], c[1], c[2], c[3], c[4] & 3, c[5] & 31]).toEqual([1, 66, 0xc0, 30, 3, 1]);
    const spsLength = u16(c, 6);
    const sps = c.subarray(8, 8 + spsLength);
    expect([...sps]).toEqual([...nalUnit(7, 3, spsRbsp(STREAM))]);
    expect(c[8 + spsLength]).toBe(1);
    const pps = c.subarray(11 + spsLength, 11 + spsLength + u16(c, 9 + spsLength));
    expect([...pps]).toEqual([...nalUnit(8, 3, ppsRbsp())]);
    const samples = video.samples();
    expect(samples).toHaveLength(durationSeconds * 24);
    for (const [index, sample] of samples.entries()) {
      expect(u32(sample, 0), `sample ${index + 1}`).toBe(sample.length - 4); // one length-prefixed NAL unit
      expect(sample[4] & 31).toBe(index === 0 ? 5 : 1);
    }

    // Audio: a silent AAC-LC track, 48 kHz mono, whole frames within the clip.
    let audioBytes = 0;
    if (audio === "native") {
      const sound = sampleTable(bytes, traks[1]);
      expect(String.fromCharCode(...bytes.subarray(path(bytes, traks[1], "mdia", "hdlr").data + 8, path(bytes, traks[1], "mdia", "hdlr").data + 12))).toBe("soun");
      const frames = Math.floor((durationSeconds * 48_000) / 1024);
      expect(sound.timing).toEqual({ count: frames, delta: 1024 });
      expect(sound.sync).toBeNull();
      const mp4a = child(bytes, child(bytes, sound.stbl, "stsd"), "mp4a", 8);
      expect([u16(bytes, mp4a.data + 16), u16(bytes, mp4a.data + 18), u32(bytes, mp4a.data + 24) / 0x1_0000]).toEqual([1, 16, 48_000]);
      const esds = bytes.subarray(child(bytes, mp4a, "esds", 28).data, child(bytes, mp4a, "esds", 28).end);
      const asc = Buffer.from(esds).indexOf(Buffer.from([0x05, 0x02, ...SIMULATED_AAC_CONFIG]));
      expect(asc).toBeGreaterThan(0);
      expect(esds[Buffer.from(esds).indexOf(0x04) + 2]).toBe(0x40); // objectTypeIndication: MPEG-4 audio
      const es = parseEsds(esds);
      expect(es.objectTypeIndication).toBe(0x40); // Audio ISO/IEC 14496-3
      expect(es.streamByte).toBe(0x15); // streamType 0x05 (AudioStream) << 2, upStream 0, reserved 1
      expect(es.audioSpecificConfig).toEqual([...SIMULATED_AAC_CONFIG]);
      expect(es.sl).toEqual([0x02]); // SLConfigDescriptor predefined = 2 (reserved for MP4 files)
      expect(es.avgBitrate).toBeGreaterThan(0);
      expect(es.maxBitrate).toBeGreaterThanOrEqual(es.avgBitrate);
      expect(sound.offset).toBe(mdat.data + video.sizes.reduce((sum, size) => sum + size, 0));
      for (const frame of sound.samples()) expect([...frame]).toEqual([...SIMULATED_AAC_SILENT_FRAME]);
      audioBytes = sound.sizes.reduce((sum, size) => sum + size, 0);
    }
    expect(mdat.end - mdat.data).toBe(video.sizes.reduce((sum, size) => sum + size, 0) + audioBytes);
    expect(mdat.end).toBe(bytes.length);
  });

  it("decodes as one silent AAC-LC frame: SCE, global gain, long window, max_sfb 0, END", () => {
    expect([...SIMULATED_AAC_CONFIG]).toEqual([0x11, 0x88]); // AAC LC (2), 48 kHz (index 3), mono (1)
    const r = new BitReader(SIMULATED_AAC_SILENT_FRAME);
    expect(r.u(3)).toBe(0); // ID_SCE
    expect(r.u(4)).toBe(0); // element_instance_tag
    expect(r.u(8)).toBe(160); // global_gain
    expect(r.u(1)).toBe(0); // ics_reserved_bit
    expect(r.u(2)).toBe(0); // ONLY_LONG_SEQUENCE
    r.u(1); // window_shape
    expect(r.u(6)).toBe(0); // max_sfb: no spectral data
    expect([r.u(1), r.u(1), r.u(1), r.u(1)]).toEqual([0, 0, 0, 0]); // predictor, pulse, TNS, gain control
    expect(r.u(3)).toBe(7); // ID_END
    expect(r.bitsLeft).toBe(0);
  });

  it("is deterministic, and its picture follows the prompt's hash", () => {
    const first = renderSimulatedMp4(5, "native", HASH);
    expect(renderSimulatedMp4(5, "native", HASH)).toEqual(first);
    const other = simulatedPromptHash("A different shot entirely.");
    expect(other).not.toBe(HASH);
    expect(renderSimulatedFrame(5, "native", other)).not.toEqual(renderSimulatedFrame(5, "native", HASH));
    expect(() => renderSimulatedMp4(6, "native", HASH)).toThrow(RangeError);
    expect(() => renderSimulatedMp4(5, "loud" as "off", HASH)).toThrow(RangeError);
    expect(() => renderSimulatedMp4(5, "native", "XYZ")).toThrow(RangeError);
  });

  it("says SIMULATED, LOCAL DEV ONLY and NO PROVIDER CALLED in letters the font has, all inside the frame", () => {
    for (const [durationSeconds, audio] of CASES) {
      const lines = simulatedVideoLines(durationSeconds, audio, HASH);
      expect(lines.map((line) => line.text)).toEqual(
        expect.arrayContaining(["SIMULATED", "LOCAL DEV ONLY", "NO PROVIDER CALLED", `${durationSeconds} SECONDS`, `#${HASH.toUpperCase()}`]),
      );
      for (const line of lines) {
        for (const char of line.text) expect(SIMULATED_FONT[char], `${line.text}: ${char}`).toBeDefined();
        expect(simulatedTextWidth(line.text, line.px), line.text).toBeLessThanOrEqual(340); // inside the 10 px frame
        expect(line.y + 7 * line.px).toBeLessThanOrEqual(630);
      }
    }
    // The hazard frame and a text pixel of the title are where they should be.
    const rgb = renderSimulatedFrame(5, "native", HASH);
    const at = (x: number, y: number) => [...rgb.subarray((y * 360 + x) * 3, (y * 360 + x) * 3 + 3)];
    expect([[250, 196, 30], [24, 24, 24]]).toContainEqual(at(0, 0));
    expect([[250, 196, 30], [24, 24, 24]]).toContainEqual(at(359, 639));
    const title = simulatedVideoLines(5, "native", HASH)[0];
    const left = Math.round((360 - simulatedTextWidth(title.text, title.px)) / 2);
    // "S" starts "01111": its first font column is off (the band shows), the second is on (white).
    expect(at(left + 1, title.y + 1)).toEqual([16, 16, 20]);
    expect(at(left + title.px + 1, title.y + 1)).toEqual([255, 255, 255]);
  });

  it("converts colours to limited-range BT.601", () => {
    expect(rgbToYcbcr([0, 0, 0])).toEqual([16, 128, 128]);
    expect(rgbToYcbcr([255, 255, 255])).toEqual([235, 128, 128]);
    const [, cb, cr] = rgbToYcbcr([255, 0, 0]);
    expect(cr).toBe(240);
    expect(cb).toBeLessThan(128);
  });
});

// ------------------------------------------------------------------ the provider

describe("createSimulatedVideoProvider", () => {
  const request = (overrides: Partial<VideoSubmitRequest> = {}): VideoSubmitRequest => ({
    jobId: JOB_ID,
    prompt: PROMPT,
    firstFrameUrl: "http://127.0.0.1:54321/storage/v1/object/sign/media/k.png?token=t",
    durationSeconds: 5,
    audio: "native",
    ...overrides,
  });
  const signal = () => new AbortController().signal;

  it("is the simulator: its own name, free (estimate 1 µ$ to reserve, cost 0), 5 and 8 s, same-id resubmits allowed", () => {
    const video = createSimulatedVideoProvider();
    expect(video).toMatchObject({
      name: SIMULATED_VIDEO_PROVIDER_NAME,
      model: SIMULATED_VIDEO_MODEL,
      priceVersion: SIMULATED_VIDEO_PRICE_VERSION,
      supportsSameIdResubmit: true,
    });
    expect(SIMULATED_VIDEO_PROVIDER_NAME).toBe("simulated-video");
    expect([...video.durations]).toEqual([5, 8]);
    expect(video.estimateUsdMicros({ durationSeconds: 5, audio: "native" })).toBe(1);
    expect(video.estimateUsdMicros({ durationSeconds: 8, audio: "off" })).toBe(1);
    expect(() => video.estimateUsdMicros({ durationSeconds: 6, audio: "off" })).toThrow(RangeError);
    expect(video.cancel).toBeUndefined();
    expect(typeof video.downloadResult).toBe("function");
  });

  it("is stateless: the task id carries the job, the submit time, the clip settings and the prompt hash", async () => {
    let now = 1_760_000_000_000;
    const video = createSimulatedVideoProvider({ now: () => now });
    const { taskId } = await video.submit(request({ jobId: JOB_ID.toUpperCase(), durationSeconds: 8, audio: "off" }), signal());
    expect(taskId).toBe(`sim-${JOB_ID}-1760000000000-8o-${HASH}`);
    expect(taskId).toMatch(/^[A-Za-z0-9._:-]{1,128}$/); // a task id the callback route and the worker accept
    expect(parseSimulatedTaskId(taskId)).toEqual({ jobId: JOB_ID, submitMs: 1_760_000_000_000, durationSeconds: 8, audio: "off", hash: HASH });
    expect(simulatedTaskId(parseSimulatedTaskId(taskId)!)).toBe(taskId);

    // A fresh instance (a dev server reload) answers the same.
    const reloaded = createSimulatedVideoProvider({ now: () => now });
    await expect(reloaded.status(taskId, signal())).resolves.toEqual({ state: "processing" });
    now += SIMULATED_VIDEO_RENDER_MS - 1;
    await expect(reloaded.status(taskId, signal())).resolves.toEqual({ state: "processing" });
    now += 1;
    await expect(reloaded.status(taskId, signal())).resolves.toEqual({
      state: "completed",
      resultUrl: `${SIMULATED_RESULT_SCHEME}${taskId}`,
      usage: { costUsdMicros: 0 },
    });
  });

  it("serves a result that matches the job's duration and audio through downloadResult only", async () => {
    let now = 0;
    const video = createSimulatedVideoProvider({ now: () => now });
    for (const [durationSeconds, audio] of [
      [5, "native"],
      [8, "off"],
    ] as const) {
      const { taskId } = await video.submit(request({ durationSeconds, audio }), signal());
      await expect(video.downloadResult!(`${SIMULATED_RESULT_SCHEME}${taskId}`, signal())).rejects.toMatchObject({ code: "UNAVAILABLE" });
      now += SIMULATED_VIDEO_RENDER_MS;
      const status = await video.status(taskId, signal());
      if (status.state !== "completed") throw new Error("expected completed");
      const bytes = await video.downloadResult!(status.resultUrl, signal());
      expect(validateVideo(bytes, { maxBytes: MEDIA_LIMITS.maxClipBytes, expectedDurationMs: durationSeconds * 1000, toleranceMs: 0, requireAudio: audio === "native" })).toMatchObject({
        durationMs: durationSeconds * 1000,
        hasAudio: audio === "native",
      });
      expect(bytes).toEqual(renderSimulatedMp4(durationSeconds, audio, HASH));
    }
    for (const url of ["https://cdn.example/x.mp4", "simulated:nope", `simulated:sim-${JOB_ID}-0-6n-${HASH}`, `sim-${JOB_ID}-0-5n-${HASH}`]) {
      await expect(video.downloadResult!(url, signal()), url).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("finds nothing by job id (no task store): the worker's two misses lead to a same-id resubmit", async () => {
    const video = createSimulatedVideoProvider();
    await expect(video.findByJobId(JOB_ID, signal())).resolves.toBeNull();
    await expect(video.findByJobId("not-a-job", signal())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it.each([
    ["a job id that isn't a UUID", { jobId: "job-1" }],
    ["an empty prompt", { prompt: "  " }],
    ["a duration it doesn't make", { durationSeconds: 6 }],
    ["an audio mode it doesn't make", { audio: "original" as "off" }],
    ["a first frame that isn't a URL", { firstFrameUrl: "k.png" }],
  ])("refuses %s like the real adapter (INVALID_REQUEST)", async (_, overrides) => {
    const error = await createSimulatedVideoProvider()
      .submit(request(overrides), signal())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MediaProviderError);
    expect((error as MediaProviderError).code).toBe("INVALID_REQUEST");
  });

  it("answers NOT_FOUND for task ids it didn't make", async () => {
    const video = createSimulatedVideoProvider();
    for (const taskId of ["fake-task-1", `sim-${JOB_ID}-0`, `sim-${JOB_ID}-0-5x-${HASH}`, `sim-${JOB_ID}-0-5n-ABCDEF`]) {
      await expect(video.status(taskId, signal()), taskId).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("honours an aborted signal and never calls the network", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("no network in tests");
    });
    vi.stubGlobal("fetch", fetch);
    const aborted = new AbortController();
    aborted.abort();
    const video = createSimulatedVideoProvider({ now: () => 10_000 });
    for (const call of [
      () => video.submit(request(), aborted.signal),
      () => video.status(`sim-${JOB_ID}-0-5n-${HASH}`, aborted.signal),
      () => video.findByJobId(JOB_ID, aborted.signal),
      () => video.downloadResult!(`simulated:sim-${JOB_ID}-0-5n-${HASH}`, aborted.signal),
    ]) {
      await expect(call()).rejects.not.toBeInstanceOf(MediaProviderError);
    }
    const { taskId } = await video.submit(request(), signal());
    await video.status(taskId, signal());
    await video.downloadResult!(`simulated:sim-${JOB_ID}-0-5n-${HASH}`, signal());
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is created only by lib/media/config.ts (behind the development-only gate)", () => {
    const root = join(__dirname, "..");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return files(full);
        return /\.(ts|tsx)$/.test(name) ? [full] : [];
      });
    const callers = ["app", "lib", "components"]
      .flatMap((dir) => files(join(root, dir)))
      .filter((file) => /createSimulatedVideoProvider\(/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(root.length + 1));
    expect(callers.sort()).toEqual(["lib/media/config.ts", "lib/media/providers/simulated-video.ts"]);
  });
});
