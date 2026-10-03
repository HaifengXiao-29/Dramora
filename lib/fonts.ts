import { Instrument_Serif } from "next/font/google";

/**
 * Display face for the marketing site only (title-card headlines). Loaded by
 * app/(marketing)/layout.tsx so the dashboard never downloads it.
 */
export const instrumentSerif = Instrument_Serif({
  weight: "400",
  style: "normal",
  subsets: ["latin"],
  display: "swap",
  variable: "--font-instrument-serif",
  fallback: ["Georgia", "serif"],
});
