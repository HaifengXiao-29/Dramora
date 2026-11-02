import "server-only";

import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

import { MEDIA_LIMITS, MEDIA_MIME } from "@/lib/config/media";
import {
  MediaProviderError,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProvider,
  type ImageSize,
} from "@/lib/media/providers/types";

/**
 * Local-development image simulator (M11 P1.2; the Product Owner's
 * 2026-10-11 amendment of D-1). It lets the whole flow — charge, worker,
 * validation, storage, approval — run on a developer's machine without a
 * provider: no network call, no cost. lib/media/config.ts wires it in only
 * when MEDIA_DEV_SIMULATED=true AND NODE_ENV=development AND VERCEL_ENV is
 * unset AND the Supabase URL is loopback; never in a build or a deployment.
 *
 * Every image is a real, decodable PNG of the exact 9:16 size (768×1376 for
 * 1K, 1536×2752 for 2K) that says SIMULATED in large letters on a hazard-
 * striped frame, with a silhouette and colours derived from a hash of the
 * prompt, so different characters look different and the same prompt gives
 * the same image. It can't be mistaken for a generated picture.
 */

export const SIMULATED_IMAGE_PROVIDER_NAME = "simulated-image";
export const SIMULATED_IMAGE_MODEL = "simulated";
export const SIMULATED_IMAGE_PRICE_VERSION = "simulated-2026-10";

/** Layout of the 1K canvas (2K doubles every coordinate). */
const BASE_WIDTH = 768;
const BASE_HEIGHT = 1376;

/** Pixel size per image size (the provider's 9:16 sizes, IMAGE_SIZES_9X16). */
export const SIMULATED_IMAGE_DIMENSIONS: Readonly<Record<ImageSize, readonly [number, number]>> = Object.freeze({
  "1K": [BASE_WIDTH, BASE_HEIGHT] as const,
  "2K": [2 * BASE_WIDTH, 2 * BASE_HEIGHT] as const,
});

/** A 5×7 bitmap font: one string of five bits per row; unknown characters draw as blanks. */
export const SIMULATED_FONT: Readonly<Record<string, readonly string[]>> = Object.freeze({
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
});

const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;
/** One blank column between characters. */
const GLYPH_ADVANCE = GLYPH_WIDTH + 1;

/** Palette indices (colour type 3: one byte per pixel). */
const GRADIENT_STEPS = 64;
const LIGHT = GRADIENT_STEPS; // 64…127: the gradient, lighter (the background pattern)
export const SIMULATED_COLORS = {
  band: 2 * GRADIENT_STEPS,
  text: 2 * GRADIENT_STEPS + 1,
  subtext: 2 * GRADIENT_STEPS + 2,
  figure: 2 * GRADIENT_STEPS + 3,
  figureShade: 2 * GRADIENT_STEPS + 4,
  hazard: 2 * GRADIENT_STEPS + 5,
  hazardDark: 2 * GRADIENT_STEPS + 6,
} as const;
const PALETTE_SIZE = 2 * GRADIENT_STEPS + 7;

/** One line of text on the 1K canvas: centred, top edge at `y`, each font pixel `px` × `px`. */
export type SimulatedTextLine = { text: string; y: number; px: number; color: number };

/** The fixed labels (the hash line is added per image). */
export const SIMULATED_LABELS = {
  title: { text: "SIMULATED", y: 88, px: 12, color: SIMULATED_COLORS.text },
  scope: { text: "LOCAL DEV ONLY", y: 226, px: 5, color: SIMULATED_COLORS.subtext },
  provider: { text: "NO PROVIDER CALLED", y: 274, px: 4, color: SIMULATED_COLORS.subtext },
  footer: { text: "SIMULATED", y: 1214, px: 8, color: SIMULATED_COLORS.text },
} as const satisfies Record<string, SimulatedTextLine>;

