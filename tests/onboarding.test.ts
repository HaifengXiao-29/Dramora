import { describe, expect, it } from "vitest";

import { creditCostsSentence } from "@/components/dashboard/credit-costs";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE } from "@/lib/config/credits";
import { deriveOnboarding, type OnboardingFacts } from "@/lib/onboarding";

const STORY_A = "11111111-1111-4111-8111-111111111111";
const STORY_B = "22222222-2222-4222-8222-222222222222";

const NEW_USER: OnboardingFacts = {
  hasProject: false,
  hasAnalysis: false,
  draftStoryId: null,
  generatedStoryId: null,
  outlinedStoryId: null,
  hasEpisodeScript: false,
};

const facts = (overrides: Partial<OnboardingFacts> = {}): OnboardingFacts => ({ ...NEW_USER, ...overrides });
const step = (result: ReturnType<typeof deriveOnboarding>, id: string) => {
  const found = result.steps.find((s) => s.id === id);
  if (!found) throw new Error(`missing step ${id}`);
  return found;
};

describe("deriveOnboarding", () => {
  it("lists the core loop in order, with only the analyzer optional", () => {
    const result = deriveOnboarding(NEW_USER);
    expect(result.steps.map((s) => s.id)).toEqual(["project", "analyze", "story", "outline", "episode"]);
    expect(result.steps.filter((s) => s.optional).map((s) => s.id)).toEqual(["analyze"]);
    expect(result.total).toBe(4);
  });

  it("recommends creating a project to a brand-new user", () => {
    const result = deriveOnboarding(NEW_USER);
    expect(result.nextStepId).toBe("project");
    expect(result.completed).toBe(0);
    expect(result.complete).toBe(false);
    expect(step(result, "project")).toMatchObject({ done: false, href: "/dashboard/projects/new" });
    expect(step(result, "story").href).toBe("/dashboard/stories/new");
  });

  it("never recommends the optional analyzer step", () => {
    const result = deriveOnboarding(facts({ hasProject: true }));
    expect(result.nextStepId).toBe("story");
    expect(step(result, "analyze").done).toBe(false);
  });

  it("counts a completed analysis as done without changing progress", () => {
    const result = deriveOnboarding(facts({ hasProject: true, hasAnalysis: true }));
    expect(step(result, "analyze").done).toBe(true);
    expect(result.completed).toBe(1);
  });

  it("sends a user with a saved brief to that story to generate it", () => {
    const result = deriveOnboarding(facts({ hasProject: true, draftStoryId: STORY_A }));
    expect(result.nextStepId).toBe("story");
    expect(step(result, "story")).toMatchObject({ done: false, href: `/dashboard/stories/${STORY_A}` });
  });

  it("sends a user with a generated story to its outline", () => {
    const result = deriveOnboarding(facts({ hasProject: true, generatedStoryId: STORY_A, draftStoryId: STORY_B }));
    expect(step(result, "story").done).toBe(true);
    expect(result.nextStepId).toBe("outline");
    expect(step(result, "outline").href).toBe(`/dashboard/stories/${STORY_A}#story-episodes`);
  });

  it("sends a user with an outline to write an episode", () => {
    const result = deriveOnboarding(
      facts({ hasProject: true, generatedStoryId: STORY_A, outlinedStoryId: STORY_B }),
    );
    expect(step(result, "outline").done).toBe(true);
    expect(result.nextStepId).toBe("episode");
    expect(step(result, "episode").href).toBe(`/dashboard/stories/${STORY_B}#story-episodes`);
  });

  it("treats later steps as proof of earlier ones", () => {
    const result = deriveOnboarding(facts({ hasEpisodeScript: true }));
    expect(step(result, "story").done).toBe(true);
    expect(step(result, "outline").done).toBe(true);
    expect(step(result, "episode").done).toBe(true);
    // A project is still its own step.
    expect(result.nextStepId).toBe("project");
    expect(result.completed).toBe(3);
  });

  it("is complete once every required step is done, analysis or not", () => {
    const result = deriveOnboarding(
      facts({ hasProject: true, generatedStoryId: STORY_A, outlinedStoryId: STORY_A, hasEpisodeScript: true }),
    );
    expect(result).toMatchObject({ complete: true, nextStepId: null, completed: 4, total: 4 });
  });

  it("only links to dashboard pages", () => {
    const variants: OnboardingFacts[] = [
      NEW_USER,
      facts({ draftStoryId: STORY_A }),
      facts({ generatedStoryId: STORY_A }),
      facts({ outlinedStoryId: STORY_A }),
      facts({ hasProject: true, hasAnalysis: true, hasEpisodeScript: true }),
    ];
    for (const variant of variants) {
      for (const s of deriveOnboarding(variant).steps) {
        expect(s.href.startsWith("/dashboard")).toBe(true);
        expect(s.actionLabel.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("creditCostsSentence", () => {
  it("states every core-loop cost from the credit config", () => {
    const sentence = creditCostsSentence();
    expect(sentence).toContain(`analysis costs ${CREDIT_COSTS.ANALYZE_DRAMA} credits`);
    expect(sentence).toContain(`a story ${CREDIT_COSTS.GENERATE_STORY}`);
    expect(sentence).toContain(
      `an outline ${CREDIT_COSTS.GENERATE_EPISODE_OUTLINE} per ${EPISODES_PER_OUTLINE_CHARGE} episodes`,
    );
    expect(sentence).toContain(`an episode script ${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT}`);
  });
});
