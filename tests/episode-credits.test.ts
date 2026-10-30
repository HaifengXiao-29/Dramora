import { describe, expect, it } from "vitest";

import { AI_OPERATIONS, type AIOperationConfig } from "@/lib/ai/operations";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { EPISODE_GENERATION_STALE_AFTER_MS, EPISODE_OPERATIONS, episodeOperationCost } from "@/lib/config/episodes";

describe("Episode Generator credit costs", () => {
  it("are the published per-operation prices", () => {
    expect(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT).toBe(10);
    expect(CREDIT_COSTS.REGENERATE_EPISODE_SCENE).toBe(3);
  });

  it("map each paid operation to its configured cost (edits are not a paid operation)", () => {
    expect(episodeOperationCost("episode")).toBe(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT);
    expect(episodeOperationCost("scene")).toBe(CREDIT_COSTS.REGENERATE_EPISODE_SCENE);
    // Rewriting a scene's dialogue costs what regenerating the scene does: no price of its own.
    expect(episodeOperationCost("dialogue")).toBe(CREDIT_COSTS.REGENERATE_EPISODE_SCENE);
    expect(episodeOperationCost("dialogue")).toBe(3);
    expect(Object.keys(CREDIT_COSTS).filter((key) => key.includes("DIALOGUE"))).toEqual([]);
    expect([...EPISODE_OPERATIONS].sort()).toEqual(["dialogue", "episode", "scene"]);
    expect(EPISODE_OPERATIONS).not.toContain("edit");
  });

  it("are positive, whole and bounded; a scene costs less than the whole episode", () => {
    for (const operation of EPISODE_OPERATIONS) {
      const cost = episodeOperationCost(operation);
      expect(Number.isInteger(cost)).toBe(true);
      expect(cost).toBeGreaterThan(0);
      expect(cost).toBeLessThanOrEqual(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT);
    }
    expect(episodeOperationCost("scene")).toBeLessThan(episodeOperationCost("episode"));
    expect(episodeOperationCost("dialogue")).toBeLessThan(episodeOperationCost("episode"));
  });

  it("never come from the AI operation config (one source for prices)", () => {
    expect(AI_OPERATIONS.generateEpisodeScript).not.toHaveProperty("creditCost");
    expect(AI_OPERATIONS.regenerateEpisodeScene).not.toHaveProperty("creditCost");
    expect(AI_OPERATIONS.regenerateEpisodeDialogue).not.toHaveProperty("creditCost");
  });
});

describe("Episode Generator AI operations", () => {
  it("have their own prompt versions; scripts and scenes answer in the package schema, dialogue in its own", () => {
    // v3: the script also reads how the previous episode's script ends; v4: and the names the story established (lib/episodes/continuity.ts).
    expect(AI_OPERATIONS.generateEpisodeScript.promptVersion).toBe("episode-script-v4");
    expect(AI_OPERATIONS.regenerateEpisodeScene.promptVersion).toBe("episode-scene-v2");
    // A regenerated scene produces a full script in the same stored format.
    expect(AI_OPERATIONS.regenerateEpisodeScene.schemaVersion).toBe(AI_OPERATIONS.generateEpisodeScript.schemaVersion);
    // The dialogue rewrite answers in its own (smaller) contract, merged into the package on the server.
    expect(AI_OPERATIONS.regenerateEpisodeDialogue.promptVersion).toBe("episode-dialogue-v1");
    // v2: the rewritten lines' Chinese punctuation is made full-width before validation.
    expect(AI_OPERATIONS.regenerateEpisodeDialogue.schemaVersion).toBe("episode-dialogue-v2");
  });

  it("gives the dialogue rewrite the scene regeneration's size and time class", () => {
    const limits = (operation: AIOperationConfig) => ({
      maxOutputTokens: operation.maxOutputTokens,
      temperature: operation.temperature,
      effort: operation.effort,
      timeoutMs: operation.timeoutMs,
      deadlineMs: operation.deadlineMs,
      maxAttempts: operation.maxAttempts,
    });
    expect(limits(AI_OPERATIONS.regenerateEpisodeDialogue)).toEqual(limits(AI_OPERATIONS.regenerateEpisodeScene));
  });

  it.each(["generateEpisodeScript", "regenerateEpisodeScene", "regenerateEpisodeDialogue"] as const)("%s ends well before runs count as stale", (name) => {
    const { deadlineMs, timeoutMs, maxAttempts, maxOutputTokens } = AI_OPERATIONS[name];
    expect(timeoutMs).toBeLessThanOrEqual(deadlineMs);
    expect(maxAttempts).toBeGreaterThanOrEqual(1);
    expect(maxAttempts).toBeLessThanOrEqual(2);
    expect(maxOutputTokens).toBeLessThanOrEqual(16_000);
    // 300 s route budget (maxDuration) with 30 s for saving and settling, below the stale threshold.
    expect(deadlineMs + 30_000).toBeLessThanOrEqual(300_000);
    expect(300_000).toBeLessThan(EPISODE_GENERATION_STALE_AFTER_MS);
  });
});
