import type { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { StoryOperation } from "@/lib/config/stories";

/**
 * English copy: `app.stories` — the Story Generator (故事生成) pages and components (review item R-14, phase 2).
 *
 * The generated story (story bible, outline) is AI output and stays as it was
 * written; only the fixed headings, labels and messages around it are here.
 * Numbers come from configuration or data through placeholders; tags (`<b>`,
 * `<link>` …) are filled in by the components (lib/i18n/rich.tsx), and user
 * data (titles, names, directions) only ever goes in through an empty tag's
 * renderer, never as a placeholder of a rich message.
 */
export const stories = {
  /** components/stories/labels.ts */
  labels: {
    /** CHARACTER_ROLE_LABELS: a character's role, by the schema's value. */
    roles: {
      protagonist: "Protagonist",
      antagonist: "Antagonist",
      love_interest: "Love interest",
      ally: "Ally",
      rival: "Rival",
      family: "Family",
      mentor: "Mentor",
      other: "Supporting",
    } satisfies Record<(typeof CHARACTER_ROLES)[number], string>,
    /** storyStateLabel: where a story stands (badges). */
    state: {
      draft: "Draft",
      generating: "Generating…",
      generated: "Generated",
      generatedVersion: "Generated · v{version}",
    },
    /** versionChangeLabel: what a generation changed. */
    change: {
      storyOriginal: "Original story",
      storyRegenerated: "Regenerated story",
      outline: "New episode outline",
      characterNamed: "Regenerated character: {name}",
      characterNumbered: "Regenerated character {number}",
      character: "Regenerated character",
      episodeNumbered: "Regenerated outline entry: episode {number}",
      episode: "Regenerated outline entry",
    },
    /** generatingLabel: what is being written while a generation runs. */
    generating: {
      storyRewrite: "Rewriting the story",
      storyWrite: "Writing the story",
      outline: "Writing the episode outline",
      characterNamed: "Rewriting {name}",
      character: "Rewriting a character",
      episodeNumbered: "Rewriting the outline entry for episode {number}",
      episode: "Rewriting an outline entry",
    },
    /** OPERATION_NOUNS. */
    operationNouns: {
      story: "story",
      outline: "episode outline",
      character: "character",
      episode: "outline entry",
    } satisfies Record<StoryOperation, string>,
    /** storyGenerationDescription. */
    storyDescription: {
      first: "Writes the overview, characters, world and season arc from your brief. The episode outline is the next step.",
      regenerateWithOutline:
        "Writes a new overview, characters, world and season arc from your brief. This starts a new episode outline — the current story and its outline stay in the version history.",
      regenerate:
        "Writes a new overview, characters, world and season arc from your brief. The current version stays in the version history.",
    },
    /** outlineGenerationDescription ({count}: the brief's episodes). */
    outlineDescription: {
      replace: "Writes a new {count}-episode outline for the current story. The current outline stays in the version history.",
      new: "Plans {count} episodes — hook, conflict, key events, reveal and cliffhanger for each — from the current story and your brief.",
    },
    /** retryCopy: trying a failed generation again (a new, separately charged run). */
    retry: {
      note: "This is a new generation, charged when it starts and refunded automatically if it fails; you can change the direction first.",
      /** The operation's description followed by the note. */
      withNote: "{description} {note}",
      storyRegenerateTitle: "Try regenerating the story again?",
      storyGenerateTitle: "Try generating the story again?",
      outlineTitle: "Try the episode outline again?",
      characterNamedTitle: "Try regenerating {name} again?",
      characterTitle: "Try regenerating the character again?",
      characterDescription: "Rewrites this character to fit the rest of the story.",
      episodeNumberedTitle: "Try regenerating the outline entry for episode {number} again?",
      episodeTitle: "Try regenerating the outline entry again?",
      episodeDescription:
        "Rewrites this episode's outline entry to fit the episodes around it (its script isn't changed).",
    },
    /** generationCreditOutcome ({amount}: e.g. "15 credits"). */
    credit: {
      notCharged: "Not charged",
      notChargedDescription: "You weren't charged for this attempt — any credits taken were refunded.",
      refundPending: "Refund pending",
      refundPendingDescription: "A refund of {amount} for this attempt is pending and is retried automatically.",
      processingDescription: "{amount} charged. They're refunded automatically if the generation doesn't finish.",
      chargedDescription: "{amount} charged.",
    },
  },

  /** Generation buttons and their dialogs' confirm buttons (the cost is appended). */
  actions: {
    generateStory: "Generate story",
    regenerateStory: "Regenerate story",
    generateOutline: "Generate outline",
    regenerateOutline: "Regenerate outline",
    regenerate: "Regenerate",
    regenerateCharacter: "Regenerate character",
    regenerateOutlineEntry: "Regenerate outline entry",
    tryAgain: "Try again",
  },

  /** Examples in the generation dialogs' direction field. */
  directionPlaceholders: {
    default: "e.g. Raise the stakes and make the rival more sympathetic",
    storyRegenerate: "e.g. Make it darker and move the setting to Seoul",
    storyGenerate: "e.g. Keep it grounded — no supernatural twists",
    outlineGenerate: "e.g. Put the first big reveal in episode 3",
    outlineRegenerate: "e.g. Faster pacing — the marriage deal should happen in episode 1",
    character: "e.g. Make them more sympathetic, with a secret tied to the protagonist",
    episode: "e.g. End on a stronger cliffhanger",
  },

  /** components/stories/brief-values.ts and the brief's fallback options. */
  brief: {
    /** checkBrief: the client-side checks (the server checks the same). */
    errors: {
      title: "Give the story a working title.",
      premiseShort: "Describe the idea in at least {min} characters.",
      premiseLong: "Keep the premise under {max} characters.",
    },
    /** A brief's project or inspiration that isn't in the (bounded) list any more. */
    currentProject: "Current project",
    currentInspiration: "Current inspiration",
  },

  /** components/stories/story-brief-fields.tsx */
  fields: {
    /** A field's label with "(optional)" after it ({label}: the label; <o>: muted). */
    withOptional: "{label} <o>(optional)</o>",
    notSpecified: "Not specified",
    idea: "The idea",
    titleLabel: "Working title",
    titlePlaceholder: "e.g. The Contract Bride",
    premiseLabel: "Premise",
    premiseHint:
      "The concept in your own words: who it's about, what they want, what stands in the way. At least {min} characters.",
    premisePlaceholder:
      "e.g. A broke violinist agrees to a one-year fake marriage with a cold heir — then discovers his family ruined hers…",
    style: "Style",
    genre: "Genre",
    platform: "Platform",
    tone: "Tone",
    tonePlaceholder: "e.g. Tense, bittersweet",
    audience: "Target audience",
    audiencePlaceholder: "e.g. Women 25–40 who love romance reversals",
    format: "Format",
    episodes: "Episodes",
    episodeCountOption: "{count} episodes",
    episodeLength: "Episode length",
    connections: "Connections",
    project: "Project",
    noProject: "No project",
    projectHint: "Keep this story with one of your projects.",
    noProjectsHint: "You don't have any projects yet. <link>Create a project</link> to keep your work together, or continue without one.",
    inspiration: "Inspiration",
    noInspiration: "No inspiration",
    inspirationHint:
      "Borrow the hooks, pacing and structure of one of your completed analyses — never its characters or plot.",
    noAnalysesHint: "No completed analyses yet. <link>Analyze a drama</link> to borrow its structure, or continue without one.",
    /** The premise's counter ({length} and {max} formatted). */
    premiseCounter: "{length} / {max} characters",
    premiseCounterOver: "{length} / {max} characters · {count} over the limit",
    premiseCounterShort: "{length} / {max} characters · {count} more needed",
    premiseOverAnnouncement: "The premise is over the character limit.",
    premiseOkAnnouncement: "The premise is long enough.",
  },

  /** components/stories/new-story-form.tsx */
  newForm: {
    connectionError:
      "We couldn't confirm your story was saved — the connection may have dropped. Try again: resubmitting the same brief won't create it twice or charge you twice.",
    unavailableTitle: "The Story Generator isn't available here",
    unavailableBody:
      "No AI provider is configured in this environment, so stories can't be generated. You can still save your brief and generate it later. Nothing will be charged.",
    insufficientTitle: "Not enough credits to generate",
    /** <hint></hint>: how to get more credits (CreditTopUpHint). */
    insufficientBody:
      "Generating the story costs {cost} and you have {balance}. You can save the brief now and generate it from the story page later. <hint></hint>",
    costGenerates: "Generating the story costs <b>{cost}</b> — overview, characters, world and season arc.",
    costSaves: "Saving the brief is free. Generating the story costs <b>{cost}</b>.",
    /** The cost sentence, then the balance sentence. */
    costAndBalance: "<cost></cost> <balance></balance>",
    balance: "You have <b>{balance}</b>.",
    balanceUnavailable: "Balance unavailable.",
    outlineNote:
      "The episode outline is a separate step from the story page: {cost} for {count} episodes. If a generation fails, your credits are refunded automatically.",
    cancel: "Cancel",
    writing: "Writing your story…",
    saving: "Saving…",
    createAndGenerate: "Create & generate · {cost}",
    saveBrief: "Save brief",
    saveWithoutGenerating: "Save brief without generating",
    writingStatus:
      "Writing your story — this usually takes under a minute. If you leave, it keeps going and appears in Stories when it's ready.",
  },

  /** components/stories/edit-brief-dialog.tsx */
  editBrief: {
    trigger: "Edit brief",
    title: "Edit your brief",
    description: "Your brief guides the next generation. Saving it is free and doesn't change what's already been generated.",
    connectionError: "We couldn't confirm your changes were saved — the connection may have dropped. Please try again.",
    saved: "Brief saved.",
    episodesChanged: "The new number of episodes applies the next time you generate or regenerate the episode outline.",
    cancel: "Cancel",
    saving: "Saving…",
    save: "Save brief",
  },

  /** components/stories/story-brief-card.tsx */
  briefCard: {
    heading: "Your brief",
    editable: "Editable",
    description:
      "What you asked for. It guides the next generation — use Edit brief to change it. Editing is free and doesn't change what's already generated.",
    workingTitle: "Working title",
    premise: "Premise",
    genre: "Genre",
    tone: "Tone",
    audience: "Target audience",
    platform: "Platform",
    format: "Format",
    /** {length}: the episode length, e.g. "about 1½ minutes" (lower-cased in English). */
    formatValue: "{count} episodes · {length} each",
    project: "Project",
    inspiration: "Inspiration",
    /** <title></title>: the analysis's title. */
    inspirationLink: "<sr>Analysis: </sr><title></title>",
    notSpecified: "Not specified",
    none: "None",
  },

  /** components/stories/generate-dialog.tsx */
  dialog: {
    connectionError:
      "We couldn't confirm the generation — the connection may have dropped. Check the version history, or try again: retrying the same request won't charge you twice.",
    fallbackError: "Something went wrong while generating. Please try again.",
    generated: "Generated.",
    generating: "Generating…",
    /** The trigger's accessible name while it runs ({context}: what it applies to). */
    generatingContext: "Generating {context}…",
    /** The trigger's accessible name ({label}: its text, {cost}: e.g. "5 credits"); also the confirm button. */
    withCost: "{label} · {cost}",
    withContextAndCost: "{label} {context} · {cost}",
    /** <o>: muted. */
    direction: "Direction <o>(optional)</o>",
    directionHint: "Tell the writer what to change. Your brief is always used.",
    directionCount: "{count} / {max} characters",
    cost: "Cost: <b>{cost}</b>",
    balanceUnavailable: "Balance unavailable",
    balance: "You have <b>{balance}</b>",
    runningTitle: "Generating… this usually takes under a minute.",
    runningBody:
      "You can close this window or leave the page and come back — the result appears in the version history. If it fails, your credits are refunded automatically.",
    close: "Close",
    cancel: "Cancel",
    /** {time}: minutes:seconds. */
    elapsed: "Elapsed {time}",
    insufficientTitle: "Not enough credits",
    /** <hint></hint>: how to get more credits (CreditTopUpHint). */
    insufficientBody: "This costs {cost} and you have {balance}. <hint></hint>",
  },

  /** components/stories/generation-processing.tsx */
  processing: {
    /** {label}: what is being written, e.g. "Writing the story". */
    title: "{label}…",
    slowTitle: "This is taking longer than usual",
    description:
      "This usually takes under a minute. This page updates on its own — you can also leave and come back. Other generations on this story are paused until it finishes.",
    slowDescription:
      "If the generation doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
    checking: "Checking…",
    checkAgain: "Check again",
  },

  /** components/stories/failed-generation.tsx */
  failed: {
    title: "The last generation didn't complete",
    /** {attempted}: e.g. "Rewriting Mara"; {failure}: why it failed; {outcome}: what it cost. */
    body: "{attempted}: {failure} {outcome} Your story is unchanged — you can try again.",
  },

  /** components/stories/restore-version-button.tsx */
  restore: {
    failed: "Couldn't restore this version. Please try again.",
    restored: "Version {number} is now the current version.",
    restoring: "Restoring…",
    makeCurrent: "Make current",
  },

  /** components/stories/version-history.tsx */
  history: {
    heading: "Version history",
    description: "Every generation is kept. View an earlier version to make it current again — that's free.",
    empty: "No generations yet.",
    listLabel: "Generations, newest first",
    limit: "Showing the latest {count} generations.",
    version: "Version {number}",
    inProgress: "In progress",
    failedAttempt: "Failed attempt",
    current: "Current",
    viewing: "Viewing",
    generating: "Generating",
    failed: "Failed",
    /** <direction></direction>: the user's direction, quoted. */
    direction: "<sr>Your direction: </sr>“<direction></direction>”",
    view: "View",
    /** The link's accessible name ({name}: e.g. "Version 2"). */
    viewLabel: "View {name}",
  },

  /** components/stories/episode-script-list.tsx */
  scripts: {
    heading: "Episode scripts",
    descriptions: {
      "no-outline":
        "This version of the story has no episode outline, so these scripts aren't listed in one. They're kept — open one to read it, or generate an outline to keep scripting.",
      "not-in-outline":
        "These episodes aren't in the current outline, so they aren't listed there. Their scripts are kept — open one to read it.",
      "read-only":
        "Scripts belong to the story, not to one version, so they're listed here while you view an earlier version. Open one to read it.",
      unreadable: "The story's current version can't be displayed, but your episode scripts are kept — open one to read it.",
    },
    episode: "Episode {number}",
    /** {title}: the outline's title for the episode. */
    episodeTitled: "Episode {number}: {title}",
    updated: "Updated <time>{date}</time>",
    writingScript: "Writing script",
    script: "Script",
  },

  /** components/stories/story-content.tsx — the headings and labels around the generated story. */
  content: {
    /** STORY_SECTIONS, by section id. */
    sections: {
      "story-overview": "Overview",
      "story-characters": "Characters",
      "story-world": "World",
      "story-arc": "Season arc",
      "story-episodes": "Episode outline",
    },
    heading: "Generated story",
    aiGenerated: "AI-generated",
    readOnlyNote: "Read-only — to change a part, regenerate it. Every generation is kept in the version history.",
    regenerateStoryTitle: "Regenerate the whole story?",
    sectionsLabel: "Generated story sections",
    overview: {
      logline: "Logline",
      title: "Title",
      genre: "Genre",
      tone: "Tone",
      audience: "Target audience",
      premise: "Premise",
      coreConflict: "Core conflict",
      centralQuestion: "Central dramatic question",
    },
    characters: {
      description: "The people who drive the story, and how they change.",
      personality: "Personality",
      motivation: "Motivation",
      goal: "Goal",
      weakness: "Fear / weakness",
      arc: "Arc",
      relationships: "Relationships",
      noRelationships: "No key relationships.",
      /** {name}: the character's name. */
      regenerateTitle: "Regenerate {name}?",
      regenerateDescription:
        "Rewrites this character to fit the rest of the story. Everything else stays the same, and the current version stays in the version history.",
    },
    world: {
      description: "Where the story happens and what shapes it.",
      setting: "Setting",
      socialEnvironment: "Social environment",
      context: "Important context",
      rules: "Rules of this world",
      noRules: "No special rules.",
    },
    arc: {
      description: "The season's shape, from the opening situation to the resolution.",
      beginning: "Beginning",
      turningPoints: "Major turning points",
      escalation: "Escalation",
      midpoint: "Midpoint",
      majorReversal: "Major reversal",
      climax: "Climax",
      resolution: "Resolution",
      unresolvedThreads: "Unresolved threads",
      noUnresolvedThreads: "Everything is resolved this season.",
    },
    episodes: {
      keptScripts: {
        one: "Your episode script is kept — it's listed under Episode scripts below.",
        other: "Your {count} episode scripts are kept — they're listed under Episode scripts below.",
      },
      emptyTitle: "No episode outline yet",
      /** {scriptCost}: e.g. "5 credits". */
      emptyEditable:
        "Plan {count} episodes from this story — a hook, conflict, key events, reveal and cliffhanger for each. Then write each episode's script from the outline ({scriptCost} each).",
      emptyReadOnly: "This version doesn't include an episode outline.",
      generateTitle: "Generate the episode outline",
      descriptionEditable:
        "{count} episodes. Write each episode's script from here ({scriptCost} each); open an episode to see its beats.",
      descriptionReadOnly: "{count} episodes. Open an episode to see its beats.",
      regenerateTitle: "Regenerate the episode outline?",
      mismatch: "Your brief now asks for {asked} episodes; this outline has {count}. Regenerate the outline to match.",
      listLabel: "Episodes",
    },
    episode: {
      /** <title></title>: the episode's title (AI output). */
      title: "<sr>Episode {number}: </sr><title></title>",
      writingScript: "Writing script",
      script: "Script",
      hook: "Hook",
      conflict: "Conflict",
      turningPoint: "Turning point",
      reveal: "Reveal",
      emotionalObjective: "Emotional objective",
      cliffhanger: "Cliffhanger",
      majorEvents: "Major events",
      noMajorEvents: "No major events listed.",
      regenerateNote: "Rewrites this outline entry only — the episode's script isn't changed.",
      regenerateTitle: "Regenerate the outline entry for episode {number}?",
      regenerateDescription:
        "Rewrites this episode's outline entry (summary, events and beats) to fit the episodes around it. Its script isn't changed. The other episodes stay the same, and the current version stays in the version history.",
      /** What the trigger applies to, after its text in the accessible name. */
      regenerateContext: "for episode {number}",
      writing: "Writing…",
      openScript: "Open script",
      writeScript: "Write script",
      /** After the script button's text, for screen readers. */
      forEpisode: "<sr> for episode {number}</sr>",
    },
  },

  /** components/stories/story-list.tsx */
  list: {
    label: "Stories, newest first",
    loadMoreFailed: "Couldn't load more stories. Please try again.",
    noMore: "No more stories.",
    loadedMore: { one: "Loaded {count} more story.", other: "Loaded {count} more stories." },
    loading: "Loading…",
    loadMore: "Load more",
    everything: "That's everything.",
    noProject: "No project",
    episodes: { one: "{count} episode", other: "{count} episodes" },
    updated: "Updated <time>{date}</time>",
  },

  /** app/(app)/dashboard/stories/page.tsx */
  listPage: {
    title: "Stories",
    /** {scriptCost}: e.g. "5 credits". */
    description:
      "Turn an idea into a structured short-drama series: overview, characters, world, season arc and episode outline. Episode scripts are written from a story's outline — open a story and pick an episode ({scriptCost} each).",
    newStory: "New story",
    loadFailed: "We couldn't load your stories. Please refresh to try again.",
    emptyTitle: "No stories yet",
    emptyDescription:
      "Start from a premise — or one of your analyses — and generate a story you can refine part by part. Then outline its episodes and write each episode's script from the outline ({scriptCost} each).",
    listHeading: "Your stories",
  },

  /** app/(app)/dashboard/stories/new/page.tsx */
  newPage: {
    title: "New story",
    description: "Describe your idea and how you want it told. You can edit the brief and regenerate any part later.",
    briefHeading: "Your brief",
    briefDescription: "Only the title and premise are required. Everything you enter here stays editable.",
    /** <title></title>: the analysis's title. */
    inspiration:
      "Using “<title></title>” as inspiration: the story borrows its structure and pacing, not its characters or plot.",
    youGetHeading: "What you'll get",
    youGet: {
      overview: { title: "Overview", description: "Logline, premise, core conflict and the central dramatic question." },
      characters: { title: "Characters", description: "Roles, motivations, goals, fears, relationships and arcs." },
      world: { title: "World", description: "Setting, social environment and the rules that matter." },
      arc: { title: "Season arc", description: "Turning points, midpoint, reversal, climax and what's left open." },
    },
    /** {outlineCost} per {outlineEpisodes} episodes; the others are each run's cost. */
    thenFromStory:
      "Then, from the story page: an episode-by-episode outline ({outlineCost} per {outlineEpisodes} episodes), each episode's script from its outline row ({scriptCost} each), and regenerating a single character ({characterCost}) or outline entry ({entryCost}).",
    aiDraft: "The story is an AI draft for you to develop. If a generation fails, your credits are refunded automatically.",
  },

  /** app/(app)/dashboard/stories/[id]/page.tsx */
  storyPage: {
    /** The page title when the story can't be read. */
    notFoundTitle: "Story not found",
    unavailableReason:
      "The Story Generator isn't available here: no AI provider is configured in this environment. Nothing will be charged.",
    runningReason: "A generation is already running for this story. Wait for it to finish, then try again.",
    announcement: {
      processing: "Generation in progress.",
      failed: "The last generation didn't complete.",
      current: "Version {number} is current.",
      draft: "Draft — nothing generated yet.",
    },
    /** <link></link>: the project's name. */
    project: "Project: <link></link>",
    updated: "Updated <time>{date}</time>",
    versionMissing: "That version isn't available — it may not have completed. Showing the current version.",
    viewing: "You're viewing version {number}",
    viewingWithCurrent: "You're viewing version {number} (the current version is {current})",
    viewingBody: "It's read-only. Make it current to keep working from it — that's free, and nothing is deleted.",
    backToCurrent: "Back to current version",
    unavailableTitle: "Story generation isn't available here",
    unavailableBody:
      "No AI provider is configured in this environment, so nothing can be generated. You can still edit your brief and browse versions. Nothing will be charged.",
    /** Under the generated story's heading. */
    metaCurrent: "Version {number} · current",
    metaReadOnly: "Version {number} (read-only)",
    unreadableTitle: "This version can't be displayed",
    unreadableBody: "It was saved in a format this version of the app can't read. Your other versions are unaffected.",
    draftTitle: "Nothing generated yet",
    /** {cost}: the story's; {scriptCost}: each episode script's. */
    draftBody:
      "Your brief is saved. Generate the story to get its overview, characters, world and season arc ({cost}); the episode outline is the next step, and each episode's script is written from its outline row ({scriptCost} each).",
    generateTitle: "Generate the story",
  },

  /** app/(app)/dashboard/stories/[id]/not-found.tsx */
  notFound: {
    title: "Story not found",
    description: "It may have been removed, or you may not have access to it.",
    back: "Back to Stories",
  },
};
