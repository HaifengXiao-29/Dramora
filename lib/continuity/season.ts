import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { StoryBible } from "@/lib/ai/schemas/story";

/**
 * A season as the Script Doctor reads it, and the refs that address every
 * place in it. Refs are derived from the structure, never stored, and a
 * patch never adds, removes or reorders scenes or lines, so they stay valid
 * across repairs:
 *
 *   E03-OPEN / E03-OBJ / E03-END     opening hook, objective, ending cliffhanger (approval needed to patch)
 *   E03-S02-LOC                      scene 2's location and time (evidence only)
 *   E03-S02-SUM / -VIS / -HOOK       its summary, visual direction, scene hook
 *   E03-S02-L05                      its fifth line's words (dialogue or action)
 *   E03-T012                         line 12 of a user-edited episode's own text
 *   BIBLE                            the story bible (evidence only; never patched)
 *
 * An episode the user edited is read only as the user's text (T refs): its
 * stored package still holds the generated script the edit started from.
 */

export type SeasonEpisode = {
  number: number;
  script: EpisodeScript;
  /** The user's own screenplay text when the current version is an edit; null for a generated version. */
  userText: string | null;
};

export type Season = { bible: StoryBible; episodes: SeasonEpisode[] };

export type RefKind = "opening" | "objective" | "ending" | "location" | "summary" | "visual" | "hook" | "line" | "text" | "bible";

export type SeasonEntry = {
  ref: string;
  kind: RefKind;
  episode: number | null;
  scene: number | null;
  /** 1-based line (L) or text line (T) number. */
  line: number | null;
  /** The text a patch may change (for a dialogue line: its words only). */
  text: string;
  /** What the prompt shows (a dialogue line with its speaker and delivery). */
  display: string;
  patchable: boolean;
  /** Patching it needs the user's approval (episode hooks and objective). */
  needsApproval: boolean;
};

const pad = (value: number, width = 2) => String(value).padStart(width, "0");
export const episodeRef = (episode: number) => `E${pad(episode)}`;
export const sceneRef = (episode: number, scene: number) => `${episodeRef(episode)}-S${pad(scene)}`;
export const lineRef = (episode: number, scene: number, line: number) => `${sceneRef(episode, scene)}-L${pad(line)}`;
export const textRef = (episode: number, line: number) => `${episodeRef(episode)}-T${pad(line, 3)}`;

/** Every addressable place of one episode, in reading order. */
export function episodeEntries(episode: SeasonEpisode): SeasonEntry[] {
  const n = episode.number;
  const base = { episode: n, scene: null, line: null } as const;
  if (episode.userText !== null) {
    return episode.userText.split("\n").flatMap((line, index) =>
      line.trim()
        ? [{ ...base, ref: textRef(n, index + 1), kind: "text" as const, line: index + 1, text: line, display: line, patchable: true, needsApproval: false }]
        : [],
    );
  }
  const script = episode.script;
  const entries: SeasonEntry[] = [
    { ...base, ref: `${episodeRef(n)}-OPEN`, kind: "opening", text: script.openingHook, display: script.openingHook, patchable: true, needsApproval: true },
    { ...base, ref: `${episodeRef(n)}-OBJ`, kind: "objective", text: script.objective, display: script.objective, patchable: true, needsApproval: true },
  ];
  for (const scene of script.scenes) {
    const s = { episode: n, scene: scene.number, line: null };
    const where = `${scene.location} — ${scene.timeOfDay} | ${scene.characters.join(", ")}`;
    entries.push(
      { ...s, ref: `${sceneRef(n, scene.number)}-LOC`, kind: "location", text: scene.location, display: where, patchable: false, needsApproval: false },
      { ...s, ref: `${sceneRef(n, scene.number)}-SUM`, kind: "summary", text: scene.summary, display: scene.summary, patchable: true, needsApproval: false },
      { ...s, ref: `${sceneRef(n, scene.number)}-VIS`, kind: "visual", text: scene.visualDirection, display: scene.visualDirection, patchable: true, needsApproval: false },
    );
    scene.lines.forEach((line, index) => {
      const display =
        line.kind === "dialogue" ? `${line.character ?? ""}${line.direction ? ` (${line.direction})` : ""}: ${line.text}` : `ACTION: ${line.text}`;
      entries.push({ ...s, ref: lineRef(n, scene.number, index + 1), kind: "line", line: index + 1, text: line.text, display, patchable: true, needsApproval: false });
    });
    if (scene.sceneHook) {
      entries.push({ ...s, ref: `${sceneRef(n, scene.number)}-HOOK`, kind: "hook", text: scene.sceneHook, display: scene.sceneHook, patchable: true, needsApproval: false });
    }
  }
  entries.push({ ...base, ref: `${episodeRef(n)}-END`, kind: "ending", text: script.endingCliffhanger, display: script.endingCliffhanger, patchable: true, needsApproval: true });
  return entries;
}

