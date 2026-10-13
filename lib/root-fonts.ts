import { Geist, Geist_Mono } from "next/font/google";

/**
 * The UI faces every root layout loads (components/layout/root-document.tsx).
 * Each next/font call is one self-hosted instance, so they are defined once
 * here and imported; the marketing display face stays in lib/fonts.ts so the
 * app never downloads it.
 */
export const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

export const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});
