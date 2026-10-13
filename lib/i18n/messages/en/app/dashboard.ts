import type { OnboardingStepId } from "@/lib/onboarding";

/**
 * English copy: `app.dashboard` — the dashboard home, its onboarding guide and shared dashboard components (review item R-14, phase 2).
 *
 * Costs and counts are placeholders filled from lib/config/credits.ts; the
 * names of projects, analyses and stories are data and are shown as stored.
 */
export const dashboard = {
  /** app/(app)/dashboard/page.tsx */
  home: {
    welcome: "Welcome back, {name}",
    /** No display name and no email to take one from. */
    welcomeNoName: "Welcome back",
    description: "Turn your next idea into a short-drama series.",
    /** The stat cards' heading (screen readers only). */
    overviewHeading: "Overview",
    projects: {
      label: "Projects",
      viewAll: "View all projects",
    },
    credits: {
      label: "Credits",
      /** The balance, then a muted word ({balance} is already formatted). */
      balance: "{balance} <muted>available</muted>",
      unavailable: "Unavailable",
      /** Below the cheapest new AI run; <hint></hint> is CreditTopUpHint (how to get more credits). */
      lowBalance: "Not enough credits for a new analysis, story or episode script. <hint></hint>",
      viewUsage: "View usage",
    },
    plan: {
      label: "Plan",
      unavailable: "Unavailable",
      unknown: "Unrecognized plan",
      viewPlans: "View plans",
    },
    quickActionsHeading: "Quick actions",
    actions: {
      project: { title: "Create a project", description: "Start a new short-drama production." },
      /** {cost}: costs.analysis. */
      analyze: { title: "Analyze a drama", description: "Break down the hooks, twists and pacing of a successful drama. {cost}." },
      /** {cost}: costs.story. */
      story: { title: "Create a story", description: "Turn an idea into a story bible and an episode-by-episode outline. {cost}." },
    },
    viewAll: "View all",
    /** A list row's last change ({date} is a relative date). */
    updated: "Updated <time>{date}</time>",
    recentProjects: {
      heading: "Recently updated",
      emptyTitle: "No projects yet",
      emptyDescription: "Create your first short-drama project to get started.",
      create: "Create a project",
    },
    recentAnalyses: {
      heading: "Recent analyses",
      loadFailed: "We couldn't load your analyses. Please refresh to try again.",
      emptyTitle: "No analyses yet",
      /** {cost}: costs.analysis. */
      emptyDescription: "Paste a script, transcript or synopsis to see its hook, structure and likely retention mechanisms. {cost}.",
      analyze: "Analyze a drama",
    },
    recentStories: {
      heading: "Recent stories",
      loadFailed: "We couldn't load your stories. Please refresh to try again.",
      emptyTitle: "No stories yet",
      /** {cost}: costs.story. */
      emptyDescription: "Write a short brief and get a story bible, then an episode-by-episode outline. {cost}.",
      create: "Create a story",
      /** A story's episode count (the English has no singular: "1 episodes", as before). */
      episodes: "{count} episodes",
    },
  },

  /** What the AI tools cost (components/dashboard/credit-costs.ts), from lib/config/credits.ts. */
  costs: {
    /** {credits}: e.g. "10 credits". */
    analysis: "{credits} per analysis",
    /** {storyCredits}: e.g. "15 credits"; {outlineCost}: a bare number; {episodes}: episodes per outline charge. */
    story: "{storyCredits} per story, {outlineCost} per {episodes}-episode outline",
    /** {scriptCredits}: e.g. "10 credits"; {sceneCost}: a bare number. */
    episode: "{scriptCredits} per episode script, {sceneCost} to regenerate one scene",
    /** creditCostsSentence: {analysisCredits} e.g. "10 credits", the others bare numbers. */
    sentence:
      "An analysis costs {analysisCredits}, a story {story}, an outline {outline} per {episodes} episodes and an episode script {script}.",
  },

  /** components/dashboard/action-card.tsx */
  actionCard: {
    comingSoon: "Coming soon",
  },

  /** The getting-started steps (lib/onboarding.ts deriveOnboarding). */
  onboarding: {
    steps: {
      project: {
        title: "Create a project",
        description: "A home for one short-drama series and everything you make for it.",
      },
      analyze: {
        title: "Analyze a drama",
        description: "Optional: break down a drama you admire and use it as inspiration for your story.",
      },
      story: {
        title: "Generate a story",
        description: "Turn your idea into a story bible: overview, characters, world and season arc.",
      },
      outline: {
        title: "Generate the episode outline",
        description: "Plan the season episode by episode, each with its hook and cliffhanger.",
      },
      episode: {
        title: "Write an episode script",
        description: "Get a full script with scenes, dialogue and a production breakdown.",
      },
    } satisfies Record<OnboardingStepId, { title: string; description: string }>,
    /** The steps' link labels. */
    actions: {
      viewProjects: "View projects",
      createProject: "Create a project",
      viewAnalyses: "View analyses",
      analyze: "Analyze a drama",
      openStory: "Open story",
      viewStories: "View stories",
      generateStory: "Generate your story",
      createStory: "Create a story",
      openOutline: "Open outline",
      generateOutline: "Generate the outline",
      createStoryFirst: "Create a story first",
      writeEpisode: "Write an episode",
      outlineFirst: "Outline first",
    },
  },

  /** components/dashboard/onboarding-guide.tsx and onboarding-visibility.tsx */
  guide: {
    heading: "Get started",
    progress: "From idea to a finished episode script — {completed} of {total} steps done.",
    /** After a step's title, for screen readers (<sr> is visually hidden). */
    stepDone: "<sr> (done)</sr>",
    stepNotDone: "<sr> (not done yet)</sr>",
    optional: "Optional",
    nextStep: "Next step",
    /**
     * The credits paragraph. {balance} is already formatted (the English has
     * no singular: "1 credits", as before); {costs} is costs.sentence.
     */
    credits: "You have <b>{balance} credits</b>. {costs} If a run fails, its credits are refunded automatically. <link>Credit history</link>",
    creditsWithoutBalance: "{costs} If a run fails, its credits are refunded automatically. <link>Credit history</link>",
    /** The Hide button: the visible word, then the rest for screen readers. */
    hide: "Hide<sr> the getting started guide</sr>",
    show: "Show getting started guide",
    hidden: "Getting started guide hidden.",
    undo: "Undo",
  },
};
