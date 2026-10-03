/**
 * Drama Analyzer configuration (client-safe). The credit cost lives in
 * lib/config/credits.ts (CREDIT_COSTS.ANALYZE_DRAMA); model settings in
 * lib/ai/operations.ts.
 */

export const ANALYZER_LIMITS = {
  titleMax: 120,
  /** Below this there isn't enough story to analyze. */
  sourceMin: 200,
  sourceMax: 30_000,
} as const;

export const SOURCE_KINDS = [
  { value: "script", label: "Script" },
  { value: "transcript", label: "Transcript" },
  { value: "synopsis", label: "Synopsis" },
  { value: "other", label: "Other" },
] as const;

export type SourceKind = (typeof SOURCE_KINDS)[number]["value"];

export function sourceKindLabel(value: string): string {
  return SOURCE_KINDS.find((kind) => kind.value === value)?.label ?? "Other";
}

/** Analyses per page in history lists. */
export const ANALYSIS_HISTORY_PAGE_SIZE = 20;

/**
 * An analysis still "processing" after this long was interrupted (the request
 * can't legitimately run this long); it is marked failed and refunded.
 */
export const ANALYSIS_STALE_AFTER_MS = 6 * 60 * 1000;
