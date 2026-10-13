import { sceneHeadingText } from "@/components/marketing/kit/screenplay";
import type { Scene } from "@/lib/ai/schemas/episode";
import type { SourceKind } from "@/lib/config/analyzer";
import { timeOfDayLabel, type TimeOfDay } from "@/lib/config/episodes";
import type { ProjectGenre, ProjectStatus } from "@/lib/projects/constants";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";

/**
 * Fictional sample content for the marketing mockups. Everything here is made
 * up and is always captioned as fictional/illustrative on the page.
 *
 * Per interface language (review item R-14): the words come from the
 * `samples.production` dictionary (Chinese is the same series rewritten as a
 * Chinese short drama, not a word-for-word translation); the structure — scene
 * numbers, who is in which scene, counts, versions and every enum value
 * (genre, status, time of day, beat kind, line kind) — is defined here once
 * and is the same in every language. The exported constants are the English
 * copy.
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

type BeatKind = SampleScene["beats"][number]["kind"];

/** A line of scene 5: action lines have no speaker or direction. */
type SampleLine =
  | { kind: "action"; character: null; direction: null; text: string }
  | { kind: "dialogue"; character: string; direction: string | null; text: string };

type Production = ReturnType<typeof getMessages>["samples"]["production"];
type CastKey = keyof Production["series"]["cast"];
type SceneKey = keyof Production["scenes"];

/** A sample scene's time as the product's time of day (the screenplay heading and the package shape). */
const TIME_OF_DAY = { Day: "day", Night: "night" } as const satisfies Record<SampleScene["time"], TimeOfDay>;

/** A sample scene's time as the product's TimeOfDay value ("Night" → "night"), e.g. to look up its display name. */
export function sampleTimeOfDay(time: SampleScene["time"]): (typeof TIME_OF_DAY)[SampleScene["time"]] {
  return TIME_OF_DAY[time];
}

/** Episode 1's scenes: number, time and who is in them (cast keys); the words are in the dictionary. */
const SCENE_PLAN: readonly { key: SceneKey; number: number; time: SampleScene["time"]; cast: readonly CastKey[] }[] = [
  { key: "s1", number: 1, time: "Day", cast: ["elena", "harlow"] },
  { key: "s2", number: 2, time: "Day", cast: ["elena", "mira"] },
  { key: "s3", number: 3, time: "Night", cast: ["elena", "harlow"] },
  { key: "s4", number: 4, time: "Night", cast: ["elena", "mira"] },
  { key: "s5", number: 5, time: "Night", cast: ["elena", "adrian"] },
];

/** The reference drama's transcript: timecodes and bracket markers; the lines are in the dictionary. */
const TRANSCRIPT_PLAN: readonly {
  key: keyof Production["reference"]["transcript"];
  time: string;
  bracket: "HOOK" | "TWIST" | "CLIFFHANGER" | null;
}[] = [
  { key: "curb", time: "0:00", bracket: "HOOK" },
  { key: "offer", time: "0:03", bracket: "HOOK" },
  { key: "refusal", time: "0:08", bracket: "HOOK" },
  { key: "signing", time: "0:15", bracket: null },
  { key: "office", time: "0:41", bracket: null },
  { key: "window", time: "1:12", bracket: "TWIST" },
  { key: "greeting", time: "1:18", bracket: "CLIFFHANGER" },
];

/** A scene's beats, in the dictionary's order (keyed by beat kind, the same in every language). */
function beatsOf(beats: Readonly<Partial<Record<BeatKind, string>>>): SampleScene["beats"] {
  return (Object.entries(beats) as [BeatKind, string][]).map(([kind, line]) => ({ kind, line }));
}