/** Every string value of the bible, for checking a BIBLE quote. */
export function bibleStrings(bible: StoryBible): string[] {
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(bible);
  return out;
}

/** The season's index: ref → entry (BIBLE included). */
export function seasonIndex(season: Season): Map<string, SeasonEntry> {
  const index = new Map<string, SeasonEntry>();
  for (const episode of season.episodes) for (const entry of episodeEntries(episode)) index.set(entry.ref, entry);
  const bible = bibleStrings(season.bible).join("\n");
  index.set("BIBLE", { ref: "BIBLE", kind: "bible", episode: null, scene: null, line: null, text: bible, display: bible, patchable: false, needsApproval: false });
  return index;
}

/** Collapses whitespace, so a quote copied across a line break or with doubled spaces still matches. */
export function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Full-width and curly punctuation and their plain forms: one character each way, so lengths never change. */
const WIDTH: Record<string, string> = { "，": ",", "；": ";", "：": ":", "？": "?", "！": "!", "（": "(", "）": ")", "“": '"', "”": '"', "‘": "'", "’": "'", "　": " " };

/**
 * Text with punctuation width folded (，→, ？→? “→" …): one character for
 * one, so a match's position is the same in the original. Models often copy
 * a quote with the other width of comma or question mark — the 2026-10-30
 * run dropped 11 real detections for it — and the words are what matter.
 */
export function foldWidth(text: string): string {
  return text.replace(/[，；：？！（）“”‘’　]/g, (char) => WIDTH[char]);
}

/** Whether `quote` appears at `ref`: in its shown text (speaker and delivery included), whitespace collapsed and punctuation width folded. */
export function quoteAt(index: Map<string, SeasonEntry>, ref: string, quote: string): boolean {
  const entry = index.get(ref.trim());
  const wanted = foldWidth(squash(quote));
  return Boolean(entry && wanted && (foldWidth(squash(entry.display)).includes(wanted) || foldWidth(squash(entry.text)).includes(wanted)));
}

/** The episode and scene numbers a ref names (null when it names none). */
export function refPosition(ref: string): { episode: number | null; scene: number | null } {
  const match = /^E(\d{2})(?:-S(\d{2}))?/.exec(ref);
  return { episode: match ? Number(match[1]) : null, scene: match?.[2] ? Number(match[2]) : null };
}

/** The season as the prompts show it: one tagged line per ref (directions and audio left out). */
export function renderSeason(season: Season, only?: ReadonlySet<number>): string {
  return season.episodes
    .filter((episode) => !only || only.has(episode.number))
    .map((episode) => {
      const head = `== ${episodeRef(episode.number)} Episode ${episode.number}: ${episode.script.title}${episode.userText !== null ? " (the user's edited text)" : ""}`;
      return [head, ...episodeEntries(episode).map((entry) => `[${entry.ref}] ${entry.display}`)].join("\n");
    })
    .join("\n\n");
}
