import "server-only";

import { createHash } from "node:crypto";

import { VIDEO_DURATIONS } from "@/lib/config/media";
import { encodeStillClip, macroblocks, H264_CONSTRAINT_FLAGS, H264_LEVEL_IDC, H264_PROFILE_BASELINE, type YuvPicture } from "@/lib/media/providers/h264";
import { muxMp4 } from "@/lib/media/providers/mp4";
import { SIMULATED_FONT, simulatedTextWidth } from "@/lib/media/providers/simulated-image";
import {
  MediaProviderError,
  SIMULATED_RESULT_SCHEME,
  type VideoAudio,
  type VideoProvider,
  type VideoSubmitRequest,
  type VideoTaskStatus,
} from "@/lib/media/providers/types";

/** The result URL scheme only this provider's downloadResult serves (defined with the interface, for the worker). */
export { SIMULATED_RESULT_SCHEME };

/**
 * Local-development video simulator (M11 P1.3, under the same development-only
 * gate as the image simulator: MEDIA_DEV_SIMULATED=true AND
 * NODE_ENV=development AND VERCEL_ENV unset AND a loopback Supabase URL —
 * lib/media/config.ts). It lets the clip flow — charge, worker, polling,
 * validation, storage, preview, takes — run on a developer's machine without
 * a provider: no network call, no cost.
 *
 * Stateless (a dev server reload loses memory between the submit and the
 * download): everything the result depends on is in the task id,
 *   sim-<jobId>-<submitMs>-<seconds><n|o>-<6 hex of the prompt's SHA-256>
 * (n = native audio, o = off). `status` reports "processing" for
 * SIMULATED_VIDEO_RENDER_MS after the submit, then "completed" with the
 * result URL "simulated:<taskId>", which the worker downloads through
 * `downloadResult` (only for that scheme; https results always go through
 * the host allow-list). A lookup by job id finds nothing (there is no task
 * store to look in), so a submit whose answer was lost is resubmitted with
 * the same id after the worker's two lookups — which the simulator supports.
 *
 * Every clip is a REAL, browser-playable MP4: H.264 Constrained Baseline
 * 360×640 at 24 fps, exactly the requested 5 or 8 seconds — one IDR picture
 * of I_PCM macroblocks (a hazard-striped frame saying SIMULATED, "LOCAL DEV
 * ONLY", "NO PROVIDER CALLED", the duration and audio mode, in colours
 * derived from the prompt's hash), then P_Skip pictures (lib/media/providers/
 * h264.ts, mp4.ts) — plus, for native audio, a silent AAC-LC 48 kHz mono
 * track. It can't be mistaken for a generated clip.
 */

export const SIMULATED_VIDEO_PROVIDER_NAME = "simulated-video";
export const SIMULATED_VIDEO_MODEL = "simulated";
export const SIMULATED_VIDEO_PRICE_VERSION = "simulated-2026-10";
/** How long a simulated task reports "processing" before it completes. */
export const SIMULATED_VIDEO_RENDER_MS = 4_000;

export const SIMULATED_VIDEO_WIDTH = 360;
export const SIMULATED_VIDEO_HEIGHT = 640;
export const SIMULATED_VIDEO_FPS = 24;
/** Video media timescale: 512 ticks per frame at 24 fps. */
const VIDEO_TIMESCALE = 12_288;
const MOVIE_TIMESCALE = 1_000;

/** Silent AAC-LC, 48 kHz, mono. */
export const SIMULATED_AUDIO_SAMPLE_RATE = 48_000;
const AAC_SAMPLES_PER_FRAME = 1_024;
/** AudioSpecificConfig: object type 2 (AAC LC), sampling frequency index 3 (48 kHz), channel configuration 1. */
export const SIMULATED_AAC_CONFIG = Uint8Array.of(0x11, 0x88);
/**
 * One raw AAC-LC frame of silence: a single channel element (tag 0), global
 * gain 160, a long window with max_sfb 0 (no spectral data), then ID_END.
 */
export const SIMULATED_AAC_SILENT_FRAME = Uint8Array.of(0x01, 0x40, 0x20, 0x07);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_ID = /^sim-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(\d{1,15})-(\d{1,2})([no])-([0-9a-f]{6})$/;

/** What a simulated task's id says. */
export type SimulatedTask = { jobId: string; submitMs: number; durationSeconds: number; audio: VideoAudio; hash: string };

/** The task id for a submit (see the header). */
export function simulatedTaskId(task: SimulatedTask): string {
  return `sim-${task.jobId}-${task.submitMs}-${task.durationSeconds}${task.audio === "native" ? "n" : "o"}-${task.hash}`;
}

