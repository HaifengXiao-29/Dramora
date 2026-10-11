import "server-only";

/**
 * A minimal H.264 (ITU-T H.264 / ISO/IEC 14496-10) writer for the local
 * video simulator (simulated-video.ts): Constrained Baseline, CAVLC, one
 * slice per picture. It encodes exactly two kinds of picture:
 *
 *   - an IDR picture whose every macroblock is I_PCM (the samples are stored
 *     as they are: no prediction, transform or entropy coding to get wrong);
 *   - P pictures whose every macroblock is P_Skip (mb_skip_run =
 *     PicSizeInMbs): a copy of the previous picture, a few bytes each.
 *
 * Parameter sets: profile_idc 66 with constraint_set0/1 (Constrained
 * Baseline), pic_order_cnt_type 2 (output order = decoding order, every
 * picture a reference picture), one reference frame, frame cropping for
 * widths that aren't a multiple of 16, VUI timing (fixed frame rate) and
 * bitstream restrictions (no reordering, one frame of decoded-picture
 * buffering), deblocking off. Every NAL unit gets emulation prevention.
 *
 * Known deviation: an I_PCM IDR picture stores 384 bytes per macroblock, so
 * at 360×640 (920 macroblocks) the first access unit is about 355 KB — about
 * twice level 3.0's Annex A limit for access unit 0 (384 × max(PicSizeInMbs,
 * fR · MaxMBPS) ÷ MinCR = 384 × 920 ÷ 2 ≈ 176.6 KB), although the SPS says
 * level 3.0. AVFoundation decodes it; a decoder that enforces the limit may
 * not (the manual smoke test plays a take in Chrome, Firefox and Safari).
 *
 * Pure byte building, no I/O; never used for anything a provider returned.
 */

/** Writes bits most-significant first into a growing byte buffer. */
export class BitWriter {
  private buffer: Uint8Array;
  private length = 0;
  private current = 0;
  private bits = 0;

  constructor(capacity = 256) {
    this.buffer = new Uint8Array(Math.max(16, capacity));
  }

  private push(byte: number): void {
    if (this.length === this.buffer.length) {
      const grown = new Uint8Array(this.buffer.length * 2);
      grown.set(this.buffer);
      this.buffer = grown;
    }
    this.buffer[this.length++] = byte;
  }

  /** True when the next bit starts a new byte. */
  get aligned(): boolean {
    return this.bits === 0;
  }

  bit(value: number): this {
    this.current = (this.current << 1) | (value & 1);
    if (++this.bits === 8) {
      this.push(this.current);
      this.current = 0;
      this.bits = 0;
    }
    return this;
  }

  /** u(n): an unsigned value in `count` bits (count ≤ 32). */
  u(count: number, value: number): this {
    if (!Number.isInteger(count) || count < 0 || count > 32) throw new RangeError("h264: bit count out of range");
    if (!Number.isInteger(value) || value < 0 || (count < 32 && value >= 2 ** count) || value > 0xffff_ffff) {
      throw new RangeError("h264: value doesn't fit");
    }
    for (let i = count - 1; i >= 0; i--) this.bit(Math.floor(value / 2 ** i) & 1);
    return this;
  }

  /** ue(v): unsigned Exp-Golomb. */
  ue(value: number): this {
    if (!Number.isInteger(value) || value < 0 || value > 0xffff_fffe) throw new RangeError("h264: ue value out of range");
    const coded = value + 1;
    const size = Math.floor(Math.log2(coded)) + 1;
    return this.u(size - 1, 0).u(size, coded);
  }

  /** se(v): signed Exp-Golomb (k > 0 → 2k − 1, k ≤ 0 → −2k). */
  se(value: number): this {
    if (!Number.isInteger(value)) throw new RangeError("h264: se value must be an integer");
    return this.ue(value > 0 ? 2 * value - 1 : -2 * value);
  }

  /** Zero bits up to the next byte boundary (pcm_alignment_zero_bit). */
  alignZero(): this {
    while (this.bits !== 0) this.bit(0);
    return this;
  }

  /** rbsp_trailing_bits(): a one bit, then zero bits up to the byte boundary. */
  trailing(): this {
    return this.bit(1).alignZero();
  }