function buildSampleProduction(locale: Locale) {
  const m = getMessages(locale).samples.production;
  const cast = m.series.cast;
  const shortName = (key: CastKey) => cast[key].short;

  const SAMPLE_SERIES = {
    title: m.series.title,
    genre: "revenge" satisfies ProjectGenre,
    status: "in_progress" satisfies ProjectStatus,
    season: 1,
    episodeCount: 10,
    /** Approximate episode length (one of lib/config/stories.ts EPISODE_LENGTHS). */
    episodeLengthSeconds: 90,
    /** The story version shown as current in the Story showcase. */
    currentVersion: 3,
    logline: m.series.logline,
    cast: [
      { name: cast.elena.name, role: cast.elena.role, want: cast.elena.want },
      { name: cast.harlow.name, role: cast.harlow.role, want: cast.harlow.want },
      { name: cast.mira.name, role: cast.mira.role, want: cast.mira.want },
      { name: cast.adrian.name, role: cast.adrian.role, want: null },
    ],
    episodes: [
      { number: 1, ...m.series.episodes.e1 },
      { number: 2, ...m.series.episodes.e2 },
      { number: 3, ...m.series.episodes.e3 },
    ],
    /** Season arc beats, as the Story Generator labels them. */
    arc: [m.series.arc.beginning, m.series.arc.midpoint, m.series.arc.climax].map(({ label, beat }) => ({ label, beat })),
  } as const;

  const SAMPLE_SCENES: SampleScene[] = SCENE_PLAN.map(({ key, number, time, cast: members }) => {
    const scene = m.scenes[key];
    return {
      number,
      location: scene.location,
      time,
      characters: members.map(shortName),
      beats: beatsOf(scene.beats),
      visual: scene.visual,
      audio: scene.audio,
    };
  });

  const scene3 = SAMPLE_SCENES[2];
  /** Scene 3 of episode 1 as a script (used by the hero board). */
  const SCENE_3 = {
    heading: sceneHeadingText(scene3.number, scene3.location, timeOfDayLabel(TIME_OF_DAY[scene3.time])).toUpperCase(),
    blocks: [
      { kind: "VISUAL", text: m.scene3.visual },
      { character: shortName("harlow").toUpperCase(), text: m.scene3.harlowLine },
      { kind: "ACTION", text: m.scene3.action },
      { character: shortName("elena").toUpperCase(), text: m.scene3.elenaLine },
    ] as const,
    fields: { emotion: m.scene3.emotion, visual: scene3.visual, transition: m.scene3.transition },
  };

  /**
   * Episode 1 as the Episode Generator stores it (episode showcase): the
   * episode-level fields, and scene 5 in the real package shape (typed against
   * the generator's schema, so the mockup can't drift from the product).
   * Location, time, characters, visual and audio come from the scene list, so
   * the screenplay and the breakdown agree.
   */
  const EPISODE_1_SCRIPT = {
    title: SAMPLE_SERIES.episodes[0].title,
    objective: m.episode1.objective,
    openingHook: SAMPLE_SERIES.episodes[0].hook,
    endingCliffhanger: SAMPLE_SERIES.episodes[0].cliffhanger,
    /** Version shown as current in the showcase. */
    currentVersion: 2,
  } as const;

  const scene5 = SAMPLE_SCENES[4];
  const lines: SampleLine[] = [
    { kind: "action", character: null, direction: null, text: m.scene5.lines.rain },
    { kind: "action", character: null, direction: null, text: m.scene5.lines.arrival },
    { kind: "dialogue", character: shortName("adrian"), direction: m.scene5.directions.name, text: m.scene5.lines.name },
    { kind: "dialogue", character: shortName("elena"), direction: m.scene5.directions.question, text: m.scene5.lines.question },
    { kind: "dialogue", character: shortName("adrian"), direction: null, text: m.scene5.lines.claim },
  ];
  const SCENE_5 = {
    number: scene5.number,
    location: scene5.location,
    timeOfDay: TIME_OF_DAY[scene5.time],
    characters: scene5.characters,
    summary: m.scene5.summary,
    lines,
    visualDirection: scene5.visual,
    audioDirection: scene5.audio,
    transition: m.scene5.transition,
    sceneHook: m.scene5.sceneHook,
  } satisfies Scene;

  const reference = m.reference;
  /** The reference drama studied in the Analyzer showcase (fictional). */
  const REFERENCE_DRAMA = {
    title: reference.title,
    transcript: TRANSCRIPT_PLAN.map(({ key, time, bracket }) => ({ time, text: reference.transcript[key], bracket })),
    analysis: {
      overview: {
        sourceKind: "transcript" satisfies SourceKind,
        genre: "romance" satisfies ProjectGenre,
        premise: reference.premise,
      },
      hook: reference.hook,
      structure: [
        reference.structure.setup,
        reference.structure.incitingIncident,
        reference.structure.risingAction,
        reference.structure.turningPoint,
        reference.structure.climax,
        reference.structure.ending,
      ],
      characters: [reference.characters.nora, reference.characters.vance, reference.characters.theo],
      pacing: reference.pacing,
      retention: reference.retention,
      emotionalBeats: [
        reference.emotionalBeats.sympathy,
        reference.emotionalBeats.curiosity,
        reference.emotionalBeats.anger,
        reference.emotionalBeats.anticipation,
      ],
      weakSpot: reference.weakSpot,
    },
  } as const;

  /** Example project rows for the simplified live Projects screen. */
  const SAMPLE_PROJECTS: { name: string; genre: ProjectGenre; status: ProjectStatus }[] = [
    { name: SAMPLE_SERIES.title, genre: "revenge", status: "in_progress" },
    { name: m.projects.secondWife, genre: "romance", status: "draft" },
    { name: m.projects.quietInheritance, genre: "family", status: "completed" },
  ];

  return { SAMPLE_SERIES, SAMPLE_SCENES, SCENE_3, EPISODE_1_SCRIPT, SCENE_5, REFERENCE_DRAMA, SAMPLE_PROJECTS };
}

export type SampleProduction = ReturnType<typeof buildSampleProduction>;

const productions = new Map<Locale, SampleProduction>();

/** The sample production in an interface language (memoized; the constants below are the English copy). */
export function getSampleProduction(locale: Locale = DEFAULT_LOCALE): SampleProduction {
  let production = productions.get(locale);
  if (!production) {
    production = buildSampleProduction(locale);
    productions.set(locale, production);
  }
  return production;
}

const ENGLISH = getSampleProduction("en");

export const SAMPLE_SERIES = ENGLISH.SAMPLE_SERIES;
export const SAMPLE_SCENES = ENGLISH.SAMPLE_SCENES;
/** Scene 3 of episode 1 as a script (used by the hero board). */
export const SCENE_3 = ENGLISH.SCENE_3;
/** Episode 1's episode-level fields as the Episode Generator stores them (episode showcase). */
export const EPISODE_1_SCRIPT = ENGLISH.EPISODE_1_SCRIPT;
/** Scene 5 of episode 1 in the generator's package shape. */
export const SCENE_5 = ENGLISH.SCENE_5;
/** The reference drama studied in the Analyzer showcase (fictional). */
export const REFERENCE_DRAMA = ENGLISH.REFERENCE_DRAMA;
/** Example project rows for the simplified live Projects screen. */
export const SAMPLE_PROJECTS = ENGLISH.SAMPLE_PROJECTS;
