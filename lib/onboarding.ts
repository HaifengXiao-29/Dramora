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
 * a user who skipped ahead is never told to go back.
 */
export function deriveOnboarding(facts: OnboardingFacts): Onboarding {
  const episodeDone = facts.hasEpisodeScript;
  const outlineDone = episodeDone || facts.outlinedStoryId !== null;
  const storyDone = outlineDone || facts.generatedStoryId !== null;

  const steps: OnboardingStep[] = [
    {
      id: "project",
      title: "Create a project",
      description: "A home for one short-drama series and everything you make for it.",
      done: facts.hasProject,
      optional: false,
      href: facts.hasProject ? "/dashboard/projects" : "/dashboard/projects/new",
      actionLabel: facts.hasProject ? "View projects" : "Create a project",
    },
    {
      id: "analyze",
      title: "Analyze a drama",
      description: "Optional: break down a drama you admire and use it as inspiration for your story.",
      done: facts.hasAnalysis,
      optional: true,
      href: "/dashboard/analyzer",
      actionLabel: facts.hasAnalysis ? "View analyses" : "Analyze a drama",
    },
    {
      id: "story",
      title: "Generate a story",
      description: "Turn your idea into a story bible: overview, characters, world and season arc.",
      done: storyDone,
      optional: false,
      ...storyLink(facts, storyDone),
    },
    {
      id: "outline",
      title: "Generate the episode outline",
      description: "Plan the season episode by episode, each with its hook and cliffhanger.",
      done: outlineDone,
      optional: false,
      ...outlineLink(facts, outlineDone),
    },
    {
      id: "episode",
      title: "Write an episode script",
      description: "Get a full script with scenes, dialogue and a production breakdown.",
      done: episodeDone,
      optional: false,
      ...episodeLink(facts, episodeDone),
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

function storyLink(facts: OnboardingFacts, done: boolean): StepLink {
  if (done) {
    const id = facts.generatedStoryId ?? facts.outlinedStoryId;
    return id ? { href: storyPath(id), actionLabel: "Open story" } : { href: "/dashboard/stories", actionLabel: "View stories" };
  }
  // A saved brief is one click from generating; otherwise start a new one.
  return facts.draftStoryId
    ? { href: storyPath(facts.draftStoryId), actionLabel: "Generate your story" }
    : { href: "/dashboard/stories/new", actionLabel: "Create a story" };
}

function outlineLink(facts: OnboardingFacts, done: boolean): StepLink {
  if (done) {
    return facts.outlinedStoryId
      ? { href: outlinePath(facts.outlinedStoryId), actionLabel: "Open outline" }
      : { href: "/dashboard/stories", actionLabel: "View stories" };
  }
  return facts.generatedStoryId
    ? { href: outlinePath(facts.generatedStoryId), actionLabel: "Generate the outline" }
    : { href: "/dashboard/stories/new", actionLabel: "Create a story first" };
}

function episodeLink(facts: OnboardingFacts, done: boolean): StepLink {
  if (done) return { href: "/dashboard/stories", actionLabel: "View stories" };
  if (facts.outlinedStoryId) return { href: outlinePath(facts.outlinedStoryId), actionLabel: "Write an episode" };
  if (facts.generatedStoryId) return { href: outlinePath(facts.generatedStoryId), actionLabel: "Outline first" };
  return { href: "/dashboard/stories/new", actionLabel: "Create a story first" };
}