/** A simulated task id read back, or null when it isn't one (or names a duration the simulator doesn't make). */
export function parseSimulatedTaskId(taskId: string): SimulatedTask | null {
  const match = typeof taskId === "string" ? TASK_ID.exec(taskId) : null;
  if (!match) return null;
  const submitMs = Number(match[2]);
  const durationSeconds = Number(match[3]);
  if (!Number.isSafeInteger(submitMs) || !(VIDEO_DURATIONS as readonly number[]).includes(durationSeconds)) return null;
  return { jobId: match[1], submitMs, durationSeconds, audio: match[4] === "n" ? "native" : "off", hash: match[5] };
}

/** The first six hex digits of the prompt's SHA-256 (the frame's colours come from them). */
export function simulatedPromptHash(prompt: string): string {
  return createHash("sha256").update(prompt, "utf8").digest("hex").slice(0, 6);
}

// ------------------------------------------------------------------ the frame

type Rgb = readonly [number, number, number];

function hsl(h: number, s: number, l: number): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [r, g, b].map((v) => Math.round((v + m) * 255)) as unknown as Rgb;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as unknown as Rgb;
}

/** BT.601 limited-range Y′CbCr of an sRGB colour (the decoder's default without VUI colour information). */
export function rgbToYcbcr([r, g, b]: Rgb): [number, number, number] {
  return [
    ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16,
    ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128,
    ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128,
  ];
}

const WHITE: Rgb = [255, 255, 255];
const BAND: Rgb = [16, 16, 20];
const SUBTEXT: Rgb = [255, 214, 92];
const HAZARD: Rgb = [250, 196, 30];
const HAZARD_DARK: Rgb = [24, 24, 24];

/** One centred line of 5×7 text: top edge at `y`, each font pixel `px` × `px`. */
type TextLine = { text: string; y: number; px: number; color: Rgb };

/** The lines on the frame (the duration line depends on the clip). */
export function simulatedVideoLines(durationSeconds: number, audio: VideoAudio, hash: string): TextLine[] {
  return [
    { text: "SIMULATED", y: 44, px: 6, color: WHITE },
    { text: "LOCAL DEV ONLY", y: 128, px: 3, color: SUBTEXT },
    { text: "NO PROVIDER CALLED", y: 160, px: 2, color: SUBTEXT },
    { text: "VIDEO CLIP", y: 300, px: 4, color: WHITE },
    { text: `${durationSeconds} SECONDS`, y: 352, px: 3, color: WHITE },
    { text: audio === "native" ? "SILENT AUDIO" : "NO AUDIO", y: 390, px: 3, color: WHITE },
    { text: "SIMULATED", y: 556, px: 4, color: WHITE },
    { text: `#${hash.toUpperCase()}`, y: 596, px: 3, color: SUBTEXT },
  ];
}

/** The frame as RGB (width × height × 3), from the clip's settings and prompt hash only. */
export function renderSimulatedFrame(durationSeconds: number, audio: VideoAudio, hash: string): Uint8Array {
  const width = SIMULATED_VIDEO_WIDTH;
  const height = SIMULATED_VIDEO_HEIGHT;
  const rgb = new Uint8Array(width * height * 3);
  const set = (x: number, y: number, color: Rgb) => rgb.set(color, (y * width + x) * 3);
  const fill = (x0: number, y0: number, x1: number, y1: number, color: Rgb) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) set(x, y, color);
  };

  const bytes = [0, 2, 4].map((i) => parseInt(hash.slice(i, i + 2), 16));
  const hue = (bytes[0] / 255) * 360;
  const top = hsl(hue, 0.55, 0.45);
  const bottom = hsl(hue + 40 + (bytes[1] / 255) * 140, 0.55, 0.2);
  const stripe = 16 + (bytes[2] % 24);
  for (let y = 0; y < height; y++) {
    const base = mix(top, bottom, y / (height - 1));
    const light = mix(base, WHITE, 0.15);
    for (let x = 0; x < width; x++) set(x, y, (x + y) % (2 * stripe) < stripe / 2 ? light : base);
  }

  // A "play" triangle between the labels, in the prompt's colour.
  const swatch = hsl(hue + 180, 0.5, 0.65);
  for (let y = 430; y < 530; y++) {
    const half = Math.round(((y < 480 ? y - 430 : 530 - y) / 50) * 70);
    fill(150, y, 150 + half, y + 1, swatch);
  }

  fill(0, 36, width, 104, BAND);
  fill(0, 118, width, 184, BAND);
  fill(0, 288, width, 420, BAND);
  fill(0, 546, width, 626, BAND);
  for (const line of simulatedVideoLines(durationSeconds, audio, hash)) {
    const left = Math.round((width - simulatedTextWidth(line.text, line.px)) / 2);
    [...line.text].forEach((char, index) => {
      const glyph = SIMULATED_FONT[char] ?? SIMULATED_FONT[" "];
      const x = left + index * 6 * line.px;
      glyph.forEach((row, r) => {
        for (let c = 0; c < row.length; c++) {
          if (row[c] === "1") fill(x + c * line.px, line.y + r * line.px, x + (c + 1) * line.px, line.y + (r + 1) * line.px, line.color);
        }
      });
    });
  }

  // A hazard-striped frame around everything.
  const frame = 10;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= frame && x < width - frame && y >= frame && y < height - frame) continue;
      set(x, y, Math.floor((x + y) / 14) % 2 === 0 ? HAZARD : HAZARD_DARK);
    }
  }
  return rgb;
}

