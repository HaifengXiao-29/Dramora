import type { Scene } from "@/lib/ai/schemas/episode";
import type { ProjectGenre, ProjectStatus } from "@/lib/projects/constants";

/**
 * Fictional sample content for the marketing mockups. Everything here is made
 * up and is always captioned as fictional/illustrative on the page.
 */

export type SampleScene = {
  number: number;
  location: string;
  time: "Day" | "Night";
  characters: string[];
  beats: { kind: "HOOK" | "SETUP" | "CONFLICT" | "ESCALATION" | "TURNING POINT" | "CLIFFHANGER"; line: string }[];
  visual: string;
  audio: string;
};

export const SAMPLE_SERIES = {
  title: "The Wrong Groom",
  genre: "revenge" satisfies ProjectGenre,
  status: "in_progress" satisfies ProjectStatus,
  season: 1,
  episodeCount: 10,
  /** Approximate episode length (one of lib/config/stories.ts EPISODE_LENGTHS). */
  episodeLengthSeconds: 90,
  /** The story version shown as current in the Story showcase. */
  currentVersion: 3,
  logline:
    "A bride handed divorce papers at her own wedding has one night to learn who forged them — before a stranger claims she married the wrong man.",
  cast: [
    { name: "Elena Shaw", role: "the bride", want: "the truth" },
    { name: "Mrs. Harlow", role: "the groom's mother", want: "her gone" },
    { name: "Mira", role: "the maid of honor", want: "to be forgiven" },
    { name: "Adrian", role: "a stranger", want: null },
  ],
  episodes: [
    {
      number: 1,
      title: "The Papers",
      hook: "Mid-vows, the groom's mother hands Elena divorce papers.",
      cliffhanger: "A stranger claims to be the real groom.",
    },
    {
      number: 2,
      title: "The Stranger",
      hook: "Adrian shows her a marriage licence with her name on it.",
      cliffhanger: "He knows her childhood name.",
    },
    {
      number: 3,
      title: "The Ledger",
      hook: "Elena slips into the Harlows' study to find the family ledger.",
      cliffhanger: "Her maid of honor's signature is on the forgery.",
    },
  ],
  /** Season arc beats, as the Story Generator labels them. */
  arc: [
    { label: "Beginning", beat: "Elena is handed divorce papers at her own wedding." },
    { label: "Midpoint", beat: "The forger is someone she trusts." },
    { label: "Climax", beat: "Elena confronts the Harlows with the family ledger." },
  ],
} as const;

export const SAMPLE_SCENES: SampleScene[] = [
  {
    number: 1,
    location: "Wedding hall",
    time: "Day",
    characters: ["Elena", "Mrs. Harlow"],
    beats: [{ kind: "HOOK", line: "Mid-vows, the groom's mother hands Elena divorce papers." }],
    visual: "Wide on the altar; push in on the envelope",
    audio: "The organ stops mid-phrase",
  },
  {
    number: 2,
    location: "Bridal suite",
    time: "Day",
    characters: ["Elena", "Mira"],
    beats: [{ kind: "SETUP", line: "The family gives her until morning to sign and leave." }],
    visual: "Mirror two-shot; the dress still on",
    audio: "Muffled reception music",
  },
  {
    number: 3,
    location: "Wedding hall",
    time: "Night",
    characters: ["Elena", "Mrs. Harlow"],
    beats: [{ kind: "CONFLICT", line: "The signatures don't match." }],
    visual: "Close on the ink under chandelier light",
    audio: "Candles hiss in an empty hall",
  },
  {
    number: 4,
    location: "Hotel corridor",
    time: "Night",
    characters: ["Elena", "Mira"],
    beats: [
      { kind: "ESCALATION", line: "Her maid of honor knew all along." },
      { kind: "TURNING POINT", line: "The papers were forged by someone she trusts." },
    ],
    visual: "Handheld follow; Mira won't meet her eyes",
    audio: "Footsteps on carpet; a lift chime",
  },
  {
    number: 5,
    location: "Hotel steps",
    time: "Night",
    characters: ["Elena", "Adrian"],
    beats: [{ kind: "CLIFFHANGER", line: "A stranger: “I'm the man you were supposed to marry.”" }],
    visual: "Wide on the steps, slow push to Adrian",
    audio: "Rain on stone; the music cuts out",
  },
];

