import { ImageResponse } from "next/og";

import { brand } from "@/lib/config/brand";

export const alt = `${brand.productName} — ${brand.tagline}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Social preview image, generated at build time from the brand config. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 80,
          background: "#ffffff",
          color: "#0a0a0a",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 12,
              background: "#4f46e5",
            }}
          />
          <div style={{ fontSize: 40, fontWeight: 600 }}>{brand.productName}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 68, fontWeight: 600, lineHeight: 1.1, maxWidth: 980 }}>
            {brand.tagline}
          </div>
          <div style={{ fontSize: 30, color: "#525252", maxWidth: 900 }}>
            {brand.description}
          </div>
        </div>
      </div>
    ),
    size,
  );
}
