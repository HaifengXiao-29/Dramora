import { Noto_Sans_SC } from "next/font/google";

/**
 * Simplified Chinese body-text fallback (review item R-14; the display serif is
 * in lib/cjk-serif-font.ts), loaded only by the Chinese public pages' nested
 * layout (app/(site-zh)/zh/layout.tsx) — imported by any root layout, the
 * bundler would put its CSS in the chunk every shell shares, so it would reach
 * English pages (CSS in app/globals.css, `.font-cjk`). Latin text keeps Geist / Instrument Serif; the browser
 * falls back per character to these for Chinese. Self-hosted by next/font
 * (same origin, so the CSP's font-src 'self' holds). There is no Chinese
 * subset to preload, so nothing is preloaded (`preload: false` — required by
 * next/font for these families) and text shows in a system font until a
 * slice arrives (`display: "swap"`): Google serves Chinese as many small
 * unicode-range files, of which a page downloads only the ones it uses.
 */
export const notoSansSC = Noto_Sans_SC({
  variable: "--font-cjk-sans",
  subsets: ["latin"],
  preload: false,
  display: "swap",
});
