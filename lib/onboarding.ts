import { EN_APP, type AppI18n } from "@/lib/i18n/app";

/**
 * Getting-started guide for the dashboard. There is no onboarding state
 * machine: every step is derived from what the user already has (see
 * lib/db/onboarding.ts), so the guide can never disagree with their data.
 */

/** What the user has done so far (existence only, read through RLS). */
export type OnboardingFacts = {
  hasProject: boolean;
  /** At least one completed drama analysis. */
  hasAnalysis: boolean;
  /** Newest story that is still only a brief (nothing generated yet). */
  draftStoryId: string | null;
  /** Newest story with a generated story bible. */
  generatedStoryId: string | null;
  /** Newest story with a completed episode outline. */
  outlinedStoryId: string | null;
  /** At least one episode with a written script. */
  hasEpisodeScript: boolean;
};

export type OnboardingStepId = "project" | "analyze" | "story" | "outline" | "episode";

export type OnboardingStep = {
  id: OnboardingStepId;
  title: string;
  description: string;
  done: boolean;
  /** Optional steps never block completion and are never the recommended action. */
  optional: boolean;
  /** Where to go to do (or revisit) the step. */
  href: string;
  /** Label for the step's link. */
  actionLabel: string;
};

export type Onboarding = {
  steps: OnboardingStep[];
  /** The first required step that isn't done, or null when the core loop is complete. */
  nextStepId: OnboardingStepId | null;
  /** Required steps done / required steps in total. */
  completed: number;
  total: number;
  /** True once every required step is done (the guide then disappears). */
  complete: boolean;
};

const storyPath = (id: string) => `/dashboard/stories/${id}`;
const outlinePath = (id: string) => `${storyPath(id)}#story-episodes`;

/**
 * Derives the getting-started steps from the user's data. Later steps imply
 * earlier ones (an episode script needs an outline, which needs a story), so
 * a user who skipped ahead is never told to go back. The copy is in the page's
 * language (`app.dashboard.onboarding`; English by default).
 */
export function deriveOnboarding(facts: OnboardingFacts, i18n: AppI18n = EN_APP): Onboarding {
  const { steps: copy, actions } = i18n.m.dashboard.onboarding;
  const episodeDone = facts.hasEpisodeScript;
  const outlineDone = episodeDone || facts.outlinedStoryId !== null;
  const storyDone = outlineDone || facts.generatedStoryId !== null;

  const steps: OnboardingStep[] = [
    {
      id: "project",
      ...copy.project,
      done: facts.hasProject,
      optional: false,
      href: facts.hasProject ? "/dashboard/projects" : "/dashboard/projects/new",
      actionLabel: facts.hasProject ? actions.viewProjects : actions.createProject,
    },
    {
      id: "analyze",
      ...copy.analyze,
      done: facts.hasAnalysis,
      optional: true,
      href: "/dashboard/analyzer",
      actionLabel: facts.hasAnalysis ? actions.viewAnalyses : actions.analyze,
    },
    {
      id: "story",
      ...copy.story,
      done: storyDone,
      optional: false,
      ...storyLink(facts, storyDone, actions),
    },
    {
      id: "outline",
      ...copy.outline,
      done: outlineDone,
      optional: false,
      ...outlineLink(facts, outlineDone, actions),
    },
    {
      id: "episode",
      ...copy.episode,
      done: episodeDone,
      optional: false,
      ...episodeLink(facts, episodeDone, actions),
    },
  ];

  const required = steps.filter((step) => !step.optional);
  const completed = required.filter((step) => step.done).length;
  const next = required.find((step) => !step.done) ?? null;

  return {
    steps,
    nextStepId: next?.id ?? null,
    completed,
    total: required.length,
    complete: next === null,
  };
}

type StepLink = Pick<OnboardingStep, "href" | "actionLabel">;
type ActionLabels = AppI18n["m"]["dashboard"]["onboarding"]["actions"];

function storyLink(facts: OnboardingFacts, done: boolean, actions: ActionLabels): StepLink {
  if (done) {
    const id = facts.generatedStoryId ?? facts.outlinedStoryId;
    return id ? { href: storyPath(id), actionLabel: actions.openStory } : { href: "/dashboard/stories", actionLabel: actions.viewStories };
  }
  // A saved brief is one click from generating; otherwise start a new one.
  return facts.draftStoryId
    ? { href: storyPath(facts.draftStoryId), actionLabel: actions.generateStory }
    : { href: "/dashboard/stories/new", actionLabel: actions.createStory };
}

function outlineLink(facts: OnboardingFacts, done: boolean, actions: ActionLabels): StepLink {
  if (done) {
    return facts.outlinedStoryId
      ? { href: outlinePath(facts.outlinedStoryId), actionLabel: actions.openOutline }
      : { href: "/dashboard/stories", actionLabel: actions.viewStories };
  }
  return facts.generatedStoryId
    ? { href: outlinePath(facts.generatedStoryId), actionLabel: actions.generateOutline }
    : { href: "/dashboard/stories/new", actionLabel: actions.createStoryFirst };
}

function episodeLink(facts: OnboardingFacts, done: boolean, actions: ActionLabels): StepLink {
  if (done) return { href: "/dashboard/stories", actionLabel: actions.viewStories };
  if (facts.outlinedStoryId) return { href: outlinePath(facts.outlinedStoryId), actionLabel: actions.writeEpisode };
  if (facts.generatedStoryId) return { href: outlinePath(facts.generatedStoryId), actionLabel: actions.outlineFirst };
  return { href: "/dashboard/stories/new", actionLabel: actions.createStoryFirst };
}
