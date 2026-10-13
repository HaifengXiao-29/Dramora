import { describe, expect, it } from "vitest";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { CREDIT_COSTS, MEDIA_CREDIT_COSTS, VISUAL_BIBLE_CREDIT_COSTS, visualBibleOperationCost } from "@/lib/config/credits";
import { STORY_GENERATION_STALE_AFTER_MS, STORY_LIMITS } from "@/lib/config/stories";
import { VISUAL_BIBLE_DIGEST, VISUAL_BIBLE_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import type { VisualBibleRunKind } from "@/lib/visual-bible/types";

/**
 * The visual bible's configuration (R-15): its provisional prices, kept
 * apart from the public text-tool costs and the media job costs, its limits
 * and its stale threshold.
 */

describe("visual bible credit costs (PROVISIONAL, PO 2026-10-13)", () => {
  it("are the PO's 10 / 3 / 10", () => {
    expect(VISUAL_BIBLE_CREDIT_COSTS).toEqual({ DRAFT_CAST_LOOKS: 10, REDRAFT_CHARACTER_LOOK: 3, EXTRACT_LOCATIONS: 10 });
  });

  it("price each run kind on the server", () => {
    expect(visualBibleOperationCost("cast_looks")).toBe(VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS);
    expect(visualBibleOperationCost("character_look")).toBe(VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK);
  });

  it("never guess a cost for a kind they don't know", () => {
    expect(() => visualBibleOperationCost("locations" as VisualBibleRunKind)).toThrow(RangeError);
    expect(() => visualBibleOperationCost("" as VisualBibleRunKind)).toThrow(RangeError);
  });

  it("stay out of the public text-tool costs and the media job costs", () => {
    for (const key of Object.keys(VISUAL_BIBLE_CREDIT_COSTS)) {
      expect(CREDIT_COSTS).not.toHaveProperty(key);
      expect(MEDIA_CREDIT_COSTS).not.toHaveProperty(key);
    }
    expect(AI_OPERATIONS.draftCastLooks).not.toHaveProperty("creditCost");
    expect(AI_OPERATIONS.redraftCharacterLook).not.toHaveProperty("creditCost");
  });
});

describe("visual bible limits", () => {
  it("follow the story's own limits", () => {
    expect(VISUAL_BIBLE_LIMITS.episodesMax).toBe(STORY_LIMITS.episodesMax);
    expect(VISUAL_BIBLE_LIMITS.directionMax).toBe(STORY_LIMITS.directionMax);
    expect(VISUAL_BIBLE_LIMITS).toEqual({ castMax: 8, nameMax: 80, episodesMax: 20, directionMax: 500, pageRunsRead: 40 });
  });

  it("bound the digest", () => {
    expect(VISUAL_BIBLE_DIGEST).toEqual({
      excerptsPerCharacter: 6,
      excerptMaxChars: 200,
      locationCharsPerCharacter: 600,
      scriptCharsPerCharacter: 2_000,
      scriptCharsTotal: 16_000,
      promptMaxChars: 80_000,
    });
  });

  it("settle an interrupted run only after the story page's longest request (maxDuration 300 s)", () => {
    expect(VISUAL_BIBLE_STALE_AFTER_MS).toBe(6 * 60 * 1000);
    expect(VISUAL_BIBLE_STALE_AFTER_MS).toBe(STORY_GENERATION_STALE_AFTER_MS);
    expect(VISUAL_BIBLE_STALE_AFTER_MS).toBeGreaterThan(300_000);
    expect(VISUAL_BIBLE_STALE_AFTER_MS).toBeGreaterThan(AI_OPERATIONS.draftCastLooks.deadlineMs + 30_000);
  });
});