/** Scene 3 of episode 1 as a script (used by the hero board). */
export const SCENE_3 = {
  heading: "SCENE 3 — WEDDING HALL — NIGHT",
  blocks: [
    { kind: "VISUAL", text: "Chairs stacked, candles guttering. Elena, still in her wedding dress, hasn't touched the pen." },
    { character: "MRS. HARLOW", text: "Sign tonight, and you leave with your dignity." },
    { kind: "ACTION", text: "Elena lifts the page toward the chandelier." },
    { character: "ELENA", text: "These aren't his signatures." },
  ] as const,
  fields: { emotion: "Humiliation → suspicion", visual: SAMPLE_SCENES[2].visual, transition: "Cut to" },
};

/**
 * Episode 1 as the Episode Generator stores it (episode showcase): the
 * episode-level fields, and scene 5 in the real package shape (typed against
 * the generator's schema, so the mockup can't drift from the product).
 * Location, time, characters, visual and audio come from the scene list, so
 * the screenplay and the breakdown agree.
 */
export const EPISODE_1_SCRIPT = {
  title: SAMPLE_SERIES.episodes[0].title,
  objective: "Break Elena's wedding and plant the question of who forged the papers.",
  openingHook: SAMPLE_SERIES.episodes[0].hook,
  endingCliffhanger: SAMPLE_SERIES.episodes[0].cliffhanger,
  /** Version shown as current in the showcase. */
  currentVersion: 2,
} as const;

export const SCENE_5 = {
  number: 5,
  location: SAMPLE_SCENES[4].location,
  timeOfDay: "night",
  characters: SAMPLE_SCENES[4].characters,
  summary: "Alone on the hotel steps, Elena meets a stranger who says he is her real groom.",
  lines: [
    { kind: "action", character: null, direction: null, text: "Rain. Elena alone on the steps, the papers soaking in her hand." },
    {
      kind: "action",
      character: null,
      direction: null,
      text: "A car door. A man in a dark suit steps out of the rain and stops one step below her.",
    },
    { kind: "dialogue", character: "Adrian", direction: "quiet, certain", text: "You're Elena Shaw." },
    { kind: "dialogue", character: "Elena", direction: "guarded", text: "Who are you?" },
    { kind: "dialogue", character: "Adrian", direction: null, text: "I'm the man you were supposed to marry." },
  ],
  visualDirection: SAMPLE_SCENES[4].visual,
  audioDirection: SAMPLE_SCENES[4].audio,
  transition: "Cut to black",
  sceneHook: "A claim she can't disprove.",
} satisfies Scene;

/** The reference drama studied in the Analyzer showcase (fictional). */
export const REFERENCE_DRAMA = {
  title: "Signed in Rain (sample)",
  transcript: [
    { time: "0:00", text: "Rain. A courier is pushed out of a black car onto the curb.", bracket: "HOOK" },
    { time: "0:03", text: "VANCE: Sign it, and your father's debt disappears.", bracket: "HOOK" },
    { time: "0:08", text: "NORA: A marriage contract? I don't even know you.", bracket: "HOOK" },
    { time: "0:15", text: "She signs on the wet hood of the car.", bracket: null },
    { time: "0:41", text: "An office. Vance explains the debt again to his lawyer.", bracket: null },
    { time: "1:12", text: "The rear window lowers. The passenger is Theo, her ex-fiancé.", bracket: "TWIST" },
    { time: "1:18", text: "THEO: Hello, Nora.", bracket: "CLIFFHANGER" },
  ],
  analysis: {
    overview: {
      sourceKind: "transcript",
      genre: "romance",
      premise:
        "A courier signs a stranger's marriage contract to clear her father's debt — then finds her ex-fiancé waiting in the car.",
    },
    hook: "The opening appears to rely on a forced deal in the first line: she is cornered before we learn her name.",
    structure: ["Setup", "Inciting incident", "Rising action", "Turning point", "Climax", "Ending"],
    characters: [
      "Nora — protagonist — wants her father out of debt",
      "Vance — antagonist — wants her signature; why is withheld",
      "Theo — her ex-fiancé — allegiance unknown",
    ],
    pacing: "Fast open; the office scene slows the middle; the final seconds accelerate into the reveal.",
    retention: "A likely retention mechanism is the question left by the final shot: who is the contract really for?",
    emotionalBeats: ["Sympathy", "Curiosity", "Anger", "Anticipation"],
    weakSpot: "The office scene appears to repeat what the opening already established.",
  },
} as const;

/** Example project rows for the simplified live Projects screen. */
export const SAMPLE_PROJECTS: { name: string; genre: ProjectGenre; status: ProjectStatus }[] = [
  { name: "The Wrong Groom", genre: "revenge", status: "in_progress" },
  { name: "Second Wife, First Love", genre: "romance", status: "draft" },
  { name: "The Quiet Inheritance", genre: "family", status: "completed" },
];
