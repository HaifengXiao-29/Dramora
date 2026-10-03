import { describe, expect, it } from "vitest";

import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, episodeOutlineCost } from "@/lib/config/credits";
import { STORY_LIMITS, STORY_OPERATIONS, storyOperationCost } from "@/lib/config/stories";

describe("Story Generator credit costs", () => {
  it("are the published per-operation prices", () => {
    expect(CREDIT_COSTS.GENERATE_STORY).toBe(15);
    expect(CREDIT_COSTS.GENERATE_EPISODE_OUTLINE).toBe(20);
    expect(CREDIT_COSTS.REGENERATE_STORY_CHARACTER).toBe(5);
    expect(CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE).toBe(5);
    expect(EPISODES_PER_OUTLINE_CHARGE).toBe(10);
  });

  it("charge an outline per started block of 10 episodes", () => {
    for (let count = 1; count <= 10; count++) expect(episodeOutlineCost(count), String(count)).toBe(20);
    for (let count = 11; count <= 20; count++) expect(episodeOutlineCost(count), String(count)).toBe(40);
    expect(episodeOutlineCost(21)).toBe(60);
    // Never free, even for a nonsensical count.
    expect(episodeOutlineCost(0)).toBe(20);
    expect(episodeOutlineCost(-5)).toBe(20);
  });

  it("are bounded for every allowed episode count", () => {
    for (let count = STORY_LIMITS.episodesMin; count <= STORY_LIMITS.episodesMax; count++) {
      for (const operation of STORY_OPERATIONS) {
        const cost = storyOperationCost(operation, count);
        expect(Number.isInteger(cost)).toBe(true);
        expect(cost).toBeGreaterThan(0);
        expect(cost).toBeLessThanOrEqual(40);
      }
    }
  });

  it("map each operation to its configured cost", () => {
    for (const count of [3, 10, 11, 20]) {
      expect(storyOperationCost("story", count)).toBe(CREDIT_COSTS.GENERATE_STORY);
      expect(storyOperationCost("outline", count)).toBe(episodeOutlineCost(count));
      expect(storyOperationCost("character", count)).toBe(CREDIT_COSTS.REGENERATE_STORY_CHARACTER);
      expect(storyOperationCost("episode", count)).toBe(CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE);
    }
  });
});