/** RGB → the 4:2:0 planes of the macroblock grid (the cropped-off columns repeat the last pixel column). */
function toYuv(rgb: Uint8Array): YuvPicture {
  const stream = { width: SIMULATED_VIDEO_WIDTH, height: SIMULATED_VIDEO_HEIGHT, fps: SIMULATED_VIDEO_FPS };
  const { columns, rows } = macroblocks(stream);
  const lumaWidth = columns * 16;
  const lumaHeight = rows * 16;
  const y = new Uint8Array(lumaWidth * lumaHeight);
  const cbFull = new Float64Array(lumaWidth * lumaHeight);
  const crFull = new Float64Array(lumaWidth * lumaHeight);
  for (let row = 0; row < lumaHeight; row++) {
    const sy = Math.min(row, SIMULATED_VIDEO_HEIGHT - 1);
    for (let column = 0; column < lumaWidth; column++) {
      const sx = Math.min(column, SIMULATED_VIDEO_WIDTH - 1);
      const offset = (sy * SIMULATED_VIDEO_WIDTH + sx) * 3;
      const [luma, cb, cr] = rgbToYcbcr([rgb[offset], rgb[offset + 1], rgb[offset + 2]]);
      y[row * lumaWidth + column] = luma;
      cbFull[row * lumaWidth + column] = cb;
      crFull[row * lumaWidth + column] = cr;
    }
  }
  const chromaWidth = lumaWidth / 2;
  const cb = new Uint8Array(chromaWidth * (lumaHeight / 2));
  const cr = new Uint8Array(cb.length);
  for (let row = 0; row < lumaHeight / 2; row++) {
    for (let column = 0; column < chromaWidth; column++) {
      const at = (dy: number, dx: number) => (2 * row + dy) * lumaWidth + 2 * column + dx;
      const average = (plane: Float64Array) => Math.round((plane[at(0, 0)] + plane[at(0, 1)] + plane[at(1, 0)] + plane[at(1, 1)]) / 4);
      cb[row * chromaWidth + column] = average(cbFull);
      cr[row * chromaWidth + column] = average(crFull);
    }
  }
  return { y, cb, cr };
}

/** The simulated clip: an MP4 of exactly `durationSeconds` (24 fps), with a silent AAC track for native audio. */
export function renderSimulatedMp4(durationSeconds: number, audio: VideoAudio, hash: string): Uint8Array {
  if (!(VIDEO_DURATIONS as readonly number[]).includes(durationSeconds)) throw new RangeError("simulated video: unsupported duration");
  if (audio !== "native" && audio !== "off") throw new RangeError("simulated video: unsupported audio mode");
  if (!/^[0-9a-f]{6}$/.test(hash)) throw new RangeError("simulated video: invalid hash");
  const stream = { width: SIMULATED_VIDEO_WIDTH, height: SIMULATED_VIDEO_HEIGHT, fps: SIMULATED_VIDEO_FPS };
  const frames = durationSeconds * SIMULATED_VIDEO_FPS;
  const clip = encodeStillClip(stream, toYuv(renderSimulatedFrame(durationSeconds, audio, hash)), frames);
  // Whole AAC frames that fit in the clip (the audio ends at most one frame, 21 ms, before the video).
  const audioFrames = Math.floor((durationSeconds * SIMULATED_AUDIO_SAMPLE_RATE) / AAC_SAMPLES_PER_FRAME);
  return muxMp4({
    movieTimescale: MOVIE_TIMESCALE,
    video: {
      width: SIMULATED_VIDEO_WIDTH,
      height: SIMULATED_VIDEO_HEIGHT,
      timescale: VIDEO_TIMESCALE,
      sampleDuration: VIDEO_TIMESCALE / SIMULATED_VIDEO_FPS,
      profile: H264_PROFILE_BASELINE,
      compatibility: H264_CONSTRAINT_FLAGS,
      level: H264_LEVEL_IDC,
      sps: clip.sps,
      pps: clip.pps,
      samples: clip.samples,
    },
    ...(audio === "native"
      ? {
          audio: {
            sampleRate: SIMULATED_AUDIO_SAMPLE_RATE,
            channels: 1,
            audioSpecificConfig: SIMULATED_AAC_CONFIG,
            samplesPerFrame: AAC_SAMPLES_PER_FRAME,
            frames: Array.from({ length: audioFrames }, () => SIMULATED_AAC_SILENT_FRAME),
            bitrate: Math.ceil((SIMULATED_AAC_SILENT_FRAME.length * 8 * SIMULATED_AUDIO_SAMPLE_RATE) / AAC_SAMPLES_PER_FRAME),
          },
        }
      : {}),
  });
}