const HASH_LINE_Y = 1286;
const HASH_LINE_PX = 5;
const FRAME = 20;
const TOP_BAND: readonly [number, number] = [60, 204];
const SUB_BAND: readonly [number, number] = [210, 314];
const BOTTOM_BAND: readonly [number, number] = [1196, 1340];

/** Text width in 1K pixels. */
export function simulatedTextWidth(text: string, px: number): number {
  return text.length === 0 ? 0 : (text.length * GLYPH_ADVANCE - 1) * px;
}

/** The hash line printed at the bottom: "#" and the first six hex digits of the prompt's SHA-256. */
export function simulatedHashLine(prompt: string): SimulatedTextLine {
  const hex = createHash("sha256").update(prompt, "utf8").digest("hex").slice(0, 6).toUpperCase();
  return { text: `#${hex}`, y: HASH_LINE_Y, px: HASH_LINE_PX, color: SIMULATED_COLORS.subtext };
}

/** HSL (h in degrees, s and l in 0…1) → RGB bytes. */
function hsl(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [r, g, b].map((v) => Math.round((v + m) * 255)) as [number, number, number];
}

function mix(a: readonly number[], b: readonly number[], t: number): [number, number, number] {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as [number, number, number];
}

/** What the prompt's hash decides: colours, background pattern and the figure's proportions. */
export type SimulatedLook = {
  palette: Uint8Array;
  pattern: "stripes" | "dots" | "checks";
  patternSize: number;
  headRadius: number;
  shoulderWidth: number;
  hemWidth: number;
  hairHeight: number;
};

/** Deterministic look for a prompt (bytes of its SHA-256 → ranges). */
export function simulatedLook(prompt: string): SimulatedLook {
  const h = createHash("sha256").update(prompt, "utf8").digest();
  const range = (byte: number, min: number, max: number) => min + Math.round((h[byte] / 255) * (max - min));
  const hueTop = (h[0] / 255) * 360;
  const hueBottom = hueTop + 40 + (h[1] / 255) * 140;
  const top = hsl(hueTop, 0.45 + (h[2] / 255) * 0.2, 0.42 + (h[3] / 255) * 0.1);
  const bottom = hsl(hueBottom, 0.45 + (h[4] / 255) * 0.2, 0.18 + (h[5] / 255) * 0.1);
  const white: [number, number, number] = [255, 255, 255];

  const palette = new Uint8Array(PALETTE_SIZE * 3);
  const put = (index: number, rgb: readonly number[]) => palette.set(rgb, index * 3);
  for (let i = 0; i < GRADIENT_STEPS; i++) {
    const base = mix(top, bottom, i / (GRADIENT_STEPS - 1));
    put(i, base);
    put(LIGHT + i, mix(base, white, 0.18));
  }
  const figureHue = hueTop + 150 + (h[6] / 255) * 60;
  put(SIMULATED_COLORS.band, [16, 16, 20]);
  put(SIMULATED_COLORS.text, white);
  put(SIMULATED_COLORS.subtext, [255, 214, 92]);
  put(SIMULATED_COLORS.figure, hsl(figureHue, 0.35, 0.62));
  put(SIMULATED_COLORS.figureShade, hsl(figureHue, 0.4, 0.3));
  put(SIMULATED_COLORS.hazard, [250, 196, 30]);
  put(SIMULATED_COLORS.hazardDark, [24, 24, 24]);

  const patterns = ["stripes", "dots", "checks"] as const;
  return {
    palette,
    pattern: patterns[h[7] % patterns.length],
    patternSize: range(8, 40, 96),
    headRadius: range(9, 72, 116),
    shoulderWidth: range(10, 250, 430),
    hemWidth: range(11, 200, 520),
    hairHeight: range(12, 20, 90),
  };
}

