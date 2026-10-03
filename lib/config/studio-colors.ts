/**
 * Hex mirrors of the marketing ("theme-studio") colors in app/globals.css, for
 * places CSS variables can't reach (Satori-rendered images, app icons).
 * Keep in sync with the .theme-studio block in app/globals.css.
 */
export const STUDIO_COLORS = {
  bar: "#060504",
  stage: "#0e0c09",
  card: "#181411",
  fg: "#f0ece4",
  muted: "#afaaa1",
  faint: "#908b84",
  line: "#37322c",
  planned: "#706b66",
  signal: "#f7ad44",
  signalFg: "#201308",
} as const;
