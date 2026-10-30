import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { EpisodeOutline, StoryBible } from "@/lib/ai/schemas/story";
import type { VisualBibleResult } from "@/lib/ai/schemas/visual-bible";
import { establishedNames, nearMissNames, type NameMismatch } from "@/lib/episodes/continuity";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { runningSeconds, shotList } from "@/benchmarks/derive";

/**
 * Deterministic checks of a generated dataset — no model involved, so they
 * cost nothing and give the same answer every time. They count symptoms the
 * test rounds found by hand (2026-10-28/29): misnamed people, speakers who
 * appear nowhere in the story, English words in a Chinese script, half-width
 * punctuation between Chinese characters, scripts far off their length, and
 * episodes that don't pick up the previous cliffhanger. Counts, not verdicts:
 * the judge (lib/ai/prompts/benchmark.ts) gives the qualitative view.
 */

const CJK_G = /[\u3400-\u9fff]/g;

export type Language = "zh" | "en";

/** The language most of a text is in. */
export function languageOf(text: string): Language {
  const cjk = text.match(CJK_G)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  return cjk >= latin / 3 ? "zh" : "en";
}

/** Half-width , . ? ! : ; ( ) next to a Chinese character: "你好,我" — Chinese text uses full-width marks. */
export function halfWidthPunctuation(text: string): number {
  return text.match(/(?<=[\u3400-\u9fff])[,?!:;()]|[,?!:;()](?=[\u3400-\u9fff])/g)?.length ?? 0;
}

