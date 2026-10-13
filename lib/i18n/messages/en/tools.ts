/**
 * English copy: the `tools` namespace (review item R-14) — the public tool
 * pages (lib/content/tools.ts), their sections (components/marketing/tool-page.tsx)
 * and the tools index. Costs, limits and counts are placeholders filled from
 * lib/config/*; tool and stage names come from lib/config/release.ts.
 * Keep it honest: what a tool takes, returns, costs and where it stops.
 */
export const tools = {
  common: {
    /** "10 credits". */
    creditsAmount: "{amount} credits",
    /** "200–30,000" (characters, episodes, scenes, stage numbers). */
    range: "{min}–{max}",
    /** How a failed run is settled (the paid-operation flow in every AI service). */
    refundRule:
      "If a run fails for any reason — a timeout, a provider error or output that doesn't pass validation — its credits are refunded automatically, and both the charge and the refund appear in your credit history. Without enough credits, nothing is charged. A double click or a retried request is recognized and never charged twice.",
    /** A Story Generator price row per band of episodes (tests parse the English). */
    outlineBand: "Outline {from}–{to} episodes",
    /** "02 · Analyze", "03–04 · Story & Episodes". */
    stageLabel: "{numbers} · {names}",
    /** Two stage names in a stage label. */
    stagePair: "{first} & {second}",
  },

  analyzer: {
    seoTitle: "AI {tool} for short-drama scripts",
    seoDescription:
      "Paste a short-drama script, transcript or synopsis and get notes on its hook, structure, characters, pacing and likely retention mechanisms. {cost} per analysis.",
    headline: "See why a short drama holds attention.",
    lead: "Paste the script, transcript or synopsis of a short drama you're studying — or your own draft — and get a structured report on its hook, structure, characters, conflict, twists, cliffhangers, emotional beats, pacing and likely retention mechanisms. It reports interpretation, never a score or a virality prediction.",
    bring: {
      text: "A script, transcript or synopsis, pasted as text: {range} characters.",
      /** `kinds`: the source kinds (labels.sourceKinds), "script, transcript, synopsis or other". */
      titleAndKind: "A title (up to {titleMax} characters) and the kind of text — {kinds}.",
      optional: "Optionally a genre, and a project to keep the analysis with.",
    },
    get: {
      overview: "Overview — genre, premise, likely target audience and a summary.",
      structure:
        "Story structure — opening hook, setup, inciting incident, central conflict and escalation, plus the midpoint, reversal, climax, ending and cliffhanger where the text reaches them.",
      characters: "Characters — role, goal, motivation, conflict, relationships and arc for each main character.",
      retention:
        "Retention — the opening mechanism, curiosity gaps, emotional peaks, reveals, reversals, cliffhangers and episode-ending hooks.",
      pacing: "Pacing — scene and information density, conflict frequency, emotional progression, and slow or weak sections.",
      elements:
        "Short-drama elements and emotional beats — e.g. a status reversal or a secret, and the emotion each key moment aims for.",
      patterns:
        "Reusable patterns, weak spots, and the limits of the analysis itself (for example, an excerpt that ends before the climax).",
    },
    steps: {
      paste: {
        title: "Paste the text",
        detail:
          "Paste a script, transcript or synopsis, give it a title and, if you like, a genre and a project. Links, video and audio aren't accepted — only text.",
      },
      cost: {
        title: "Check the cost",
        detail: "The {cost} are shown before you run it and charged when the analysis starts.",
      },
      read: {
        title: "Read the report",
        detail:
          "The report opens when the analysis completes. It's saved to your analysis history, and to the project if you chose one.",
      },
      build: {
        title: "Build on it",
        detail:
          "Start a story in the {storyTool} with the analysis as inspiration. Only its patterns are passed on, and the generator is told not to reuse its characters, plot or dialogue.",
      },
    },
    costs: {
      analyze: "Analyze a drama",
    },
    /** `count`: how many analyses the signup credits cover. */
    costNote: {
      one: "{refundRule} The {signupCredits} every account gets on signup cover {count} analysis.",
      other: "{refundRule} The {signupCredits} every account gets on signup cover {count} analyses.",
    },
    limits: {
      source: "Source text: {range} characters per analysis.",
      textOnly:
        "Text only — it doesn't open links, scrape pages or watch videos, and there's no TikTok, YouTube or Instagram integration.",
      interpretation: "Interpretation, not prediction — no scores, rankings or view forecasts.",
      fixed: "Each analysis is a fixed report; to analyze a revised draft, run a new analysis.",
      private: "Analyses are private to your account.",
    },
    faqs: {
      input: {
        question: "What can I paste into the {tool}?",
        answer:
          "Text: a script, transcript or synopsis of a short drama, or your own draft — of {range} characters. It won't open a link, download or watch a video, or connect to TikTok, YouTube Shorts or Instagram Reels.",
      },
      viral: {
        question: "Does it predict whether a drama will go viral?",
        answer:
          'No. It reports interpretation — "a likely retention mechanism is…" — not scores, rankings or view forecasts. No tool can promise results; the analysis helps you see the structure so you can apply it to your own ideas.',
      },
      credits: {
        question: "What happens to my credits if an analysis fails?",
        answer: "An analysis costs {cost}, charged when it starts. {refundRule}",
      },
      inspiration: {
        question: "Can I use an analysis when I write my own story?",
        answer:
          "Yes. When you start a story in the {storyTool} you can pick one of your analyses as inspiration. Only its patterns are passed on — such as its genre, how it opens, its pacing, reusable patterns and weaknesses to avoid — not its title, premise, summary, character list or structure breakdown, and not the text you pasted itself (though the analysis's notes can quote lines from it). The generator is instructed not to reuse its characters, plot or dialogue.",
      },
    },
  },

  story: {
    seoTitle: "AI {tool} for short-drama series",
    seoDescription:
      "Turn a premise into a story bible — logline, characters, world and season arc — and an episode-by-episode outline with hooks and cliffhangers. {cost} per story.",
    headline: "Turn a premise into a season.",
    lead: "Write a short brief and get a story bible — logline, premise, characters and relationships, world and season arc — then an outline of {episodes} episodes, each with a hook, a conflict, major events and a cliffhanger. Regenerate the whole story bible, the outline, one character or one outline episode, with a direction if you like; every completed generation is kept as a version.",
    /** `storyGet`: the story stage's "you get" line without its final full stop. */
    summary: "{storyGet}, then an episode-by-episode outline.",
    bring: {
      premise: "A title and a premise of {range} characters.",
      /** `shortest` / `longest`: the episode lengths offered (labels.episodeLengths). */
      format: "The number of episodes ({episodes}) and their approximate length, from {shortest} to {longest}.",
      /** `platforms`: labels.storyPlatforms, "TikTok, YouTube Shorts, Instagram Reels, short-drama app or other". */
      optional:
        "Optionally a genre, tone, target audience and platform ({platforms}), a project, and one of your analyses as inspiration.",
    },
    get: {
      overview: "Story overview — logline, premise, core conflict and the central dramatic question.",
      characters: "Characters — personality, motivation, goal, fear or weakness, relationships and arc for each.",
      world: "World — the setting and the rules that matter to the plot.",
      arc: "Season arc — beginning, turning points, midpoint, reversal, climax, resolution and threads left open.",
      outline:
        "Episode outline — for every episode a summary, hook, conflict, major events, turning point, reveal, emotional objective and cliffhanger.",
    },
    steps: {
      brief: {
        title: "Write the brief",
        detail:
          "Describe the premise and the format. Saving a brief is free, so you can come back to it before generating anything.",
      },
      bible: {
        title: "Generate the story bible",
        detail: "{cost}: the overview, characters, world and season arc, shown before you run it.",
      },
      outline: {
        title: "Outline the season",
        detail: "{cost} per started block of {block} episodes: every episode with its hook, conflict, events and cliffhanger.",
      },
      refine: {
        title: "Refine it",
        detail:
          "Regenerate the whole story bible, the outline, one character or one outline episode, with a direction of up to {directionMax} characters. A new story bible starts a new outline; the previous outline stays with the earlier version. Each completed generation is saved as a version; restore any completed one from the latest {historyLimit} listed in the history.",
      },
    },
    costs: {
      bible: "Generate or regenerate the story bible",
      character: "Regenerate one character",
      episode: "Regenerate one outline episode",
      brief: "Save or edit the brief",
    },
    costNote:
      "{refundRule} A story bible and a ten-episode outline cost {bibleAndOutline}; scripting all ten episodes in the {episodeTool} brings the season to {season}.",
    limits: {
      size: "{episodes} episodes per story; premise up to {premiseMax} characters; directions up to {directionMax}.",
      order: "An outline needs a story bible first, and one generation runs per story at a time.",
      copy: "Regenerating the outline, one character or one outline episode copies everything else from the version you started from; a new story bible starts a new outline.",
      inspiration:
        "An analysis used as inspiration lends only its patterns — not its title, premise, character list or structure breakdown — and the generator is told not to reuse its characters, plot or dialogue.",
      private: "Stories are private to your account.",
    },
    faqs: {
      start: {
        question: "What do I need to start a story in the {tool}?",
        answer:
          "A title and a premise ({premise} characters), the number of episodes ({episodes}) and their approximate length. Genre, tone, audience, platform, a project and an analysis to draw on are optional. Saving the brief is free.",
      },
      cost: {
        question: "How much do a story bible and season outline cost?",
        answer:
          "The story bible costs {bible} and the outline {outline} per started block of {block} episodes, so the bible and outline of a ten-episode story cost {tenEpisodes}, and of a {maxEpisodes}-episode story {maxEpisodesCost}. Scripting the episodes in the {episodeTool} adds {script} per episode — {season} for a ten-episode season with every episode scripted. Every cost is shown before you run it.",
      },
      character: {
        question: "Can I change one character without regenerating everything?",
        /** A character and an outline episode cost the same. */
        answerSameCost:
          'Yes. Regenerating one character or one outline episode costs {cost}, and you can add a short direction such as "make the rival more sympathetic". Everything else is copied from the version you started from.',
        /** They cost different amounts (`episodeCost`: an outline episode). */
        answerDifferentCost:
          'Yes. Regenerating one character or one outline episode costs {cost} ({episodeCost} for an episode), and you can add a short direction such as "make the rival more sympathetic". Everything else is copied from the version you started from.',
      },
      versions: {
        question: "What happens to earlier versions?",
        answer:
          "Every completed generation is saved as a new version of the story, and completed versions never change. The version history lists the latest {historyLimit} generations, failed attempts included; restore any completed version listed there and it becomes the current version.",
      },
      scripts: {
        question: "Does the {tool} write the episode scripts?",
        answer:
          "It outlines them. The {episodeTool} turns any episode of the outline into a scene-by-scene script with a production breakdown.",
      },
    },
  },

  episode: {
    seoTitle: "AI {tool}: scene-by-scene scripts",
    seoDescription:
      "Script any outlined episode: {scenes} short scenes with dialogue, delivery notes, and visual and audio direction, plus a production breakdown. {cost} per episode.",
    headline: "Every episode, broken down to the scene.",
    lead: "Pick any episode of your story's outline and get a short-drama script — an opening hook, short scenes with action, dialogue and delivery notes, visual and audio direction, and a cliffhanger ending — plus a per-scene production breakdown for your crew. It writes scripts; it doesn't generate video, voices or images.",
    bring: {
      story: "A story with an episode outline from the {storyTool} — pick any episode in its current outline.",
      direction: 'Optionally a direction of up to {directionMax} characters, such as "make the confrontation colder".',
    },
    get: {
      frame: "The episode's objective, opening hook and ending cliffhanger.",
      scenes:
        "{scenes} short scenes, each with location, time of day, characters, a summary, action and dialogue lines with emotional and delivery direction.",
      direction: "Visual and audio direction, a transition and a scene hook for every scene.",
      formats: "The script as a screenplay, and as a per-scene production breakdown.",
      export: "Copy the script, or export it with its breakdown as .txt or .json.",
    },
    steps: {
      pick: {
        title: "Pick an episode",
        detail: "Open a story with an outline and choose any episode in it. Opening the episode page never charges anything.",
      },
      direction: {
        title: "Add a direction",
        detail: "Optional: up to {directionMax} characters on tone, pacing or what to emphasize.",
      },
      generate: {
        title: "Generate the script",
        detail: "{cost}, shown before you run it: the scenes, the screenplay and the production breakdown.",
      },
      revise: {
        title: "Revise and hand off",
        detail:
          "Rewrite the episode, regenerate one scene or just its dialogue ({sceneCost} each), or edit the screenplay yourself for free. Restore any recent completed version — the history lists the latest {historyLimit} changes — then copy or export.",
      },
    },
    costs: {
      script: "Write the episode script, with its production breakdown (or rewrite the whole episode)",
      scene: "Regenerate one scene",
      dialogue: "Rewrite one scene's dialogue only",
      edit: "Edit the screenplay yourself",
      export: "Copy or export .txt / .json",
    },
    costNote: "{refundRule} Ten episode scripts cost {tenScripts}.",
    limits: {
      scenes: "{scenes} scenes per script and up to {linesMax} action and dialogue lines per scene.",
      text: "Screenplay up to {scriptMax} characters; directions up to {directionMax}.",
      versions:
        "Up to {versionsMax} versions per episode — every generation and edit counts, failed attempts don't — after which the episode takes no new changes (restoring still works). One change runs per episode at a time.",
      history: "The version history lists the latest {historyLimit} changes, failed attempts included.",
      outline: "The episode must be in the story's current outline.",
      scriptsOnly: "Scripts only — no video, voice, image or music generation.",
    },
    faqs: {
      needs: {
        question: "What does the {tool} need?",
        answer:
          "A story with an episode outline from the {storyTool}. Pick any episode in its current outline and, if you like, add a direction of up to {directionMax} characters.",
      },
      contents: {
        question: "What's in an episode script?",
        answer:
          "The episode's objective, opening hook and ending cliffhanger, and {scenes} short scenes — each with location, time of day, characters, action, dialogue with delivery notes, visual and audio direction, a transition and a scene hook. The production breakdown lists the same scenes for your crew.",
      },
      edit: {
        question: "Can I edit the script myself?",
        answer:
          "Yes, for free. Each edit is saved as a new version, as is every rewrite ({scriptCost}) or regenerated scene ({sceneCost}). You can restore any recent completed version — the history lists the latest {historyLimit} changes, failed attempts included. An episode holds up to {versionsMax} versions, counting every edit and generation (failed attempts don't count); after that it takes no new changes.",
      },
      media: {
        question: "Does it generate video, voices or images?",
        answer:
          "No. It writes the script and the production breakdown — locations, characters, dialogue, and visual and audio direction — which you can copy or export as .txt or .json for your crew or other tools. Video, voice, image and music generation aren't part of the product.",
      },
      /** Answered with common.refundRule. */
      failure: {
        question: "What if a generation fails?",
      },
    },
  },

  /** The tools index page's own copy. The headline and description name how many tools are published. */
  index: {
    seoTitle: "AI tools for short-drama production",
    seoDescription:
      "Three AI tools for serialized short drama: analyze a drama that works, turn a premise into a story bible and outline, then script each episode scene by scene.",
    headline: "One idea, carried through three tools.",
    lead: "Each tool takes what the one before it made: an analysis can inspire a story, the story's outline drives every episode script, and each script breaks down into scenes for production. Projects that hold them together are free.",
  },

  /** The tool page sections (components/marketing/tool-page.tsx) and the tool page link. */
  page: {
    breadcrumbLabel: "Breadcrumb",
    /** Into the tool for account holders (sign-in first if needed). */
    openTool: "Open the {tool}",
    /** The h1's label line; <sr> is read by screen readers only (it joins the two lines). */
    heroLabel: "AI {tool}<sr>: </sr>",
    inputsSlug: "Input & output",
    inputsHeading: "What you bring, what you get.",
    youBring: "You bring",
    youGet: "You get",
    stepsSlug: "How it works",
    stepsHeading: { one: "{count} step, start to finish.", other: "{count} steps, start to finish." },
    costsAndLimitsLabel: "Costs and limits",
    creditsSlug: "Credits",
    costsHeading: "What it costs.",
    /** A cost row of 0 credits. */
    free: "Free",
    limitsSlug: "Limits",
    limitsHeading: "Where it stops.",
    questionsSlug: "Questions",
    faqHeading: "About the {tool}.",
    moreToolsSlug: "More tools",
    allTools: "All tools",
    relatedHeading: "The rest of the pipeline.",
    /** components/marketing/kit/tool-page-link.tsx. */
    howItWorksLink: "How the {tool} works",
  },

  /** The tools index page (components/marketing/pages/tools-index-page.tsx). */
  indexPage: {
    slug: "Tools",
    heroLabel: "AI tools for short drama<sr>: </sr>",
    listLabel: "The tools",
    notInScriptLabel: "Not in the script",
    notInScript:
      "Projects — one per series — are free. Finished video, AI voices, images and auto-posting aren't part of {brand}, and no tool can guarantee views.",
  },
};
