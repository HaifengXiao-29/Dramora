import type { COMMERCIAL_ELEMENTS, EMOTIONS } from "@/lib/ai/schemas/drama-analysis";
import type { AnalysisStatus } from "@/lib/db/analyses";

/**
 * English copy: `app.analyzer` — the Drama Analyzer (剧集拆解) pages and components (review item R-14, phase 2).
 *
 * Only the interface around an analysis: the analysis itself (AI output), its
 * title and the pasted source text are data and are shown as stored. Server
 * messages (describeFailure, the action's answers) are phase 3.
 */
export const analyzer = {
  /** An analysis's status (STATUS_LABELS, components/analyzer/labels.ts). */
  statuses: {
    processing: "Analyzing",
    completed: "Completed",
    failed: "Failed",
  } satisfies Record<AnalysisStatus, string>,
  /** The analysis schema's commercial elements (COMMERCIAL_ELEMENT_LABELS). */
  commercialElements: {
    high_concept: "High-concept premise",
    emotional_trigger: "Emotional trigger",
    wish_fulfillment: "Wish fulfillment",
    revenge: "Revenge / payback",
    romance_tension: "Romance tension",
    status_reversal: "Status reversal",
    secret: "Secrets",
    misunderstanding: "Misunderstanding",
    family_conflict: "Family conflict",
    cliffhanger_potential: "Cliffhanger potential",
  } satisfies Record<(typeof COMMERCIAL_ELEMENTS)[number], string>,
  /** The analysis schema's emotions (EMOTION_LABELS). */
  emotions: {
    curiosity: "Curiosity",
    surprise: "Surprise",
    anger: "Anger",
    sympathy: "Sympathy",
    anticipation: "Anticipation",
    satisfaction: "Satisfaction",
    tension: "Tension",
    fear: "Fear",
    joy: "Joy",
    sadness: "Sadness",
    relief: "Relief",
  } satisfies Record<(typeof EMOTIONS)[number], string>,
  /** What an analysis cost (creditOutcome); {amount} is a credit amount ("10 credits"). */
  creditOutcome: {
    notChargedLabel: "Not charged",
    notChargedDescription: "You weren't charged for this analysis — any credits taken were refunded.",
    refundPendingLabel: "Refund pending",
    refundPendingDescription: "A refund of {amount} for this analysis is pending and is retried automatically.",
    processingDescription: "{amount} charged. They're refunded automatically if the analysis doesn't finish.",
    chargedDescription: "{amount} charged.",
  },

  /** The analyzer page (app/(app)/dashboard/analyzer/page.tsx). */
  page: {
    /** Metadata title. */
    title: "Analyzer",
    heading: "Drama Analyzer",
    description: "Paste a short drama to see how it hooks viewers, how it's built, and why people keep watching.",
    newTitle: "New analysis",
    newDescription: "Paste a script, transcript or synopsis. The analysis is saved to your history.",
    retryNotice: "We restored the text from your failed analysis. Review it and try again.",
    /** {title} is the earlier analysis's title, {cost} a credit amount. */
    rerunNotice:
      "We copied the details and text of “{title}”. Running it again is a new analysis that costs {cost}; the earlier one stays in your history.",
    coversHeading: "What you'll get",
    covers: {
      hook: { title: "Hook & premise", description: "What grabs attention in the first seconds, and why." },
      structure: { title: "Story structure", description: "Setup to cliffhanger on a timeline, with missing beats marked." },
      characters: { title: "Characters", description: "Roles, goals, motivations, conflicts and arcs." },
      retention: { title: "Retention", description: "Curiosity gaps, reveals, reversals and episode-ending hooks." },
      pacing: { title: "Pacing & emotion", description: "Where it speeds up or drags, and the emotions it targets." },
      patterns: { title: "Reusable patterns", description: "Observations turned into patterns you can write with." },
    },
    coversNote:
      "The analysis is an AI interpretation, not a guarantee of performance. If it fails, your credits are refunded automatically.",
    historyTitle: "History",
    historyDescription: "Your previous analyses, newest first.",
    historyLoadFailed: "We couldn't load your analyses. Please refresh to try again.",
  },

  /** One analysis (app/(app)/dashboard/analyzer/[id]/page.tsx). */
  detail: {
    /** Announced (sr-only) when the page renders. */
    statusAnnouncements: {
      processing: "Analysis in progress.",
      completed: "Analysis complete.",
      failed: "Analysis failed.",
    } satisfies Record<AnalysisStatus, string>,
    writeStory: "Write a story inspired by this",
    /** {cost} is a credit amount. */
    runAgain: "Run again · {cost}",
    /** Read after "Run again · …" (sr-only, after a space). */
    runAgainNew: "(a new analysis)",
    newAnalysis: "New analysis",
    aiNote: "AI analysis — interpretations, not guarantees.",
    unreadableTitle: "This analysis can't be displayed",
    unreadableDescription: "It was saved in a format this version of the app can't read. Your other analyses are unaffected.",
    asideLabel: "Analysis details",
    contentsHeading: "On this page",
    failedTitle: "This analysis didn't complete",
    tryAgain: "Try again",
    details: {
      title: "Details",
      created: "Created",
      source: "Source",
      genre: "Genre",
      genreNone: "Not specified",
      project: "Project",
      projectNone: "None",
      credits: "Credits",
    },
  },

  /** app/(app)/dashboard/analyzer/[id]/not-found.tsx (its title is also the missing analysis's metadata title). */
  notFound: {
    title: "Analysis not found",
    description: "It may have been removed, or you may not have access to it.",
    back: "Back to Analyzer",
  },

  /** The headings and labels around an analysis (components/analyzer/analysis-report.tsx). */
  report: {
    /** REPORT_SECTIONS, by section. */
    sections: {
      overview: "Overview",
      structure: "Story structure",
      characters: "Characters",
      retention: "Retention",
      pacing: "Pacing",
      commercial: "Commercial elements",
      emotionalBeats: "Emotional beats",
      patterns: "Patterns & weaknesses",
      limitations: "About this analysis",
    },
    noneIdentified: "None identified.",
    overview: {
      title: "Title",
      genre: "Genre",
      premise: "Premise",
      targetAudience: "Target audience",
      summary: "Summary",
    },
    structure: {
      description: "The story's beats in order. Beats the source doesn't reach are marked.",
      notPresent: "Not present in the source",
      steps: {
        openingHook: "Opening hook",
        setup: "Setup",
        incitingIncident: "Inciting incident",
        centralConflict: "Central conflict",
        escalation: "Escalation",
        midpoint: "Midpoint",
        majorReversal: "Major reversal",
        climax: "Climax",
        ending: "Ending",
        cliffhanger: "Cliffhanger",
      },
    },
    characters: {
      description: "The characters who drive the story.",
      goal: "Goal",
      motivation: "Motivation",
      conflict: "Conflict",
      relationships: "Relationships",
      arc: "Arc",
    },
    retention: {
      description: "Why viewers may keep watching.",
      openingMechanism: "Opening retention mechanism",
      lists: {
        curiosityGaps: "Curiosity gaps",
        emotionalPeaks: "Emotional peaks",
        conflictEscalation: "Conflict escalation",
        reveals: "Reveals",
        reversals: "Reversals",
        cliffhangers: "Cliffhangers",
        episodeEndingHooks: "Episode-ending hooks",
      },
    },
    pacing: {
      description: "Where the story accelerates and where it slows down.",
      sceneDensity: "Scene density",
      informationDensity: "Information density",
      conflictFrequency: "Conflict frequency",
      emotionalProgression: "Emotional progression",
      slowSections: "Slow sections",
      weakSections: "Potentially weak sections",
    },
    commercial: {
      description: "Short-drama characteristics the story appears to use.",
      none: "No distinct short-drama commercial elements were identified.",
    },
    emotionalBeats: {
      description: "Key moments, in story order, and the emotion each one likely targets.",
      none: "No distinct emotional beats were identified.",
    },
    patterns: {
      description: "Observations turned into patterns you can write with, and what may hold the story back.",
      reusable: "Reusable patterns",
      weaknesses: "Weaknesses",
    },
    limitations: {
      disclaimer:
        "This is an AI interpretation of the text you provided. It can miss context and isn't a prediction of how the drama will perform.",
    },
  },

  /** The submitted text on an analysis (components/analyzer/source-text.tsx). */
  sourceText: {
    /** The disclosure's summary; {kind} is the source kind (lowercase in English), {count} the formatted length. */
    summary: "Source text <meta>({kind}, {count} characters)</meta>",
    /** The scrollable text's accessible name. */
    region: "Source text",
  },

  /** While an analysis runs (components/analyzer/processing-state.tsx). */
  processing: {
    title: "Still analyzing",
    description:
      "This usually takes under a minute. This page updates on its own — you can also leave and come back from your history.",
    slowTitle: "This is taking longer than usual",
    slowDescription:
      "If the analysis doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
    checking: "Checking…",
    checkAgain: "Check again",
  },

  /** The user's analyses (components/analyzer/analysis-history.tsx). */
  history: {
    loadFailed: "Couldn't load more analyses. Please try again.",
    noMore: "No more analyses.",
    loaded: { one: "Loaded {count} more analysis.", other: "Loaded {count} more analyses." },
    emptyTitle: "No analyses yet",
    emptyDescription: "Analyses you run appear here, so you can come back to them any time.",
    listLabel: "Analyses, newest first",
    loading: "Loading…",
    loadMore: "Load more",
    end: "That's everything.",
    noProject: "No project",
  },

  /** The analyzer form (components/analyzer/analyzer-form.tsx); {min} / {max} / counts are formatted numbers. */
  form: {
    /** Shown while the request runs: what the analysis covers (not progress). */
    looksAtTitle: "What the analysis looks at",
    looksAt: {
      hook: "The opening hook and why it holds attention",
      structure: "Story structure, from setup to cliffhanger",
      characters: "Characters, goals and relationships",
      retention: "Retention mechanisms: curiosity gaps, reveals, reversals",
      pacing: "Pacing and emotional beats",
      commercial: "Short-drama commercial elements and reusable patterns",
    },
    /** {time} is minutes:seconds. */
    elapsed: "Elapsed {time}",
    connectionError:
      "We couldn't confirm your analysis — the connection may have dropped. Try again: resubmitting the same text won't charge you twice.",
    titleRequired: "Give the drama a title.",
    sourceTooShort: "Paste at least {min} characters so there's a story to analyze.",
    sourceTooLong: "Keep the text under {max} characters.",
    unavailableTitle: "The analyzer isn't available here",
    unavailableDescription:
      "No AI provider is configured in this environment, so analyses can't run. Nothing will be charged.",
    legend: "Drama details",
    titleLabel: "Title",
    titlePlaceholder: "e.g. Signed in Rain, episodes 1–3",
    sourceKindLabel: "What are you pasting?",
    genreLabel: "Genre <optional>(optional)</optional>",
    genreNone: "Not specified",
    projectLabel: "Project <optional>(optional)</optional>",
    projectNone: "No project",
    projectHint: "Keep this analysis with one of your projects.",
    noProjectsHint:
      "You don't have any projects yet. <link>Create a project</link> to keep analyses together, or analyze without one.",
    sourceLabel: "Script, transcript or story",
    sourceHint:
      "Paste the text of one or more episodes, a transcript, or a synopsis — at least {min} and up to {max} characters. Video links can't be analyzed.",
    sourcePlaceholder: "Paste your short drama script, transcript, or story here...",
    counter: "{length} / {max} characters",
    counterOver: "{length} / {max} characters · {over} over the limit",
    counterShort: "{length} / {max} characters · {needed} more needed",
    overLimit: "The text is over the character limit.",
    longEnough: "The text is long enough to analyze.",
    notEnoughTitle: "Not enough credits",
    /**
     * {cost} is a credit amount ("10 credits"), {balance} a bare number; <hint></hint> is where
     * the follow-up goes (CreditTopUpHint: how to get more credits).
     */
    notEnoughLead: "An analysis costs {cost} and you have {balance}. <hint></hint>",
    /** {amount} is a credit amount. */
    cost: "Cost: <amount>{amount}</amount>",
    balance: "You have <amount>{amount}</amount>",
    balanceUnavailable: "Balance unavailable",
    /** {cost} is a credit amount. */
    submit: "Analyze drama · {cost}",
    analyzing: "Analyzing…",
    pendingStatus: "Analyzing — this usually takes under a minute. Don't close this tab.",
  },
};