/** Latin words of three letters or more in Chinese text that aren't among `allowed` (names, brand words). */
export function latinWords(text: string, allowed: ReadonlySet<string>): string[] {
  return (text.match(/[A-Za-z][A-Za-z'-]{2,}/g) ?? []).filter((word) => !allowed.has(word.toLowerCase()));
}

/** Overlap tokens: CJK character pairs and Latin words of four letters or more, lower-cased. */
export function overlapTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const cjkRuns = text.match(/[\u3400-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) for (let i = 0; i + 1 < run.length; i += 1) tokens.add(run.slice(i, i + 2));
  for (const word of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) tokens.add(word);
  return tokens;
}

/** The share of `from`'s tokens that `to` repeats, 0 to 1. */
export function overlap(from: string, to: string): number {
  const a = overlapTokens(from);
  if (a.size === 0) return 0;
  const b = overlapTokens(to);
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return Math.round((shared / a.size) * 1000) / 1000;
}

export type ScriptChecks = {
  number: number;
  sceneCount: number;
  lineCount: number;
  dialogueLines: number;
  /** Names one character away from a name the story established (likely the same person, misnamed). */
  nameMismatches: NameMismatch[];
  /** Speakers the bible, its relationships and the outline never name (extras or invented people). */
  newSpeakers: string[];
  /** Lines with English words in a Chinese script (or none, for an English one). */
  languageMixLines: number;
  halfWidthPunctuation: number;
  runningSeconds: number;
  targetSeconds: number;
  /** runningSeconds / targetSeconds. */
  lengthRatio: number;
};

export type TransitionCheck = {
  fromEpisode: number;
  /** How much of episode N's cliffhanger episode N+1's opening repeats, 0 to 1 (a heuristic). */
  overlap: number;
};

export type LookChecks = { drafted: number; skipped: number; droppedAsMinor: number; castSize: number };

export type DatasetChecks = {
  language: Language;
  scripts: ScriptChecks[];
  transitions: TransitionCheck[];
  looks: LookChecks | null;
};

/** Everything a story names: the cast, their relationships and every established name, as one set. */
function knownNames(bible: StoryBible, outline: EpisodeOutline | null): Set<string> {
  return new Set([
    ...bible.characters.map((c) => c.name.trim()),
    ...bible.characters.flatMap((c) => c.relationships.map((r) => r.name.trim())),
    ...establishedNames(bible, outline),
  ]);
}

/** Whether a speaker is a known name, or a known name is part of it ("林知夏（画外音）"). */
function isKnown(speaker: string, known: ReadonlySet<string>, storyText: string): boolean {
  const name = speaker.trim();
  if (known.has(name) || storyText.includes(name)) return true;
  return [...known].some((k) => k.length >= 2 && (name.includes(k) || k.includes(name)));
}

export function checkScript(input: {
  bible: StoryBible;
  outline: EpisodeOutline | null;
  number: number;
  script: EpisodeScript;
  targetSeconds: number;
  language: Language;
}): ScriptChecks {
  const { bible, outline, script } = input;
  const text = renderScreenplay(script, { episodeNumber: input.number });
  const known = knownNames(bible, outline);
  const storyText = JSON.stringify({ bible, outline });
  const allowed = new Set([...known].flatMap((name) => name.toLowerCase().split(/\s+/)));

  const lines = script.scenes.flatMap((scene) => scene.lines);
  const speakers = [...new Set(lines.filter((line) => line.kind === "dialogue" && line.character).map((line) => line.character!.trim()))];
  const textOf = (line: (typeof lines)[number]) => [line.text, line.direction ?? ""].join(" ");
  const seconds = runningSeconds(shotList(script));

  return {
    number: input.number,
    sceneCount: script.scenes.length,
    lineCount: lines.length,
    dialogueLines: lines.filter((line) => line.kind === "dialogue").length,
    nameMismatches: nearMissNames(bible, outline, text),
    newSpeakers: speakers.filter((speaker) => !isKnown(speaker, known, storyText)),
    languageMixLines: input.language === "zh" ? lines.filter((line) => latinWords(textOf(line), allowed).length > 0).length : 0,
    halfWidthPunctuation: input.language === "zh" ? lines.reduce((sum, line) => sum + halfWidthPunctuation(textOf(line)), 0) : 0,
    runningSeconds: seconds,
    targetSeconds: input.targetSeconds,
    lengthRatio: Math.round((seconds / input.targetSeconds) * 100) / 100,
  };
}

/** What episode N leaves the viewer on, and how episode N + 1 opens. */
function endingText(script: EpisodeScript): string {
  const last = script.scenes.at(-1);
  return [script.endingCliffhanger, last?.sceneHook ?? "", last?.lines.slice(-3).map((line) => line.text).join(" ") ?? ""].join(" ");
}

function openingText(script: EpisodeScript): string {
  const first = script.scenes[0];
  return [script.openingHook, first?.summary ?? "", first?.lines.slice(0, 4).map((line) => line.text).join(" ") ?? ""].join(" ");
}

export function checkTransitions(scripts: readonly { number: number; script: EpisodeScript }[]): TransitionCheck[] {
  const sorted = [...scripts].sort((a, b) => a.number - b.number);
  const checks: TransitionCheck[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    if (sorted[i + 1].number !== sorted[i].number + 1) continue;
    checks.push({ fromEpisode: sorted[i].number, overlap: overlap(endingText(sorted[i].script), openingText(sorted[i + 1].script)) });
  }
  return checks;
}

export function checkDataset(input: {
  bible: StoryBible;
  outline: EpisodeOutline | null;
  scripts: readonly { number: number; script: EpisodeScript }[];
  looks: (VisualBibleResult & { droppedAsMinor: number }) | null;
  targetSeconds: number;
  premise: string;
}): DatasetChecks {
  const language = languageOf(input.premise);
  return {
    language,
    scripts: input.scripts.map(({ number, script }) =>
      checkScript({ bible: input.bible, outline: input.outline, number, script, targetSeconds: input.targetSeconds, language }),
    ),
    transitions: checkTransitions(input.scripts),
    looks: input.looks
      ? {
          drafted: input.looks.characters.length,
          skipped: input.looks.skipped.length,
          droppedAsMinor: input.looks.droppedAsMinor,
          castSize: input.bible.characters.length,
        }
      : null,
  };
}
