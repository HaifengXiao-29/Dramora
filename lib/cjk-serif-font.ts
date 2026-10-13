import { Noto_Serif_SC } from "next/font/google";

/**
 * Simplified Chinese fallback for the marketing display face (Instrument
 * Serif), loaded only by the Chinese public pages' nested layout
 * (app/(site-zh)/zh/layout.tsx). Same loading rules as lib/cjk-fonts.ts.
 */
export const notoSerifSC = Noto_Serif_SC({
  variable: "--font-cjk-serif",
  subsets: ["latin"],
  preload: false,
  display: "swap",
});
