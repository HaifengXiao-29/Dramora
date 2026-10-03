import { ImageResponse } from "next/og";

import { STUDIO_COLORS } from "@/lib/config/studio-colors";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/**
 * Home-screen icon: the frame mark in signal amber on the stage color, the
 * same design as app/icon.svg. Full-bleed because iOS applies its own corner
 * mask.
 */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: STUDIO_COLORS.stage,
        }}
      >
        <svg
          width={120}
          height={120}
          viewBox="0 0 24 24"
          fill="none"
          stroke={STUDIO_COLORS.signal}
          strokeWidth={2}
          strokeLinecap="square"
        >
          <path d="M3 8V3h5" />
          <path d="M21 16v5h-5" />
          <rect x="8.625" y="6" width="6.75" height="12" rx="0.75" fill={STUDIO_COLORS.signal} stroke="none" />
        </svg>
      </div>
    ),
    size,
  );
}