// ------------------------------------------------------------------ the provider

function invalid(): MediaProviderError {
  return new MediaProviderError("INVALID_REQUEST");
}

/** Lets a pending abort land before the (synchronous) rendering starts. */
function nextTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The local video simulator behind the VideoProvider interface (see the header for when it is wired in). */
export function createSimulatedVideoProvider(options: { now?: () => number } = {}): VideoProvider {
  const now = options.now ?? Date.now;

  function statusOf(task: SimulatedTask, taskId: string): VideoTaskStatus {
    if (now() - task.submitMs < SIMULATED_VIDEO_RENDER_MS) return { state: "processing" };
    return { state: "completed", resultUrl: `${SIMULATED_RESULT_SCHEME}${taskId}`, usage: { costUsdMicros: 0 } };
  }

  return {
    name: SIMULATED_VIDEO_PROVIDER_NAME,
    model: SIMULATED_VIDEO_MODEL,
    durations: VIDEO_DURATIONS,
    priceVersion: SIMULATED_VIDEO_PRICE_VERSION,
    // The task lives only in its id, so a resubmit with the same job id is always safe.
    supportsSameIdResubmit: true,

    // Must be > 0: a job's estimate is reserved against the spending caps before the charge.
    estimateUsdMicros({ durationSeconds, audio }) {
      if (!(VIDEO_DURATIONS as readonly number[]).includes(durationSeconds)) throw new RangeError("simulated video: unsupported duration");
      if (audio !== "native" && audio !== "off") throw new RangeError("simulated video: unsupported audio mode");
      return 1;
    },

    async submit(request: VideoSubmitRequest, signal: AbortSignal) {
      signal.throwIfAborted();
      // The same cheap checks as the real adapter, so local runs refuse what production would.
      if (typeof request.jobId !== "string" || !UUID.test(request.jobId)) throw invalid();
      if (typeof request.prompt !== "string" || request.prompt.trim() === "") throw invalid();
      if (!(VIDEO_DURATIONS as readonly number[]).includes(request.durationSeconds)) throw invalid();
      if (request.audio !== "native" && request.audio !== "off") throw invalid();
      try {
        // Never fetched (no network): it only has to be a URL, as the real adapter requires.
        new URL(request.firstFrameUrl);
      } catch {
        throw invalid();
      }
      const taskId = simulatedTaskId({
        jobId: request.jobId.toLowerCase(),
        submitMs: Math.max(0, Math.floor(now())),
        durationSeconds: request.durationSeconds,
        audio: request.audio,
        hash: simulatedPromptHash(request.prompt),
      });
      return { taskId };
    },

    async status(taskId: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const task = parseSimulatedTaskId(taskId);
      if (!task) throw new MediaProviderError("NOT_FOUND");
      return statusOf(task, taskId);
    },

    async findByJobId(jobId: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (typeof jobId !== "string" || !UUID.test(jobId)) throw invalid();
      // No task store: the worker's two lookups find nothing, and it resubmits with the same id.
      return null;
    },

    async downloadResult(resultUrl: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const task = typeof resultUrl === "string" && resultUrl.startsWith(SIMULATED_RESULT_SCHEME)
        ? parseSimulatedTaskId(resultUrl.slice(SIMULATED_RESULT_SCHEME.length))
        : null;
      if (!task) throw new MediaProviderError("NOT_FOUND");
      if (now() - task.submitMs < SIMULATED_VIDEO_RENDER_MS) throw new MediaProviderError("UNAVAILABLE");
      await nextTick();
      signal.throwIfAborted();
      return renderSimulatedMp4(task.durationSeconds, task.audio, task.hash);
    },
  };
}
