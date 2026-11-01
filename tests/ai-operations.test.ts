import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { AI_OPERATIONS, type AIOperationName } from "@/lib/ai/operations";
import { MIN_RETRY_MS } from "@/lib/ai/paid-operation";
import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { EPISODE_GENERATION_STALE_AFTER_MS } from "@/lib/config/episodes";
import { STORY_GENERATION_STALE_AFTER_MS } from "@/lib/config/stories";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";

/**
 * The time budget of every paid AI operation (lib/ai/operations.ts) against
 * the routes that run them and the stale thresholds that settle interrupted runs.
 */

const ROUTES: Record<string, { operations: AIOperationName[]; staleAfterMs: number }> = {
  "app/(app)/dashboard/analyzer/page.tsx": { operations: ["analyzeDrama"], staleAfterMs: ANALYSIS_STALE_AFTER_MS },
  "app/(app)/dashboard/stories/new/page.tsx": { operations: ["generateStoryBible"], staleAfterMs: STORY_GENERATION_STALE_AFTER_MS },
  "app/(app)/dashboard/stories/[id]/page.tsx": {
    operations: [
      "generateStoryBible",
      "generateEpisodeOutline",
      "regenerateStoryCharacter",
      "regenerateOutlineEpisode",
      // The visual bible's looks (R-15) and locations (phase 2): settled as interrupted after their own threshold.
      "draftCastLooks",
      "redraftCharacterLook",
      "extractLocations",
    ],
    staleAfterMs: Math.min(STORY_GENERATION_STALE_AFTER_MS, VISUAL_BIBLE_STALE_AFTER_MS),
  },
  "app/(app)/dashboard/stories/[id]/episodes/[number]/page.tsx": {
    operations: ["generateEpisodeScript", "regenerateEpisodeScene", "regenerateEpisodeDialogue"],
    staleAfterMs: EPISODE_GENERATION_STALE_AFTER_MS,
  },
};

const LARGE: AIOperationName[] = [
  "analyzeDrama",
  "generateStoryBible",
  "generateEpisodeOutline",
  "generateEpisodeScript",
  "draftCastLooks",
  "extractLocations",
  "detectContinuity",
  "evaluateContinuity",
];
const SMALL: AIOperationName[] = [
  "regenerateStoryCharacter",
  "regenerateOutlineEpisode",
  "regenerateEpisodeScene",
  "regenerateEpisodeDialogue",
  "redraftCharacterLook",
  "judgeBenchmarkSeason",
  "repairContinuity",
  "adjudicateContinuity",
];

describe("AI operation time budgets", () => {
  it.each(Object.entries(ROUTES))("%s allows a whole run (+30 s to save and settle) and ends before runs count as stale", (path, route) => {
    const maxDurationMs = Number(/export const maxDuration = (\d+);/.exec(readFileSync(path, "utf8"))?.[1]) * 1000;
    expect(maxDurationMs).toBe(300_000);
    for (const name of route.operations) expect(AI_OPERATIONS[name].deadlineMs + 30_000).toBeLessThanOrEqual(maxDurationMs);
    expect(maxDurationMs).toBeLessThan(route.staleAfterMs);
  });

  it("covers every operation", () => {
    expect([...LARGE, ...SMALL].sort()).toEqual(Object.keys(AI_OPERATIONS).sort());
  });

  it.each(LARGE)("%s gives one attempt most of the deadline, for answers up to 16,000 tokens", (name) => {
    const { timeoutMs, deadlineMs, maxOutputTokens } = AI_OPERATIONS[name];
    expect(maxOutputTokens).toBe(16_000);
    expect(timeoutMs).toBe(180_000);
    expect(deadlineMs).toBe(240_000);
    // A non-streaming attempt must produce its whole answer in time: ≥ ~89 tokens/s at the cap.
    expect(maxOutputTokens / (timeoutMs / 1000)).toBeLessThan(90);
  });

  it.each(SMALL)("%s keeps a short timeout, so two full attempts fit in the deadline", (name) => {
    const { timeoutMs, deadlineMs, maxOutputTokens } = AI_OPERATIONS[name];
    expect(maxOutputTokens).toBe(6_000);
    expect(2 * timeoutMs).toBeLessThanOrEqual(deadlineMs);
    // Even a full-length first attempt leaves a retry its full timeout.
    expect(deadlineMs - timeoutMs).toBeGreaterThanOrEqual(Math.max(MIN_RETRY_MS, timeoutMs));
  });

  it.each(Object.keys(AI_OPERATIONS) as AIOperationName[])("%s makes at most one retry, each attempt within the deadline", (name) => {
    const { timeoutMs, deadlineMs, maxAttempts } = AI_OPERATIONS[name];
    expect(maxAttempts).toBe(2);
    expect(timeoutMs).toBeLessThanOrEqual(deadlineMs);
    // A retry needs at least MIN_RETRY_MS: it must be possible after a quick failure.
    expect(deadlineMs).toBeGreaterThan(MIN_RETRY_MS);
  });
});

describe("the location extraction (R-15 phase 2, decision S-12)", () => {
  it("is configured like the cast's looks, with its own versions", () => {
    expect(AI_OPERATIONS.extractLocations).toEqual({
      promptVersion: "locations-v1",
      schemaVersion: "locations-v1",
      maxOutputTokens: 16_000,
      temperature: null,
      effort: "low",
      timeoutMs: 180_000,
      deadlineMs: 240_000,
      maxAttempts: 2,
    });
    for (const key of ["maxOutputTokens", "temperature", "effort", "timeoutMs", "deadlineMs", "maxAttempts"] as const) {
      expect(AI_OPERATIONS.extractLocations[key], key).toBe(AI_OPERATIONS.draftCastLooks[key]);
    }
  });
});