/** A canvas of palette indices stored as PNG scanlines (filter byte 0 in front of each row). */
class Canvas {
  readonly raw: Uint8Array;
  private readonly stride: number;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.stride = width + 1;
    this.raw = new Uint8Array(this.stride * height);
  }

  /** Fills [x0, x1) × [y0, y1), clipped to the canvas. */
  fill(x0: number, y0: number, x1: number, y1: number, color: number): void {
    const left = Math.max(0, Math.floor(x0));
    const right = Math.min(this.width, Math.ceil(x1));
    const top = Math.max(0, Math.floor(y0));
    const bottom = Math.min(this.height, Math.ceil(y1));
    if (left >= right) return;
    for (let y = top; y < bottom; y++) {
      const row = y * this.stride + 1;
      this.raw.fill(color, row + left, row + right);
    }
  }

  set(x: number, y: number, color: number): void {
    this.raw[y * this.stride + 1 + x] = color;
  }
}

function drawText(canvas: Canvas, line: SimulatedTextLine, scale: number): void {
  const px = line.px * scale;
  const left = Math.round((canvas.width - simulatedTextWidth(line.text, line.px) * scale) / 2);
  const top = line.y * scale;
  [...line.text].forEach((char, index) => {
    const glyph = SIMULATED_FONT[char] ?? SIMULATED_FONT[" "];
    const x = left + index * GLYPH_ADVANCE * px;
    for (let row = 0; row < GLYPH_HEIGHT; row++) {
      for (let column = 0; column < GLYPH_WIDTH; column++) {
        if (glyph[row][column] === "1") canvas.fill(x + column * px, top + row * px, x + (column + 1) * px, top + (row + 1) * px, line.color);
      }
    }
  });
}

/** A filled disc (only the rows inside [yMin, yMax)). */
function drawDisc(canvas: Canvas, cx: number, cy: number, r: number, color: number, yMin = -Infinity, yMax = Infinity): void {
  for (let y = Math.max(Math.ceil(cy - r), yMin); y < Math.min(Math.floor(cy + r) + 1, yMax); y++) {
    const dx = Math.sqrt(Math.max(0, r * r - (y - cy) * (y - cy)));
    canvas.fill(cx - dx, y, cx + dx, y + 1, color);
  }
}

function render(prompt: string, size: ImageSize, look: SimulatedLook): Canvas {
  const [width, height] = SIMULATED_IMAGE_DIMENSIONS[size];
  const s = width / BASE_WIDTH;
  const canvas = new Canvas(width, height);

  // Background: a vertical gradient with a lighter pattern on it.
  const cell = look.patternSize * s;
  for (let y = 0; y < height; y++) {
    const shade = Math.min(GRADIENT_STEPS - 1, Math.floor((y / height) * GRADIENT_STEPS));
    canvas.fill(0, y, width, y + 1, shade);
    for (let x = 0; x < width; x++) {
      let on: boolean;
      if (look.pattern === "stripes") on = (x + y) % cell < cell / 4;
      else if (look.pattern === "checks") on = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      else {
        const dx = (x % cell) - cell / 2;
        const dy = (y % cell) - cell / 2;
        on = dx * dx + dy * dy < (cell / 5) * (cell / 5);
      }
      if (on) canvas.set(x, y, LIGHT + shade);
    }
  }

  // A figure: head, hair, neck and a body whose proportions come from the hash.
  const cx = width / 2;
  const headY = 600 * s;
  const r = look.headRadius * s;
  const bodyTop = headY + r + 26 * s;
  const bodyBottom = 1180 * s;
  for (let y = Math.floor(bodyTop); y < bodyBottom; y++) {
    const t = (y - bodyTop) / (bodyBottom - bodyTop);
    const half = ((look.shoulderWidth + (look.hemWidth - look.shoulderWidth) * t) * s) / 2;
    canvas.fill(cx - half, y, cx + half, y + 1, SIMULATED_COLORS.figure);
  }
  canvas.fill(cx - r * 0.35, headY + r * 0.6, cx + r * 0.35, bodyTop + 1, SIMULATED_COLORS.figureShade);
  drawDisc(canvas, cx, headY, r, SIMULATED_COLORS.figure);
  drawDisc(canvas, cx, headY, r + 4 * s, SIMULATED_COLORS.figureShade, -Infinity, headY - r + look.hairHeight * s);

  // Bands with the labels: SIMULATED at the top and the bottom, the scope, and the prompt's hash.
  canvas.fill(0, TOP_BAND[0] * s, width, TOP_BAND[1] * s, SIMULATED_COLORS.band);
  canvas.fill(0, SUB_BAND[0] * s, width, SUB_BAND[1] * s, SIMULATED_COLORS.band);
  canvas.fill(0, BOTTOM_BAND[0] * s, width, BOTTOM_BAND[1] * s, SIMULATED_COLORS.band);
  for (const line of [...Object.values(SIMULATED_LABELS), simulatedHashLine(prompt)]) drawText(canvas, line, s);

  // A hazard-striped frame around everything.
  const frame = FRAME * s;
  const stripe = 24 * s;
  for (let y = 0; y < height; y++) {
    const inFrameRow = y < frame || y >= height - frame;
    for (let x = 0; x < width; x++) {
      if (!inFrameRow && x >= frame && x < width - frame) {
        x = width - frame - 1;
        continue;
      }
      canvas.set(x, y, Math.floor((x + y) / stripe) % 2 === 0 ? SIMULATED_COLORS.hazard : SIMULATED_COLORS.hazardDark);
    }
  }
  return canvas;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)) >>> 0);
  return out;
}

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const COMMENT = "SIMULATED image (Dramora local development only); no provider was called.";

