import type { EpisodeScript, ScriptLine } from "@/lib/ai/schemas/episode";

/**
 * Production exports derived deterministically from a validated episode
 * script — no model, no provider: a shot list (storyboard), the TTS line list
 * and subtitles (SRT). The same script always gives the same files, so they
 * measure the script, not a second generation. Timings are estimates from
 * reading speed (lib below), good enough to compare a script's length with
 * the episode length it was asked for.
 */

const CJK_CHAR = /[\u3400-\u9fff\uf900-\ufaff]/g;
const LATIN_WORD = /[A-Za-z0-9]+(?:['’][A-Za-z]+)?/g;

/** Spoken CJK characters per second, and Latin words per second, of natural short-drama delivery. */
const CJK_PER_SECOND = 4.5;
const WORDS_PER_SECOND = 2.6;

function counts(text: string) {
  return { cjk: text.match(CJK_CHAR)?.length ?? 0, words: text.replace(CJK_CHAR, " ").match(LATIN_WORD)?.length ?? 0 };
}

const round = (seconds: number) => Math.round(seconds * 10) / 10;

/** How long a line takes to say, seconds (at least 1). */
export function speechSeconds(text: string): number {
  const { cjk, words } = counts(text);
  return round(Math.max(1, cjk / CJK_PER_SECOND + words / WORDS_PER_SECOND));
}

/** How long an action beat holds the screen, seconds (1.5 to 6). */
export function actionSeconds(text: string): number {
  const { cjk, words } = counts(text);
  return round(Math.min(6, Math.max(1.5, 1.5 + cjk / 15 + words / 6)));
}

/** An establishing shot opens every scene. */
export const ESTABLISHING_SECONDS = 2;

export type Shot = {
  id: string;
  scene: number;
  kind: "establishing" | "action" | "dialogue";
  framing: string;
  characters: string[];
  description: string;
  /** Spoken words (dialogue only). */
  line: string | null;
  startSeconds: number;
  durationSeconds: number;
};

function framing(line: ScriptLine, previous: ScriptLine | null): string {
  if (line.kind === "action") return "medium shot";
  // A reply cuts to the other speaker; a speaker who goes on holds the close-up.
  return previous?.kind === "dialogue" && previous.character === line.character ? "close-up (hold)" : "close-up";
}

/** The storyboard: an establishing shot per scene, then one shot per line, on one timeline. */
export function shotList(script: EpisodeScript): Shot[] {
  const shots: Shot[] = [];
  let clock = 0;
  for (const scene of script.scenes) {
    const id = (index: number) => `S${String(scene.number).padStart(2, "0")}-${String(index).padStart(2, "0")}`;
    shots.push({
      id: id(0),
      scene: scene.number,
      kind: "establishing",
      framing: "wide shot",
      characters: scene.characters,
      description: `${scene.location} (${scene.timeOfDay}) — ${scene.visualDirection}`,
      line: null,
      startSeconds: round(clock),
      durationSeconds: ESTABLISHING_SECONDS,
    });
    clock += ESTABLISHING_SECONDS;
    scene.lines.forEach((line, index) => {
      const duration = line.kind === "dialogue" ? speechSeconds(line.text) : actionSeconds(line.text);
      shots.push({
        id: id(index + 1),
        scene: scene.number,
        kind: line.kind,
        framing: framing(line, index > 0 ? scene.lines[index - 1] : null),
        characters: line.kind === "dialogue" && line.character ? [line.character] : scene.characters,
        description: line.kind === "dialogue" ? `${line.character}${line.direction ? ` (${line.direction})` : ""}` : line.text,
        line: line.kind === "dialogue" ? line.text : null,
        startSeconds: round(clock),
        durationSeconds: duration,
      });
      clock += duration;
    });
  }
  return shots;
}

/** The episode's estimated running time, seconds. */
export function runningSeconds(shots: readonly Shot[]): number {
  const last = shots.at(-1);
  return last ? round(last.startSeconds + last.durationSeconds) : 0;
}

export type TtsLine = {
  id: string;
  scene: number;
  speaker: string;
  /** A stable voice slot per speaker (voice-1 = the first speaker of the episode). */
  voice: string;
  text: string;
  /** The script's delivery direction, as the style hint. */
  style: string | null;
  startSeconds: number;
  estimatedSeconds: number;
};

/** Every dialogue line, in order, ready for a TTS provider (none is called). */
export function ttsLines(script: EpisodeScript, shots: readonly Shot[] = shotList(script)): TtsLine[] {
  const voices = new Map<string, string>();
  const lines: TtsLine[] = [];
  for (const scene of script.scenes) {
    scene.lines.forEach((line, index) => {
      if (line.kind !== "dialogue" || !line.character) return;
      if (!voices.has(line.character)) voices.set(line.character, `voice-${voices.size + 1}`);
      const id = `S${String(scene.number).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
      const shot = shots.find((candidate) => candidate.id === id);
      lines.push({
        id,
        scene: scene.number,
        speaker: line.character,
        voice: voices.get(line.character)!,
        text: line.text,
        style: line.direction,
        startSeconds: shot?.startSeconds ?? 0,
        estimatedSeconds: speechSeconds(line.text),
      });
    });
  }
  return lines;
}

/** At most this many characters per subtitle row: 16 CJK characters, 42 Latin. */
function rowLimit(text: string): number {
  return counts(text).cjk > 0 ? 16 : 42;
}

/** Splits a line into subtitle rows: at punctuation past the first third of a row when it can, else at the limit. */
export function subtitleRows(text: string): string[] {
  const limit = rowLimit(text);
  const rows: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    const breakAt = Math.max(
      ...[..."，。！？；、,.!?; "].map((mark) => window.lastIndexOf(mark)),
    );
    const cut = breakAt >= limit / 3 ? breakAt + 1 : limit;
    rows.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) rows.push(rest);
  return rows;
}

export type SubtitleCue = { index: number; startSeconds: number; endSeconds: number; text: string };

/** One cue per two rows of each dialogue line, sharing the line's time in proportion to their length. */
export function subtitleCues(tts: readonly TtsLine[]): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const line of tts) {
    const rows = subtitleRows(line.text);
    const total = rows.reduce((sum, row) => sum + row.length, 0) || 1;
    let start = line.startSeconds;
    for (let i = 0; i < rows.length; i += 2) {
      const pair = rows.slice(i, i + 2);
      const share = (pair.reduce((sum, row) => sum + row.length, 0) / total) * line.estimatedSeconds;
      cues.push({ index: cues.length + 1, startSeconds: round(start), endSeconds: round(start + share), text: pair.join("\n") });
      start += share;
    }
  }
  return cues;
}

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(cues: readonly SubtitleCue[]): string {
  return cues.map((cue) => `${cue.index}\n${timestamp(cue.startSeconds)} --> ${timestamp(cue.endSeconds)}\n${cue.text}\n`).join("\n");
}

export type EpisodeExports = { shots: Shot[]; tts: TtsLine[]; srt: string; runningSeconds: number };

export function deriveExports(script: EpisodeScript): EpisodeExports {
  const shots = shotList(script);
  const tts = ttsLines(script, shots);
  return { shots, tts, srt: toSrt(subtitleCues(tts)), runningSeconds: runningSeconds(shots) };
}
