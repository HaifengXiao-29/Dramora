/**
 * English copy: the `home` namespace (review item R-14) — the home page's
 * hero, pipeline, audiences and end card, and the marketing kit's own words
 * (stage rail, concept frame). Stage names, tools and statuses come from the
 * `release` namespace; plan names from `plans`; the brand from lib/config/brand.ts.
 */
export const home = {
  hero: {
    /** Decorative screenplay transition before the brand category (hidden from screen readers). */
    fadeIn: "FADE IN:",
    /** Read by screen readers between the category and the headline (followed by a space). */
    srSeparator: ":",
    lead: "Built for creators, writers, producers and studios — carry one idea through analysis, story, episode outlines, scene-by-scene scripts and a production breakdown.",
    seeHowItWorks: "See how it works",
    /** Under every signup CTA that opens a page (also on the tool pages). {plan}: the free plan's name. */
    signupMicrocopy: "{plan} plan · {credits} credits on signup · No card required",
    /** {tools}: the live tools' names, comma-separated. */
    liveToday: "Live today: {tools}",
    inDevelopment: "In development: {tools}",
  },
  stageRail: {
    /** The hero's compact pipeline strip (aria-label). */
    label: "Pipeline status",
  },
  pipeline: {
    slug: "How it works",
    heading: "Every stage feeds the next.",
    lead: "Most AI tools jump from a prompt to a clip. Here the structure carries forward: an analysis informs your story, the story's outline drives each episode script, and each script breaks down into scenes for production.",
    youBring: "You bring",
    youGet: "You get",
    footnote: "The structure is the asset. The models behind each stage can change; the hooks, arcs and episodes you build are what carry forward.",
  },
  audiences: {
    slug: "Who it's for",
    heading: "Made for people who make series.",
    /** One row per audience, in this order (components/marketing/audiences.tsx AUDIENCE_ORDER). */
    roles: {
      creators: {
        role: "Short-form creators",
        description:
          "You publish serialized drama on vertical video and need every episode to end on a reason to watch the next.",
      },
      producers: {
        role: "Short-drama producers",
        description: "You plan full seasons and want the structure settled before production starts.",
      },
      writers: {
        role: "Writers",
        description: "You want to understand why a short drama holds attention, then apply it to your own ideas.",
      },
      studios: {
        role: "Studios & content teams",
        description:
          "You run several series at once and want one project per series. Accounts are individual today; there are no shared workspaces or seats.",
      },
    },
    notInScriptLabel: "Not in the script",
    /** {product}: the product name. */
    notInScript:
      "Finished video, AI voices and auto-posting aren't part of {product} today, and no tool can guarantee views.",
  },
  endCard: {
    /** {number}, {name}, {status}: the Idea stage's number, name and status label. */
    stage: "Stage {number} · {name} · {status} — you are here",
    /** Decorative screenplay transition (hidden from screen readers). */
    cutTo: "CUT TO:",
    heading: "Your series starts with a project.",
    lead: "Create a free account and open your first project today — {credits} credits included.",
    /** Followed by the sign-in link. */
    haveAccount: "Already have an account?",
  },
  frames: {
    /** The badge on a ConceptFrame (a tool that isn't live yet). */
    designConcept: "Design concept",
  },
};
