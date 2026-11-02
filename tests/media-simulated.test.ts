import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { crc32, inflateSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { IMAGE_SIZES_9X16, MEDIA_LIMITS } from "@/lib/config/media";
import { logger } from "@/lib/logger";
import { NO_MEDIA_PROVIDERS, getMediaConfig, getMediaImageProviderKind, getMediaProviders, isLoopbackUrl } from "@/lib/media/config";
import {
  SIMULATED_COLORS,
  SIMULATED_FONT,
  SIMULATED_IMAGE_PROVIDER_NAME,
  SIMULATED_LABELS,
  createSimulatedImageProvider,
  renderSimulatedPng,
  simulatedHashLine,
  simulatedLook,
  simulatedTextWidth,
  type SimulatedTextLine,
} from "@/lib/media/providers/simulated-image";
import { MediaProviderError, type ImageGenerationRequest } from "@/lib/media/providers/types";
import { validateImage } from "@/lib/media/validate";

/** A dummy Gemini key (never a real one): only to prove which provider wins. */
const DUMMY_KEY = "test-gemini-key-not-real-0123456789";
const PROMPT = "Character reference sheet: Lin Yue, 24, sharp bob haircut, red qipao.";
const CAPS = {
  MEDIA_SPEND_USER_DAILY_USD: "8",
  MEDIA_SPEND_USER_MONTHLY_USD: "40",
  MEDIA_SPEND_GLOBAL_DAILY_USD: "20",
  MEDIA_SPEND_GLOBAL_MONTHLY_USD: "200",
};
const GATE_NAMES = [
  "MEDIA_DEV_SIMULATED",
  "NODE_ENV",
  "VERCEL_ENV",
  "NEXT_PUBLIC_SUPABASE_URL",
  "GEMINI_API_KEY",
  "MEDIA_ENABLED",
  // Kept empty so the video slot is decided by the simulator gate alone (P1.3 wires the video simulator under it).
  "KLING_API_KEY",
  "KLING_RESULT_HOSTS",
  ...Object.keys(CAPS),
];

function setEnv(values: Record<string, string>) {
  for (const name of GATE_NAMES) vi.stubEnv(name, values[name] ?? "");
}

/** The one allowed case: `npm run dev` against the local Supabase stack, off Vercel. */
const LOCAL_DEV = {
  MEDIA_DEV_SIMULATED: "true",
  NODE_ENV: "development",
  VERCEL_ENV: "",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
};

beforeEach(() => {
  vi.clearAllMocks();
  setEnv({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------ PNG decoding (independent of validateImage)

type DecodedPng = {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  palette: Uint8Array;
  text: string[];
  /** Palette index of each pixel, row-major. */
  pixels: Uint8Array;
};

/** Decodes the simulator's PNGs: every CRC checked, IDAT inflated, scanlines unfiltered (filter 0 only). */
function decodePng(bytes: Uint8Array): DecodedPng {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  expect([...bytes.subarray(0, 8)]).toEqual(signature);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let header: { width: number; height: number; bitDepth: number; colorType: number } | null = null;
  let palette = new Uint8Array(0);
  const text: string[] = [];
  const data: Uint8Array[] = [];
  const types: string[] = [];
  for (;;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    const crc = view.getUint32(offset + 8 + length);
    expect(crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0, `${type} CRC`).toBe(crc);
    types.push(type);
    if (type === "IHDR") {
      const h = new DataView(body.buffer, body.byteOffset, body.byteLength);
      header = { width: h.getUint32(0), height: h.getUint32(4), bitDepth: body[8], colorType: body[9] };
      expect([body[10], body[11], body[12]]).toEqual([0, 0, 0]);
    } else if (type === "PLTE") palette = body.slice();
    else if (type === "tEXt") text.push(Buffer.from(body).toString("latin1"));
    else if (type === "IDAT") data.push(body);
    offset += 12 + length;
    if (type === "IEND") break;
  }
  expect(offset).toBe(bytes.byteLength);
  expect(types[0]).toBe("IHDR");
  expect(header).not.toBeNull();
  const { width, height, bitDepth, colorType } = header!;
  const raw = inflateSync(Buffer.concat(data));
  expect(raw.byteLength).toBe(height * (width + 1));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (width + 1)], `row ${y} filter`).toBe(0);
    pixels.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  }
  return { width, height, bitDepth, colorType, palette, text, pixels };
}

function pixel(png: DecodedPng, x: number, y: number): number {
  return png.pixels[y * png.width + x];
}

/** Checks that `line` is drawn: every font cell's centre is the text colour exactly where the glyph has a bit. */
function expectText(png: DecodedPng, line: SimulatedTextLine, scale: number, background: number) {
  const px = line.px * scale;
  const left = Math.round((png.width - simulatedTextWidth(line.text, line.px) * scale) / 2);
  expect(line.color, `${line.text} must stand out from its band`).not.toBe(background);
  [...line.text].forEach((char, index) => {
    const glyph = SIMULATED_FONT[char];
    expect(glyph, `glyph for ${char}`).toBeDefined();
    for (let row = 0; row < 7; row++) {
      for (let column = 0; column < 5; column++) {
        const x = left + (index * 6 + column) * px + Math.floor(px / 2);
        const y = line.y * scale + row * px + Math.floor(px / 2);
        const expected = glyph[row][column] === "1" ? line.color : background;
        expect(pixel(png, x, y), `${line.text}[${index}] row ${row} col ${column}`).toBe(expected);
      }
    }
  });
}

const request = (overrides: Partial<ImageGenerationRequest> = {}): ImageGenerationRequest => ({
  prompt: PROMPT,
  referenceImages: [],
  size: "1K",
  ...overrides,
});

describe("the simulated image provider", () => {
  it("is named as a simulator, prices a call above zero and reports no cost", async () => {
    const image = createSimulatedImageProvider();
    expect(image.name).toBe("simulated-image");
    expect(SIMULATED_IMAGE_PROVIDER_NAME).toBe(image.name);
    expect(image.model).toBe("simulated");
    expect(image.priceVersion).toBe("simulated-2026-10");
    for (const size of ["1K", "2K"] as const) {
      for (const referenceImageCount of [0, 3]) {
        // checkPlan (lib/media/service.ts) refuses a non-positive estimate.
        const estimate = image.estimateUsdMicros({ size, referenceImageCount });
        expect(estimate).toBe(1);
      }
    }
    const result = await image.generate(request(), new AbortController().signal);
    expect(result.mime).toBe("image/png");
    expect(result.usage).toEqual({ costUsdMicros: 0 });
  });

  it.each([
    ["1K", 768, 1376],
    ["2K", 1536, 2752],
  ] as const)("returns a %s PNG that passes the worker's validateImage at exactly %i×%i", async (size, width, height) => {
    const result = await createSimulatedImageProvider().generate(request({ size }), new AbortController().signal);
    expect(
      validateImage(result.bytes, { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: IMAGE_SIZES_9X16, declaredMime: result.mime }),
    ).toMatchObject({ mime: "image/png", width, height });
    // Keyframe inputs to the video provider are capped lower; the simulator stays under that too.
    expect(result.bytes.byteLength).toBeLessThan(MEDIA_LIMITS.maxKeyframeInputBytes);
  });

  it("decodes: valid CRCs, an 8-bit palette, zlib scanlines, every pixel a palette entry", () => {
    for (const size of ["1K", "2K"] as const) {
      const png = decodePng(renderSimulatedPng(PROMPT, size));
      expect([png.width, png.height]).toEqual(size === "1K" ? [768, 1376] : [1536, 2752]);
      expect(png.bitDepth).toBe(8);
      expect(png.colorType).toBe(3);
      expect(png.palette.byteLength % 3).toBe(0);
      const entries = png.palette.byteLength / 3;
      expect(entries).toBeLessThanOrEqual(256);
      expect(Math.max(...new Set(png.pixels))).toBeLessThan(entries);
      expect(png.text.join("\n")).toMatch(/SIMULATED/);
      expect(png.text.join("\n")).toMatch(/no provider was called/);
    }
  });

  it("says SIMULATED in large letters at the top and the bottom, with its scope and the prompt's hash", () => {
    for (const [size, scale] of [
      ["1K", 1],
      ["2K", 2],
    ] as const) {
      const png = decodePng(renderSimulatedPng(PROMPT, size));
      expect(SIMULATED_LABELS.title).toMatchObject({ text: "SIMULATED", px: 12, color: SIMULATED_COLORS.text });
      expect(SIMULATED_LABELS.footer).toMatchObject({ text: "SIMULATED", color: SIMULATED_COLORS.text });
      expect(SIMULATED_LABELS.scope.text).toBe("LOCAL DEV ONLY");
      expect(SIMULATED_LABELS.provider.text).toBe("NO PROVIDER CALLED");
      // Readable: white (or amber) letters on a near-black band.
      const rgb = (index: number) => [...png.palette.subarray(index * 3, index * 3 + 3)];
      expect(rgb(SIMULATED_COLORS.text)).toEqual([255, 255, 255]);
      expect(Math.max(...rgb(SIMULATED_COLORS.band))).toBeLessThan(40);
      expect(Math.min(...rgb(SIMULATED_COLORS.subtext).slice(0, 2))).toBeGreaterThan(200);
      // The large title spans most of the width.
      expect(simulatedTextWidth(SIMULATED_LABELS.title.text, SIMULATED_LABELS.title.px)).toBeGreaterThan(png.width / scale / 2);
      for (const line of [...Object.values(SIMULATED_LABELS), simulatedHashLine(PROMPT)]) {
        expectText(png, line, scale, SIMULATED_COLORS.band);
      }
    }
  });

  it("frames the image with hazard stripes", () => {
    const png = decodePng(renderSimulatedPng(PROMPT, "1K"));
    const hazard = new Set([SIMULATED_COLORS.hazard, SIMULATED_COLORS.hazardDark]);
    for (const [x, y] of [
      [0, 0],
      [767, 0],
      [0, 1375],
      [767, 1375],
      [10, 700],
      [760, 700],
      [384, 5],
      [384, 1370],
    ]) {
      expect(hazard.has(pixel(png, x, y)), `${x},${y}`).toBe(true);
    }
    const along = new Set(Array.from({ length: 200 }, (_, i) => pixel(png, i, 5)));
    expect(along).toEqual(hazard);
  });

  it("is deterministic per prompt and looks different for different characters", () => {
    const first = renderSimulatedPng(PROMPT, "1K");
    expect(renderSimulatedPng(PROMPT, "1K")).toEqual(first);

    const other = "Character reference sheet: Bo Han, 31, shaved head, grey suit.";
    const second = renderSimulatedPng(other, "1K");
    expect(second).not.toEqual(first);
    expect(simulatedHashLine(other).text).not.toBe(simulatedHashLine(PROMPT).text);
    expect(simulatedHashLine(PROMPT).text).toMatch(/^#[0-9A-F]{6}$/);

    // The variation is visible: colours and the figure's proportions come from the hash.
    const looks = Array.from({ length: 12 }, (_, i) => simulatedLook(`${PROMPT} #${i}`));
    expect(new Set(looks.map((look) => Buffer.from(look.palette.subarray(0, 3)).toString("hex"))).size).toBeGreaterThan(6);
    expect(new Set(looks.map((look) => `${look.headRadius}/${look.shoulderWidth}/${look.hemWidth}`)).size).toBeGreaterThan(6);
    expect(new Set(looks.map((look) => look.pattern)).size).toBeGreaterThan(1);
    const a = decodePng(first);
    const b = decodePng(second);
    expect(Buffer.from(a.palette).equals(Buffer.from(b.palette))).toBe(false);
  });

  it("makes no network call", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("network is off limits");
    });
    vi.stubGlobal("fetch", fetch);
    await createSimulatedImageProvider().generate(request({ size: "2K" }), new AbortController().signal);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("honours the abort signal before and while it works", async () => {
    const image = createSimulatedImageProvider();
    const before = new AbortController();
    const reason = new DOMException("deadline", "TimeoutError");
    before.abort(reason);
    await expect(image.generate(request(), before.signal)).rejects.toBe(reason);
    // An aborted call does nothing at all, not even checking the request.
    await expect(image.generate(request({ size: "4K" as "1K" }), before.signal)).rejects.toBe(reason);

    const during = new AbortController();
    const pending = image.generate(request(), during.signal);
    during.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it.each<[string, Partial<ImageGenerationRequest>]>([
    ["an unknown size", { size: "4K" as "1K" }],
    ["an empty prompt", { prompt: "  " }],
    ["five references", { referenceImages: Array.from({ length: 5 }, () => ({ bytes: new Uint8Array(1), mime: "image/png" })) }],
    ["a WebP reference", { referenceImages: [{ bytes: new Uint8Array(1), mime: "image/webp" }] }],
  ])("refuses %s like the real adapter (INVALID_REQUEST)", async (_, overrides) => {
    const error = await createSimulatedImageProvider()
      .generate(request(overrides), new AbortController().signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MediaProviderError);
    expect((error as MediaProviderError).code).toBe("INVALID_REQUEST");
  });

  it("has a glyph for every character it prints", () => {
    for (const line of [...Object.values(SIMULATED_LABELS), simulatedHashLine("x"), simulatedHashLine("y")]) {
      for (const char of line.text) expect(SIMULATED_FONT[char], `${line.text}: ${char}`).toBeDefined();
    }
    for (const glyph of Object.values(SIMULATED_FONT)) {
      expect(glyph).toHaveLength(7);
      for (const row of glyph) expect(row).toMatch(/^[01]{5}$/);
    }
  });
});

// ------------------------------------------------------------------ the gate

describe("isLoopbackUrl", () => {
  it.each([
    ["http://127.0.0.1:54321", true],
    ["http://localhost:54321", true],
    ["http://[::1]:54321", true],
    ["https://localhost", true],
    [" http://127.0.0.1:54321 ", true],
    ["http://LOCALHOST:54321", true],
    ["https://abcdefghijklmnop.supabase.co", false],
    ["http://127.0.0.2:54321", false],
    ["http://0.0.0.0:54321", false],
    ["http://10.0.0.5:54321", false],
    ["http://localhost.example.com", false],
    ["http://127.0.0.1.nip.io:54321", false],
    ["http://localhost@evil.test", false],
    ["http://sub.localhost:54321", false],
    ["ftp://localhost/", false],
    ["file:///tmp/x", false],
    ["localhost:54321", false],
    ["not a url", false],
    ["", false],
    [null, false],
    [undefined, false],
  ])("%j → %s", (value, expected) => {
    expect(isLoopbackUrl(value)).toBe(expected);
  });
});

describe("when the simulator is wired in (MEDIA_DEV_SIMULATED gate)", () => {
  const FLAGS = ["true", " TRUE ", "True", "false", "", "1", "yes", "on", "truee", "true,", "\"true\""];
  const NODE_ENVS = ["development", "production", "test", "", "Development", " development", "dev"];
  const VERCEL_ENVS = ["", "   ", "production", "preview", "development"];
  const URLS = [
    "http://127.0.0.1:54321",
    "http://localhost:54321",
    "http://[::1]:54321",
    "",
    "https://abcdefghijklmnop.supabase.co",
    "http://127.0.0.2:54321",
    "http://localhost.example.com",
    "http://127.0.0.1.nip.io:54321",
    "not a url",
  ];

  const flagOn = (flag: string) => flag.trim().toLowerCase() === "true";
  /** Set to anything but true / false / empty: the simulator was asked for (or mistyped). */
  const flagSet = (flag: string) => flag.trim() !== "" && flag.trim().toLowerCase() !== "false";
  const loopback = (url: string) => ["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321"].includes(url);

  it("wires it in exactly when the flag is true, NODE_ENV is development, VERCEL_ENV is unset and Supabase is local — never otherwise, and a refused flag never falls through to Gemini", () => {
    let simulated = 0;
    let combinations = 0;
    for (const flag of FLAGS) {
      for (const nodeEnv of NODE_ENVS) {
        for (const vercelEnv of VERCEL_ENVS) {
          for (const url of URLS) {
            for (const key of ["", DUMMY_KEY]) {
              combinations++;
              setEnv({ MEDIA_DEV_SIMULATED: flag, NODE_ENV: nodeEnv, VERCEL_ENV: vercelEnv, NEXT_PUBLIC_SUPABASE_URL: url, GEMINI_API_KEY: key });
              const allowed = flagOn(flag) && nodeEnv === "development" && vercelEnv.trim() === "" && loopback(url);
              const label = JSON.stringify({ flag, nodeEnv, vercelEnv, url, key: key !== "" });
              // Fail closed: a flag the simulator can't honour wires no image provider at all — no paid calls.
              const expected = allowed ? "simulated" : flagSet(flag) ? "none" : key ? "gemini" : "none";
              expect(getMediaImageProviderKind(), label).toBe(expected);
              const image = getMediaProviders().image;
              expect(image?.name ?? null, label).toBe(allowed ? "simulated-image" : expected === "gemini" ? "gemini" : null);
              // The video simulator follows the same gate (P1.3); no Kling key is set here.
              expect(getMediaProviders().video?.name ?? null, label).toBe(allowed ? "simulated-video" : null);
              if (allowed) simulated++;
            }
          }
        }
      }
    }
    expect(combinations).toBe(FLAGS.length * NODE_ENVS.length * VERCEL_ENVS.length * URLS.length * 2);
    // true / " TRUE " / "True" × development × ("" | "   ") × 3 loopback URLs × with and without a key.
    expect(simulated).toBe(3 * 1 * 2 * 3 * 2);
  });

  it("reaches the media config (and so the service and the worker) only in local development", () => {
    setEnv({ ...LOCAL_DEV, MEDIA_ENABLED: "true", ...CAPS });
    expect(getMediaConfig()).toMatchObject({ enabled: true, providers: { image: { name: "simulated-image" }, video: { name: "simulated-video" } } });

    for (const [name, value] of [
      ["NODE_ENV", "production"],
      ["NODE_ENV", "test"],
      ["VERCEL_ENV", "preview"],
      ["VERCEL_ENV", "production"],
      ["NEXT_PUBLIC_SUPABASE_URL", "https://abcdefghijklmnop.supabase.co"],
      ["MEDIA_DEV_SIMULATED", "1"],
      ["MEDIA_DEV_SIMULATED", ""],
    ]) {
      setEnv({ ...LOCAL_DEV, MEDIA_ENABLED: "true", ...CAPS, [name]: value });
      expect(getMediaConfig(), `${name}=${value}`).toMatchObject({ enabled: false, reason: "no_provider", providers: NO_MEDIA_PROVIDERS });
    }
  });

  it("never wires it in a production build or server (NODE_ENV=production), even with every other condition met", () => {
    setEnv({ ...LOCAL_DEV, NODE_ENV: "production" });
    expect(getMediaImageProviderKind()).toBe("none");
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
  });

  it("fails closed when the simulator is asked for where it can't run: no fall-through to paid Gemini calls (e.g. `next start` locally)", () => {
    setEnv({ ...LOCAL_DEV, NODE_ENV: "production", GEMINI_API_KEY: DUMMY_KEY });
    expect(getMediaImageProviderKind()).toBe("none");
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
    setEnv({ ...LOCAL_DEV, MEDIA_ENABLED: "true", ...CAPS, NODE_ENV: "production", GEMINI_API_KEY: DUMMY_KEY });
    expect(getMediaConfig()).toMatchObject({ enabled: false, reason: "no_provider", providers: NO_MEDIA_PROVIDERS });
    for (const flag of ["1", "yes", "on", "TRUE!"]) {
      setEnv({ ...LOCAL_DEV, MEDIA_DEV_SIMULATED: flag, GEMINI_API_KEY: DUMMY_KEY });
      expect(getMediaImageProviderKind(), flag).toBe("none");
    }
    // Unset, empty or "false": Gemini as usual.
    for (const flag of ["", "false", " FALSE "]) {
      setEnv({ ...LOCAL_DEV, NODE_ENV: "production", MEDIA_DEV_SIMULATED: flag, GEMINI_API_KEY: DUMMY_KEY });
      expect(getMediaImageProviderKind(), JSON.stringify(flag)).toBe("gemini");
    }
  });

  it("reads NODE_ENV literally, so Next.js inlines it and a build can't take the simulator branch", () => {
    const source = readFileSync(join(__dirname, "..", "lib/media/config.ts"), "utf8");
    expect(source).toMatch(/process\.env\.NODE_ENV !== "development"/);
    expect(source).not.toMatch(/env\(["']NODE_ENV["']\)/);
    expect(source).toMatch(/process\.env\.NEXT_PUBLIC_SUPABASE_URL/);
  });

  it("is created only by lib/media/config.ts", () => {
    const root = join(__dirname, "..");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return /\.(ts|tsx)$/.test(name) ? [path] : [];
      });
    const callers = ["app", "lib", "components"]
      .flatMap((dir) => files(join(root, dir)))
      .filter((path) => /createSimulatedImageProvider\(/.test(readFileSync(path, "utf8")))
      .map((path) => path.slice(root.length + 1));
    expect(callers.sort()).toEqual(["lib/media/config.ts", "lib/media/providers/simulated-image.ts"]);
  });

  it("wins over a Gemini key in local development (and says so once)", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ ...LOCAL_DEV, GEMINI_API_KEY: DUMMY_KEY });
    expect(fresh.getMediaImageProviderKind()).toBe("simulated");
    expect(fresh.getMediaProviders().image?.name).toBe("simulated-image");
    fresh.getMediaProviders();
    expect(freshLogger.warn).toHaveBeenCalledTimes(1);
    expect(freshLogger.warn).toHaveBeenCalledWith("media.simulated_image_provider", { geminiKeyIgnored: true });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain(DUMMY_KEY);
  });

  it("logs simulated_outside_dev once as an error, naming the failed conditions and never their values", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({
      MEDIA_DEV_SIMULATED: "true",
      NODE_ENV: "production",
      VERCEL_ENV: "preview",
      NEXT_PUBLIC_SUPABASE_URL: "https://prodref123.supabase.co",
      GEMINI_API_KEY: DUMMY_KEY,
    });
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    expect(freshLogger.error).toHaveBeenCalledTimes(1);
    expect(freshLogger.error).toHaveBeenCalledWith("media.config_invalid", {
      reason: "simulated_outside_dev",
      variables: ["NODE_ENV", "VERCEL_ENV", "NEXT_PUBLIC_SUPABASE_URL"],
      geminiKeyIgnored: true,
    });
    expect(freshLogger.warn).not.toHaveBeenCalled();
    const text = JSON.stringify(vi.mocked(freshLogger.error).mock.calls);
    for (const value of ["prodref123", "preview", DUMMY_KEY]) expect(text).not.toContain(value);
  });

  it("logs an unrecognised flag value once as an error (no image provider), and nothing for false or unset", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ ...LOCAL_DEV, MEDIA_DEV_SIMULATED: "false" });
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    setEnv({ ...LOCAL_DEV, MEDIA_DEV_SIMULATED: "" });
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    expect(freshLogger.warn).not.toHaveBeenCalled();
    setEnv({ ...LOCAL_DEV, MEDIA_DEV_SIMULATED: "yes" });
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    setEnv({ ...LOCAL_DEV, MEDIA_DEV_SIMULATED: "1" });
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    expect(freshLogger.warn).not.toHaveBeenCalled();
    expect(freshLogger.error).toHaveBeenCalledTimes(1);
    expect(freshLogger.error).toHaveBeenCalledWith("media.config_invalid", {
      reason: "invalid_simulated_flag",
      variables: ["MEDIA_DEV_SIMULATED"],
      geminiKeyIgnored: false,
    });
  });

  it("memoizes per settings snapshot", () => {
    setEnv(LOCAL_DEV);
    const first = getMediaProviders();
    expect(getMediaProviders()).toBe(first);
    expect(getMediaProviders().image).toBe(first.image);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
    vi.stubEnv("VERCEL_ENV", "");
    const again = getMediaProviders();
    expect(again.image?.name).toBe("simulated-image");
    expect(Object.isFrozen(again)).toBe(true);
  });

  it("runs end to end through the provider the config wires in", async () => {
    setEnv(LOCAL_DEV);
    const image = getMediaProviders().image!;
    const result = await image.generate(request(), new AbortController().signal);
    expect(validateImage(result.bytes, { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: IMAGE_SIZES_9X16 })).toMatchObject({
      width: 768,
      height: 1376,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });
});
