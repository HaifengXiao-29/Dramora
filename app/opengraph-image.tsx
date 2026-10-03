import { ImageResponse } from "next/og";

import { brand } from "@/lib/config/brand";
import { PIPELINE_ORDER, STAGES, STAGE_STATUS_LABEL, type Stage, type StageStatus } from "@/lib/config/release";
import { STUDIO_COLORS } from "@/lib/config/studio-colors";

export const alt = `${brand.productName} — ${brand.category}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const BAR_HEIGHT = 56;
/** The bottom bar also carries each stage's status word. */
const RAIL_BAR_HEIGHT = 84;
const GUTTER = 64;
const NODE = 14;
const COLUMN_GAP = 24;
const STATUS_COLOR: Record<StageStatus, string> = {
  live: STUDIO_COLORS.signal,
  in_development: STUDIO_COLORS.fg,
  planned: STUDIO_COLORS.faint,
};

const stages: Stage[] = PIPELINE_ORDER.map((id) => STAGES[id]);
const columnWidth = (size.width - 2 * GUTTER - (stages.length - 1) * COLUMN_GAP) / stages.length;
/** Left edge of each stage's node; the labels start at the same x. */
const nodeX = stages.map((_, index) => GUTTER + index * (columnWidth + COLUMN_GAP));

// Satori only accepts intrinsic elements inside <svg>, so the rail parts are
// plain functions that return <line>/<circle>, not components.

/**
 * A segment of the rail, styled by the status of the node it leads INTO:
 * solid signal (live), dashed signal (in development), dotted grey (planned).
 * Drawn as SVG lines because Satori has no dotted borders.
 */
function segment(key: string, status: StageStatus, from: number, to: number) {
  const y = NODE / 2;
  if (status === "live") {
    return <line key={key} x1={from} y1={y} x2={to} y2={y} stroke={STUDIO_COLORS.signal} strokeWidth={2} />;
  }
  if (status === "in_development") {
    return (
      <line key={key} x1={from} y1={y} x2={to} y2={y} stroke={STUDIO_COLORS.signal} strokeWidth={2} strokeDasharray="6 4" />
    );
  }
  return (
    <line
      key={key}
      x1={from + 1}
      y1={y}
      x2={to}
      y2={y}
      stroke={STUDIO_COLORS.planned}
      strokeWidth={2}
      strokeLinecap="round"
      strokeDasharray="0 5"
    />
  );
}

/** A 14px node: filled (live), signal ring (in development), grey ring (planned). */
function node(key: string, status: StageStatus, x: number) {
  const cx = x + NODE / 2;
  const cy = NODE / 2;
  if (status === "live") return <circle key={key} cx={cx} cy={cy} r={NODE / 2} fill={STUDIO_COLORS.signal} />;
  if (status === "in_development") {
    return (
      <circle key={key} cx={cx} cy={cy} r={NODE / 2 - 1} fill={STUDIO_COLORS.bar} stroke={STUDIO_COLORS.signal} strokeWidth={2} />
    );
  }
  return (
    <circle
      key={key}
      cx={cx}
      cy={cy}
      r={NODE / 2 - 0.75}
      fill={STUDIO_COLORS.bar}
      stroke={STUDIO_COLORS.planned}
      strokeWidth={1.5}
    />
  );
}

/**
 * Social preview image, generated at build time from the brand config, the
 * studio colors and the release status of each pipeline stage. Uses Satori's
 * bundled default font only — no font is fetched at build.
 */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: STUDIO_COLORS.stage,
          color: STUDIO_COLORS.fg,
        }}
      >
        {/* Top bar: the frame mark and product name. */}
        <div
          style={{
            height: BAR_HEIGHT,
            display: "flex",
            alignItems: "center",
            gap: 14,
            padding: `0 ${GUTTER}px`,
            background: STUDIO_COLORS.bar,
            borderBottom: `1px solid ${STUDIO_COLORS.line}`,
          }}
        >
          <svg
            width={28}
            height={28}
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
          <div style={{ fontSize: 24, letterSpacing: -0.2, color: STUDIO_COLORS.fg }}>{brand.productName}</div>
        </div>

        {/* Stage: the title card. */}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            padding: `0 ${GUTTER}px`,
          }}
        >
          <div
            style={{
              display: "flex",
              gap: 14,
              fontSize: 20,
              letterSpacing: 1.6,
              textTransform: "uppercase",
              color: STUDIO_COLORS.faint,
            }}
          >
            <div>FADE IN:</div>
            <div>{brand.category}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", marginTop: 32 }}>
            {brand.headlineLines.map((line) => (
              <div key={line} style={{ fontSize: 76, lineHeight: 1.04, letterSpacing: -1.1, color: STUDIO_COLORS.fg }}>
                {line}
              </div>
            ))}
          </div>
        </div>

        {/* Bottom bar: the pipeline rail, driven by the release status of each stage. */}
        <div
          style={{
            height: RAIL_BAR_HEIGHT,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 8,
            background: STUDIO_COLORS.bar,
            borderTop: `1px solid ${STUDIO_COLORS.line}`,
          }}
        >
          <svg width={size.width} height={NODE} viewBox={`0 0 ${size.width} ${NODE}`}>
            {/* The lead-in enters from the bar edge; each later segment runs from the previous node. */}
            {stages.map((stage, index) =>
              segment(`segment-${stage.number}`, stage.status, index === 0 ? 0 : nodeX[index - 1] + NODE, nodeX[index]),
            )}
            {stages.map((stage, index) => node(`node-${stage.number}`, stage.status, nodeX[index]))}
          </svg>
          <div style={{ display: "flex", gap: COLUMN_GAP, padding: `0 ${GUTTER}px` }}>
            {stages.map((stage) => (
              <div key={stage.number} style={{ width: columnWidth, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", gap: 8, fontSize: 14, lineHeight: 1, letterSpacing: 1.1, textTransform: "uppercase" }}>
                  <div style={{ color: STUDIO_COLORS.faint }}>{stage.number}</div>
                  <div style={{ color: STUDIO_COLORS.fg }}>{stage.name}</div>
                </div>
                <div style={{ fontSize: 13, lineHeight: 1, color: STATUS_COLOR[stage.status] }}>
                  {STAGE_STATUS_LABEL[stage.status]}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
    size,
  );
}
