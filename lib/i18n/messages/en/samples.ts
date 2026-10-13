import type { TimeOfDay } from "@/lib/config/episodes";
import type { ProjectGenre, ProjectStatus } from "@/lib/projects/constants";

/**
 * English copy: the `samples` namespace (review item R-14) — the fictional
 * sample series of the marketing mockups (components/marketing/sample-production.ts)
 * and the words of the sections that show it: the hero board, "Live today"
 * and the Analyzer, Story and Episode showcases.
 *
 * Ids, numbers, enum values (genres, statuses, times of day, beat kinds) and
 * the screenplay format's own markers (components/marketing/kit/screenplay.tsx)
 * are not here: they are the same in every language.
 */
export const samples = {
  /** The fictional series and reference drama; the structure lives in sample-production.ts. */
  production: {
    series: {
      title: "The Wrong Groom",
      logline:
        "A bride handed divorce papers at her own wedding has one night to learn who forged them — before a stranger claims she married the wrong man.",
      /** `short`: the name in scene lists and the script; `want`: what the cast line says they want. */
      cast: {
        elena: { name: "Elena Shaw", short: "Elena", role: "the bride", want: "the truth" },
        harlow: { name: "Mrs. Harlow", short: "Mrs. Harlow", role: "the groom's mother", want: "her gone" },
        mira: { name: "Mira", short: "Mira", role: "the maid of honor", want: "to be forgiven" },
        /** No `want`: not yet revealed. */
        adrian: { name: "Adrian", short: "Adrian", role: "a stranger" },
      },
      episodes: {
        e1: {
          title: "The Papers",
          hook: "Mid-vows, the groom's mother hands Elena divorce papers.",
          cliffhanger: "A stranger claims to be the real groom.",
        },
        e2: {
          title: "The Stranger",
          hook: "Adrian shows her a marriage licence with her name on it.",
          cliffhanger: "He knows her childhood name.",
        },
        e3: {
          title: "The Ledger",
          hook: "Elena slips into the Harlows' study to find the family ledger.",
          cliffhanger: "Her maid of honor's signature is on the forgery.",
        },
      },
      /** Season arc beats, as the Story Generator labels them. */
      arc: {
        beginning: { label: "Beginning", beat: "Elena is handed divorce papers at her own wedding." },
        midpoint: { label: "Midpoint", beat: "The forger is someone she trusts." },
        climax: { label: "Climax", beat: "Elena confronts the Harlows with the family ledger." },
      },
    },
    /** Episode 1's scenes. `beats` is keyed by the beat kind (an enum value, the same in every language). */
    scenes: {
      s1: {
        location: "Wedding hall",
        beats: { HOOK: "Mid-vows, the groom's mother hands Elena divorce papers." },
        visual: "Wide on the altar; push in on the envelope",
        audio: "The organ stops mid-phrase",
      },
      s2: {
        location: "Bridal suite",
        beats: { SETUP: "The family gives her until morning to sign and leave." },
        visual: "Mirror two-shot; the dress still on",
        audio: "Muffled reception music",
      },
      s3: {
        location: "Wedding hall",
        beats: { CONFLICT: "The signatures don't match." },
        visual: "Close on the ink under chandelier light",
        audio: "Candles hiss in an empty hall",
      },
      s4: {
        location: "Hotel corridor",
        beats: {
          ESCALATION: "Her maid of honor knew all along.",
          "TURNING POINT": "The papers were forged by someone she trusts.",
        },
        visual: "Handheld follow; Mira won't meet her eyes",
        audio: "Footsteps on carpet; a lift chime",
      },
      s5: {
        location: "Hotel steps",
        beats: { CLIFFHANGER: "A stranger: “I'm the man you were supposed to marry.”" },
        visual: "Wide on the steps, slow push to Adrian",
        audio: "Rain on stone; the music cuts out",
      },
    },
    /** Scene 3 as a script (the hero board). */
    scene3: {
      visual: "Chairs stacked, candles guttering. Elena, still in her wedding dress, hasn't touched the pen.",
      harlowLine: "Sign tonight, and you leave with your dignity.",
      action: "Elena lifts the page toward the chandelier.",
      elenaLine: "These aren't his signatures.",
      emotion: "Humiliation → suspicion",
      transition: "Cut to",
    },
    episode1: {
      objective: "Break Elena's wedding and plant the question of who forged the papers.",
    },
    /** Scene 5 in the Episode Generator's package shape (the Episode showcase). */
    scene5: {
      summary: "Alone on the hotel steps, Elena meets a stranger who says he is her real groom.",
      lines: {
        rain: "Rain. Elena alone on the steps, the papers soaking in her hand.",
        arrival: "A car door. A man in a dark suit steps out of the rain and stops one step below her.",
        name: "You're Elena Shaw.",
        question: "Who are you?",
        claim: "I'm the man you were supposed to marry.",
      },
      /** Delivery directions of the dialogue lines. */
      directions: { name: "quiet, certain", question: "guarded" },
      transition: "Cut to black",
      sceneHook: "A claim she can't disprove.",
    },
    /** The reference drama studied in the Analyzer showcase (fictional). */
    reference: {
      title: "Signed in Rain (sample)",
      transcript: {
        curb: "Rain. A courier is pushed out of a black car onto the curb.",
        offer: "VANCE: Sign it, and your father's debt disappears.",
        refusal: "NORA: A marriage contract? I don't even know you.",
        signing: "She signs on the wet hood of the car.",
        office: "An office. Vance explains the debt again to his lawyer.",
        window: "The rear window lowers. The passenger is Theo, her ex-fiancé.",
        greeting: "THEO: Hello, Nora.",
      },
      premise:
        "A courier signs a stranger's marriage contract to clear her father's debt — then finds her ex-fiancé waiting in the car.",
      hook: "The opening appears to rely on a forced deal in the first line: she is cornered before we learn her name.",
      structure: {
        setup: "Setup",
        incitingIncident: "Inciting incident",
        risingAction: "Rising action",
        turningPoint: "Turning point",
        climax: "Climax",
        ending: "Ending",
      },
      characters: {
        nora: "Nora — protagonist — wants her father out of debt",
        vance: "Vance — antagonist — wants her signature; why is withheld",
        theo: "Theo — her ex-fiancé — allegiance unknown",
      },
      pacing: "Fast open; the office scene slows the middle; the final seconds accelerate into the reveal.",
      retention: "A likely retention mechanism is the question left by the final shot: who is the contract really for?",
      emotionalBeats: {
        sympathy: "Sympathy",
        curiosity: "Curiosity",
        anger: "Anger",
        anticipation: "Anticipation",
      },
      weakSpot: "The office scene appears to repeat what the opening already established.",
    },
    /** Example project names for the simplified Projects screen (the first is the series' title). */
    projects: {
      secondWife: "Second Wife, First Love",
      quietInheritance: "The Quiet Inheritance",
    },
  },

  /** Display names keyed by ProjectGenre (the English equals lib/projects/constants.ts PROJECT_GENRES). */
  genres: {
    romance: "Romance",
    revenge: "Revenge",
    family: "Family",
    mystery: "Mystery",
    thriller: "Thriller",
    comedy: "Comedy",
    fantasy: "Fantasy",
    sci_fi: "Sci-Fi",
    crime: "Crime",
    historical: "Historical",
    other: "Other",
  } satisfies Record<ProjectGenre, string>,
  /** Display names keyed by ProjectStatus (the English equals PROJECT_STATUSES). */
  projectStatuses: {
    draft: "Draft",
    in_progress: "In progress",
    completed: "Completed",
    archived: "Archived",
  } satisfies Record<ProjectStatus, string>,
  /**
   * Times of day in the breakdowns, keyed by the product's TimeOfDay (the English equals
   * lib/config/episodes.ts TIMES_OF_DAY). The screenplay heading keeps the product's own word.
   */
  timeOfDay: { day: "Day", night: "Night" } satisfies Partial<Record<TimeOfDay, string>>,
  /** Beat kinds as the hero board's structure shows them, keyed by kind. */
  beatKinds: {
    HOOK: "HOOK",
    SETUP: "SETUP",
    CONFLICT: "CONFLICT",
    ESCALATION: "ESCALATION",
    "TURNING POINT": "TURNING POINT",
    CLIFFHANGER: "CLIFFHANGER",
  },

  /** Words several mockups share. */
  common: {
    simplifiedView: "Simplified view",
    /** The spec rows beside each showcase. */
    spec: { input: "Input", output: "Output", cost: "Cost" },
    /** A version pill, e.g. "Version 3 · Current". */
    currentVersion: "Version {version} · Current",
    /** {number}: zero-padded in English ("Ep. 01"). */
    episodeShort: "Ep. {number}",
    episodeCount: { one: "{count} episode", other: "{count} episodes" },
    sceneCount: { one: "{count} scene", other: "{count} scenes" },
    sceneOf: "Scene {number} of {count}",
    hook: "Hook",
    cliffhanger: "Cliffhanger",
    characters: "Characters",
    transition: "Transition",
  },

  /** The hero's concept board (components/marketing/hero-board.tsx). */
  heroBoard: {
    meta: "Sample series · fictional",
    /** Keyed by the release status of the stages the board depicts (all live). */
    caption: {
      live: "Design concept of the workspace, open on a scene. Projects, stories, episode outlines, episode scripts and production breakdowns are all live today; in the app they're separate pages. The sample series is fictional.",
    },
    breadcrumb: "Projects / {title} / Season {season} /",
    breadcrumbEpisode: "Ep. {number} /",
    scene: "Scene {number}",
    /** {scenes}: common.sceneCount. */
    episodeOf: "Ep. {number} of {count} · {scenes}",
    project: "Project",
    /** {episodes}: common.episodeCount. */
    season: "Season {season} · {episodes}",
    moreEpisodes: "+ {count} more",
    episodeTitle: "Ep. {number} — {title}",
    structure: "Episode {number} — Structure",
    sceneShort: "Sc. {number}",
    fields: { emotion: "Emotion", visual: "Visual" },
    seasonStrip: "Season {season}",
    cliffhangers: "Each episode ends on a cliffhanger",
  },

  /** SC. 03, what is live today (components/marketing/live-today.tsx). */
  liveToday: {
    slug: "Live today",
    heading: "Open a project today.",
    body: "Projects are live: create one per series, give it a description, a genre and a status, and see every credit added or used in your credit history. Analyses and stories can be kept with their project, and each project lists its stories' episode scripts.",
    genres: "Genres",
    statuses: "Statuses",
    caption: "Simplified rendering of the live Projects and Credits screens. Project names are examples.",
    projects: "Projects",
    columns: { name: "Name", genre: "Genre", status: "Status" },
    credits: "Credits",
    /** Ledger labels keyed by credit transaction type (the English equals lib/credits/types.ts CREDIT_TRANSACTION_LABELS). */
    ledger: { initial_grant: "Welcome credits" },
  },

  /** SC. 04, the Drama Analyzer (components/marketing/analyzer-showcase.tsx). */
  analyzer: {
    heading: "Study why a short drama holds attention.",
    /** Keyed by the stage's release status (the section renders only while live). {tool}: the tool's name. */
    intro: {
      live: "Paste the script, transcript or synopsis of a short drama you're studying — or your own draft. The {tool} can break it into hook, premise, characters, conflict, structure, twists, cliffhangers, emotional beats, pacing and likely retention mechanisms.",
    },
    note: "It reports interpretation, not scores — “a likely retention mechanism is…”, never a virality number. Each analysis is saved to your history, and to a project if you choose one.",
    spec: {
      input: "Pasted text, {min}–{max} characters — no links, scraping or video uploads.",
      output:
        "Overview · Structure · Characters · Retention · Pacing · Short-drama elements · Emotional beats · Patterns · Weak spots",
      /** {cost}: the stage's cost (formatStageCost). */
      cost: "{cost}, shown before you run it. Refunded if an analysis fails.",
    },
    caption: "Simplified rendering of the live {tool} report. The sample drama and its analysis are fictional.",
    /** The report's header line. */
    meta: "{source} · {genre} · {credits} credits",
    completed: "Completed",
    labels: {
      overview: "Overview",
      openingHook: "Opening hook",
      structure: "Story structure",
      retention: "Retention",
      emotionalBeats: "Emotional beats",
    },
    /** <phone>: shown on phones only (they skip the structure). */
    more: "+ <phone>Story structure · </phone>Characters · Pacing · Short-drama elements · Reusable patterns · Weak spots",
  },

  /** SC. 05, the Story Generator (components/marketing/story-showcase.tsx). */
  story: {
    /** {story}, {episodes}: the two stages' names. */
    slug: "{story} & {episodes}",
    heading: "Turn a premise into a season.",
    /** Keyed by the stage's release status (the section renders only while live). */
    intro: {
      live: "Write a short brief — or start from one of your analyses, which lends its storytelling patterns, not its plot. The {tool} can draft a story bible — logline, premise, characters and relationships, world and season arc — then an episode-by-episode outline, each episode with a hook, a conflict, major events and a cliffhanger.",
    },
    body: "Regenerate the whole story, one character, the outline or a single episode, with a short direction if you like. Every completed generation is saved as a version; restore any recent one from the version history.",
    spec: {
      input:
        "Your premise, genre, tone, audience, platform and {min}–{max} episodes — optionally one of your analyses as inspiration.",
      output: "Logline · Premise · Characters · World · Season arc · Episode outline",
      /** {story}: the story's cost; {outline}: outlineCost; {regeneration}: regenerationCost. */
      cost: "{story} · {outline} · {regeneration}. Shown before you run it; refunded if a generation fails.",
    },
    /** How outlines are charged: per started block of {block} episodes (lib/config/credits.ts). */
    outlineCost: {
      /** Every outline fits in one block. */
      single: "{cost} per outline",
      /** Outlines take at most two blocks. */
      twoBlocks: "{cost} per outline of up to {block} episodes, {maxCost} for {next}–{max}",
      blocks: "{cost} per started block of {block} outlined episodes",
    },
    regenerationCost: {
      same: "{cost} to regenerate one character or episode",
      different: "{character} to regenerate one character, {episode} one episode",
    },
    /** A cast member's line, after their name. English capitalizes the role. */
    castLine: {
      known: "{role} — wants {want}",
      unknown: "{role} — wants: not yet revealed",
    },
    caption: "Simplified rendering of the live {tool} workspace. The sample story is fictional.",
    labels: {
      logline: "Logline",
      seasonArc: "Season arc",
      outline: "Episode outline",
    },
    moreEpisodes: { one: "{count} more episode", other: "{count} more episodes" },
    /** <phone>: phones only; <wide>: from sm up. {phoneMore}, {wideMore}: moreEpisodes. */
    more: "+ <phone>Season arc · {phoneMore} · </phone><wide>{wideMore} · </wide>Premise · Core conflict · World · Version history",
  },

  /** SC. 06, the Episode Generator (components/marketing/episodes-showcase.tsx). */
  episodes: {
    /** {scenes}, {production}: the two stages' names. */
    slug: "{scenes} & {production}",
    heading: "Every episode, broken down to the scene.",
    /** Keyed by the stage's release status (the section renders only while live). */
    intro: {
      live: "Pick any episode of your story's outline. The {tool} can write it as a short-drama script — an opening hook, short scenes with location, time of day, characters, action, dialogue with delivery notes, visual and audio direction, transitions and scene hooks, and a cliffhanger ending. Read it as a screenplay, or as a per-scene production breakdown for your crew.",
    },
    body: "Rewrite the whole episode or a single scene, with a short direction if you like, or edit the screenplay yourself. Every completed change is saved as a version — restore any recent one from the version history — and copy the script or export it as .txt or .json.",
    spec: {
      input: "One episode from your story's current outline, with an optional direction of up to {max} characters.",
      output:
        "Objective · Opening hook · {min}–{max} scenes · Dialogue with delivery · Visual and audio direction · Cliffhanger · Production breakdown",
      /** {cost}: the episode script's cost; {sceneCost}: one scene's regeneration. */
      cost: "{cost} · {sceneCost} to regenerate one scene · edits are free. Shown before you run it; refunded if a generation fails.",
    },
    caption:
      "Simplified rendering of the live {tool}: one scene as screenplay, beside its fields. The sample script is fictional.",
    breakdownLabel: "Production breakdown",
    breakdownCaption:
      "Simplified rendering of the production breakdown, included with every episode script. {brand} writes scripts; it doesn't generate video, voices or images.",
    episodeTitle: "Episode {number} — {title}",
    labels: {
      objective: "Objective",
      openingHook: "Opening hook",
      endingCliffhanger: "Ending cliffhanger",
    },
    screenplay: "Screenplay",
    sceneBreakdown: "Scene {number} — breakdown",
    fields: {
      location: "Location",
      time: "Time",
      visual: "Visual direction",
      audio: "Audio direction",
      sceneHook: "Scene hook",
    },
    more: "+ Scenes {first}–{last} · Rewrite the episode or one scene · Edit · Copy · Export .txt / .json · Version history",
    /** {scenes}: common.sceneCount. */
    breakdownMeta: "· Production breakdown · {scenes}",
    scene: "Scene",
  },
};