/** The simulated image for a prompt as a PNG file (8-bit palette, zlib-compressed scanlines, valid CRCs). */
export function renderSimulatedPng(prompt: string, size: ImageSize): Uint8Array {
  const look = simulatedLook(prompt);
  const canvas = render(prompt, size, look);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, canvas.width);
  view.setUint32(4, canvas.height);
  header.set([8, 3, 0, 0, 0], 8); // depth 8, palette, deflate, adaptive filtering, no interlace
  const parts = [
    PNG_SIGNATURE,
    chunk("IHDR", header),
    chunk("PLTE", look.palette),
    chunk("tEXt", new TextEncoder().encode(`Comment\0${COMMENT}`)),
    chunk("IDAT", deflateSync(canvas.raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.byteLength;
  }
  return png;
}

/** Lets a pending abort land before the (synchronous) rendering starts. */
function nextTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The local simulator behind the ImageProvider interface (see the header for when it is wired in). */
export function createSimulatedImageProvider(): ImageProvider {
  return {
    name: SIMULATED_IMAGE_PROVIDER_NAME,
    model: SIMULATED_IMAGE_MODEL,
    priceVersion: SIMULATED_IMAGE_PRICE_VERSION,

    // Must be > 0: a job's estimate is reserved against the spending caps before the charge.
    estimateUsdMicros: () => 1,

    async generate(request: ImageGenerationRequest, signal: AbortSignal): Promise<ImageGenerationResult> {
      signal.throwIfAborted();
      // The same cheap checks as the real adapter, so local runs refuse what production would.
      if (!Object.hasOwn(SIMULATED_IMAGE_DIMENSIONS, request.size)) throw new MediaProviderError("INVALID_REQUEST");
      if (typeof request.prompt !== "string" || request.prompt.trim() === "") throw new MediaProviderError("INVALID_REQUEST");
      if (!Array.isArray(request.referenceImages) || request.referenceImages.length > MEDIA_LIMITS.maxReferenceImages) throw new MediaProviderError("INVALID_REQUEST");
      if (request.referenceImages.some((reference) => reference.mime !== MEDIA_MIME.png && reference.mime !== MEDIA_MIME.jpeg)) {
        throw new MediaProviderError("INVALID_REQUEST");
      }
      await nextTick();
      signal.throwIfAborted();
      const bytes = renderSimulatedPng(request.prompt, request.size);
      signal.throwIfAborted();
      return { bytes, mime: MEDIA_MIME.png, usage: { costUsdMicros: 0 } };
    },
  };
}
