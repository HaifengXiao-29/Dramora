import type { ReasoningEffort } from "@/lib/ai/provider";
import { CREDIT_COSTS } from "@/lib/config/credits";

/**
 * Per-operation AI settings — the single place for limits, sampling and
 * versions. The model comes from lib/ai/config.ts; costs from
 * lib/config/credits.ts. Bump a version whenever its prompt or schema changes:
 * it is stored with every result.
 */
export const AI_OPERATIONS = {
  analyzeDrama: {
    creditCost: CREDIT_COSTS.ANALYZE_DRAMA,
    promptVersion: "analyzer-v1",
    schemaVersion: "drama-analysis-v1",
    /** Reasoning counts toward this too, so it leaves room beyond the report (long or CJK sources). */
    maxOutputTokens: 16_000,
    /** null = the model's default sampling (some models reject explicit values). */
    temperature: null,
    /** Extraction and writing: little reasoning needed, and it keeps latency and cost down. */
    effort: "low" as ReasoningEffort | null,
    /** Per attempt. */
    timeoutMs: 110_000,
    /**
     * Wall-clock budget for all attempts. Must stay below the analyzer page's
     * maxDuration (300 s), which stays below ANALYSIS_STALE_AFTER_MS.
     */
    deadlineMs: 240_000,
    /** One retry for invalid output or a transient provider failure. */
    maxAttempts: 2,
  },
} as const;
