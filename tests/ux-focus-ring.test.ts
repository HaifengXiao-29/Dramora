import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * WCAG 1.4.11: focus indicators need 3:1 against what's next to them.
 * Components draw `ring-ring/50` halos (the token at 50% alpha, composited
 * over the surface), so the --ring token must pass *after* that blend on every
 * surface a focusable element sits on, in every theme.
 */
const css = readFileSync(fileURLToPath(new URL("../app/globals.css", import.meta.url)), "utf8");

type Oklch = [number, number, number];

function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start === -1) throw new Error(`missing ${selector}`);
  return css.slice(start, css.indexOf("\n}", start));
}

function token(body: string, name: string): Oklch {
  const match = body.match(new RegExp(`--${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)\\s*;`));
  if (!match) throw new Error(`missing opaque --${name}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** oklch → gamma-encoded sRGB (clamped to gamut). */
function srgb([L, C, h]: Oklch): number[] {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  });
}

const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Contrast of `ring` at `alpha`, composited over `surface` the way browsers do (in sRGB), against that surface. */
function ringContrast(ring: Oklch, alpha: number, surface: Oklch): number {
  const bg = srgb(surface);
  const mixed = srgb(ring).map((c, i) => alpha * c + (1 - alpha) * bg[i]);
  const [hi, lo] = [luminance(mixed), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const THEMES: { selector: string; ring: string; surfaces: string[] }[] = [
  { selector: ":root", ring: "ring", surfaces: ["background", "card", "popover", "muted", "secondary", "accent", "sidebar"] },
  { selector: ":root", ring: "sidebar-ring", surfaces: ["sidebar", "sidebar-accent"] },
  { selector: ".dark", ring: "ring", surfaces: ["background", "card", "popover", "muted", "secondary", "accent", "sidebar"] },
  { selector: ".dark", ring: "sidebar-ring", surfaces: ["sidebar", "sidebar-accent"] },
  { selector: ".theme-studio", ring: "ring", surfaces: ["background", "card", "popover", "muted", "secondary", "accent", "bar"] },
];

describe("focus ring tokens reach 3:1", () => {
  for (const { selector, ring, surfaces } of THEMES) {
    const body = block(selector);
    it.each(surfaces)(`${selector} --${ring} at 50% on --%s`, (surface) => {
      expect(ringContrast(token(body, ring), 0.5, token(body, surface))).toBeGreaterThanOrEqual(3);
    });
  }

  it("the base outline colour (used by browser focus outlines) passes in light and dark", () => {
    const base = css.match(/@layer base \{[\s\S]*?\* \{[\s\S]*?outline-ring(?:\/(\d+))?;/);
    expect(base).not.toBeNull();
    const alpha = base?.[1] ? Number(base[1]) / 100 : 1;
    for (const selector of [":root", ".dark"]) {
      const body = block(selector);
      expect(ringContrast(token(body, "ring"), alpha, token(body, "background"))).toBeGreaterThanOrEqual(3);
    }
  });

  it("marketing outlines use the full-strength ring", () => {
    expect(css).toMatch(/\.theme-studio :focus-visible \{\s*outline: 2px solid var\(--ring\);/);
  });

  it("regression: the old light ring (oklch 0.708) failed at 50% on white", () => {
    expect(ringContrast([0.708, 0, 0], 0.5, [1, 0, 0])).toBeLessThan(2);
  });
});