  /** Whole bytes (only at a byte boundary). */
  bytes(data: Uint8Array): this {
    if (!this.aligned) throw new Error("h264: bytes need a byte boundary");
    for (const byte of data) this.push(byte);
    return this;
  }

  /** The bytes written (must end on a byte boundary). */
  finish(): Uint8Array {
    if (!this.aligned) throw new Error("h264: the RBSP must end on a byte boundary");
    return this.buffer.slice(0, this.length);
  }
}

/**
 * Emulation prevention (7.4.1.1): inside a NAL unit, 0x000000…0x000003 must
 * never appear, so a 0x03 byte is inserted after every two zero bytes that
 * are followed by a byte ≤ 3.
 */
export function addEmulationPrevention(rbsp: Uint8Array): Uint8Array {
  const out = new Uint8Array(rbsp.length + Math.ceil(rbsp.length / 2) + 1);
  let length = 0;
  let zeros = 0;
  for (const byte of rbsp) {
    if (zeros >= 2 && byte <= 3) {
      out[length++] = 3;
      zeros = 0;
    }
    out[length++] = byte;
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  // An RBSP ending in a zero byte would need a trailing 0x03 too (ours end in rbsp_trailing_bits).
  if (zeros > 0) out[length++] = 3;
  return out.slice(0, length);
}

/** Removes emulation prevention bytes again (for tests and checks). */
export function removeEmulationPrevention(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(nal.length);
  let length = 0;
  let zeros = 0;
  for (const byte of nal) {
    if (zeros >= 2 && byte === 3) {
      zeros = 0;
      continue;
    }
    out[length++] = byte;
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return out.slice(0, length);
}

export const NAL_SLICE = 1;
export const NAL_IDR = 5;
export const NAL_SPS = 7;
export const NAL_PPS = 8;

/** A NAL unit (header byte + emulation-prevented RBSP), without a start code or length prefix. */
export function nalUnit(type: number, refIdc: number, rbsp: Uint8Array): Uint8Array {
  if (!Number.isInteger(type) || type < 1 || type > 31 || !Number.isInteger(refIdc) || refIdc < 0 || refIdc > 3) {
    throw new RangeError("h264: invalid NAL header");
  }
  const payload = addEmulationPrevention(rbsp);
  const out = new Uint8Array(1 + payload.length);
  out[0] = (refIdc << 5) | type;
  out.set(payload, 1);
  return out;
}

export const H264_PROFILE_BASELINE = 66;
/** constraint_set0_flag and constraint_set1_flag: Constrained Baseline. */
export const H264_CONSTRAINT_FLAGS = 0xc0;
/** Level 3.0: up to 1,620 macroblocks per frame and 40,500 per second (360×640 at 24 fps is 920 and 22,080). */
export const H264_LEVEL_IDC = 30;

/** frame_num has 8 bits (log2_max_frame_num_minus4 = 4): no wrap within a 15 s clip at 24 fps. */
const LOG2_MAX_FRAME_NUM = 8;

export type H264Stream = {
  /** Picture size in pixels (each 2..4096, even: 4:2:0 cropping works in pairs of samples). */
  width: number;
  height: number;
  /** Frames per second (integer; written as VUI timing). */
  fps: number;
};

/** Macroblock grid of a stream: the coded size is rounded up to whole 16×16 macroblocks. */
export function macroblocks(stream: H264Stream): { columns: number; rows: number; count: number } {
  const columns = Math.ceil(stream.width / 16);
  const rows = Math.ceil(stream.height / 16);
  return { columns, rows, count: columns * rows };
}

function checkStream(stream: H264Stream): void {
  const { width, height, fps } = stream;
  for (const side of [width, height]) {
    if (!Number.isInteger(side) || side < 16 || side > 4096 || side % 2 !== 0) throw new RangeError("h264: invalid picture size");
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) throw new RangeError("h264: invalid frame rate");
}

/** The sequence parameter set (NAL type 7) as an RBSP. */
export function spsRbsp(stream: H264Stream): Uint8Array {
  checkStream(stream);
  const { columns, rows } = macroblocks(stream);
  const cropRight = (columns * 16 - stream.width) / 2;
  const cropBottom = (rows * 16 - stream.height) / 2;
  const w = new BitWriter(32)
    .u(8, H264_PROFILE_BASELINE)
    .u(8, H264_CONSTRAINT_FLAGS)
    .u(8, H264_LEVEL_IDC)
    .ue(0) // seq_parameter_set_id
    .ue(LOG2_MAX_FRAME_NUM - 4) // log2_max_frame_num_minus4
    .ue(2) // pic_order_cnt_type: output order follows decoding order
    .ue(1) // max_num_ref_frames
    .u(1, 0) // gaps_in_frame_num_value_allowed_flag
    .ue(columns - 1) // pic_width_in_mbs_minus1
    .ue(rows - 1) // pic_height_in_map_units_minus1
    .u(1, 1) // frame_mbs_only_flag
    .u(1, 1); // direct_8x8_inference_flag
  const cropped = cropRight > 0 || cropBottom > 0;
  w.u(1, cropped ? 1 : 0); // frame_cropping_flag
  if (cropped) w.ue(0).ue(cropRight).ue(0).ue(cropBottom); // left, right, top, bottom (in pairs of luma samples)
  w.u(1, 1); // vui_parameters_present_flag
  w.u(1, 0) // aspect_ratio_info_present_flag (square samples)
    .u(1, 0) // overscan_info_present_flag
    .u(1, 0) // video_signal_type_present_flag (limited-range BT.601 by default)
    .u(1, 0) // chroma_loc_info_present_flag
    .u(1, 1) // timing_info_present_flag
    .u(32, 1) // num_units_in_tick
    .u(32, stream.fps * 2) // time_scale (a frame is two ticks)
    .u(1, 1) // fixed_frame_rate_flag
    .u(1, 0) // nal_hrd_parameters_present_flag
    .u(1, 0) // vcl_hrd_parameters_present_flag
    .u(1, 0) // pic_struct_present_flag
    .u(1, 1) // bitstream_restriction_flag
    .u(1, 1) // motion_vectors_over_pic_boundaries_flag
    .ue(0) // max_bytes_per_pic_denom (no limit indicated)
    .ue(0) // max_bits_per_mb_denom (no limit indicated)
    .ue(10) // log2_max_mv_length_horizontal
    .ue(10) // log2_max_mv_length_vertical
    .ue(0) // max_num_reorder_frames
    .ue(1); // max_dec_frame_buffering
  return w.trailing().finish();
}

/** The picture parameter set (NAL type 8) as an RBSP. */
export function ppsRbsp(): Uint8Array {
  return new BitWriter(16)
    .ue(0) // pic_parameter_set_id
    .ue(0) // seq_parameter_set_id
    .u(1, 0) // entropy_coding_mode_flag: CAVLC
    .u(1, 0) // bottom_field_pic_order_in_frame_present_flag
    .ue(0) // num_slice_groups_minus1
    .ue(0) // num_ref_idx_l0_default_active_minus1
    .ue(0) // num_ref_idx_l1_default_active_minus1
    .u(1, 0) // weighted_pred_flag
    .u(2, 0) // weighted_bipred_idc
    .se(0) // pic_init_qp_minus26
    .se(0) // pic_init_qs_minus26
    .se(0) // chroma_qp_index_offset
    .u(1, 1) // deblocking_filter_control_present_flag
    .u(1, 0) // constrained_intra_pred_flag
    .u(1, 0) // redundant_pic_cnt_present_flag
    .trailing()
    .finish();
}

/** One picture's samples in 4:2:0: Y is columns·16 × rows·16, Cb and Cr half that in each direction. */
export type YuvPicture = { y: Uint8Array; cb: Uint8Array; cr: Uint8Array };

/** I_PCM samples: 8-bit, kept inside the nominal video range (no 0 bytes inside the macroblock data). */
const LUMA_RANGE: readonly [number, number] = [16, 235];
const CHROMA_RANGE: readonly [number, number] = [16, 240];
const clamp = (value: number, [low, high]: readonly [number, number]) => Math.min(high, Math.max(low, value));

const I_PCM_MB_TYPE = 25;
const SLICE_TYPE_P_ALL = 5;
const SLICE_TYPE_I_ALL = 7;
const DEBLOCKING_OFF = 1;

/** The IDR picture (NAL type 5) as an RBSP: every macroblock I_PCM. */
export function idrRbsp(stream: H264Stream, picture: YuvPicture): Uint8Array {
  checkStream(stream);
  const { columns, rows, count } = macroblocks(stream);
  const lumaStride = columns * 16;
  const chromaStride = columns * 8;
  if (picture.y.length !== lumaStride * rows * 16 || picture.cb.length !== chromaStride * rows * 8 || picture.cr.length !== picture.cb.length) {
    throw new RangeError("h264: picture planes don't match the macroblock grid");
  }
  const w = new BitWriter(count * 390 + 64)
    .ue(0) // first_mb_in_slice
    .ue(SLICE_TYPE_I_ALL)
    .ue(0) // pic_parameter_set_id
    .u(LOG2_MAX_FRAME_NUM, 0) // frame_num
    .ue(0) // idr_pic_id
    .u(1, 0) // no_output_of_prior_pics_flag
    .u(1, 0) // long_term_reference_flag
    .se(0) // slice_qp_delta
    .ue(DEBLOCKING_OFF); // disable_deblocking_filter_idc
  const luma = new Uint8Array(256);
  const chroma = new Uint8Array(64);
  for (let mb = 0; mb < count; mb++) {
    const mbX = mb % columns;
    const mbY = Math.floor(mb / columns);
    w.ue(I_PCM_MB_TYPE).alignZero();
    for (let i = 0; i < 256; i++) {
      luma[i] = clamp(picture.y[(mbY * 16 + (i >> 4)) * lumaStride + mbX * 16 + (i & 15)], LUMA_RANGE);
    }
    w.bytes(luma);
    for (const plane of [picture.cb, picture.cr]) {
      for (let i = 0; i < 64; i++) chroma[i] = clamp(plane[(mbY * 8 + (i >> 3)) * chromaStride + mbX * 8 + (i & 7)], CHROMA_RANGE);
      w.bytes(chroma);
    }
  }
  return w.trailing().finish();
}

/** A P picture (NAL type 1) as an RBSP: every macroblock P_Skip (a copy of the previous picture). */
export function skipRbsp(stream: H264Stream, frameNum: number): Uint8Array {
  checkStream(stream);
  if (!Number.isInteger(frameNum) || frameNum < 1) throw new RangeError("h264: invalid frame_num");
  const { count } = macroblocks(stream);
  return new BitWriter(16)
    .ue(0) // first_mb_in_slice
    .ue(SLICE_TYPE_P_ALL)
    .ue(0) // pic_parameter_set_id
    .u(LOG2_MAX_FRAME_NUM, frameNum % 2 ** LOG2_MAX_FRAME_NUM) // frame_num
    .u(1, 0) // num_ref_idx_active_override_flag
    .u(1, 0) // ref_pic_list_modification_flag_l0
    .u(1, 0) // adaptive_ref_pic_marking_mode_flag (sliding window)
    .se(0) // slice_qp_delta
    .ue(DEBLOCKING_OFF) // disable_deblocking_filter_idc
    .ue(count) // mb_skip_run: the whole picture
    .trailing()
    .finish();
}

/** A NAL unit with a 4-byte big-endian length in front (an MP4 'avc1' sample with lengthSizeMinusOne = 3). */
export function lengthPrefixed(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + nal.length);
  new DataView(out.buffer).setUint32(0, nal.length);
  out.set(nal, 4);
  return out;
}

export type H264Clip = {
  sps: Uint8Array;
  pps: Uint8Array;
  /** One length-prefixed sample per frame: the IDR first, then P_Skip pictures. */
  samples: Uint8Array[];
};

/** A clip of `frames` frames showing `picture`: one I_PCM IDR picture, then P_Skip pictures. */
export function encodeStillClip(stream: H264Stream, picture: YuvPicture, frames: number): H264Clip {
  if (!Number.isInteger(frames) || frames < 1 || frames > 3_600) throw new RangeError("h264: invalid frame count");
  const samples = [lengthPrefixed(nalUnit(NAL_IDR, 3, idrRbsp(stream, picture)))];
  for (let frame = 1; frame < frames; frame++) samples.push(lengthPrefixed(nalUnit(NAL_SLICE, 2, skipRbsp(stream, frame))));
  return { sps: nalUnit(NAL_SPS, 3, spsRbsp(stream)), pps: nalUnit(NAL_PPS, 3, ppsRbsp()), samples };
}
