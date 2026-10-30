import type { PreviousEpisodeEnding } from "@/lib/ai/prompts/episode";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { EpisodeOutline, StoryBible } from "@/lib/ai/schemas/story";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { renderScreenplay } from "@/lib/episodes/screenplay";

/**
 * Continuity across episodes (test round of 2026-10-29, phase 1): an episode
 * script is written from the outline, so on its own it never sees what the
 * previous script actually wrote. Two deterministic helpers close the gap:
 *
 * - previousEpisodeEnding: how episode N − 1's current script ends — the tail
 *   of the screenplay the user sees (their edited text when they edited it)
 *   and who appears in it — handed to the model writing episode N.
 * - nearMissNames: a name in a script that is one character (CJK) or one
 *   letter (Latin) away from a name the story established, and that the story
 *   never uses itself — "许建国" where the outline names "许建山". A hint for
 *   the episode page only: it never refuses or changes anything.
 */

/** How episode `number`'s script ends, bounded to EPISODE_LIMITS.previousEndingMax characters. */
export function previousEpisodeEnding(input: { number: number; script: EpisodeScript; scriptText: string | null }): PreviousEpisodeEnding {
  const text = input.scriptText?.trim() || renderScreenplay(input.script, { episodeNumber: input.number });
  const max = EPISODE_LIMITS.previousEndingMax;
  const writtenEnding = text.length > max ? `…${text.slice(text.length - max)}` : text;
  const writtenCharacters: string[] = [];
  for (const scene of input.script.scenes) {
    for (const name of scene.characters) if (!writtenCharacters.includes(name)) writtenCharacters.push(name);
  }
  return { number: input.number, title: input.script.title, writtenEnding, writtenCharacters };
}

// ------------------------------------------------------------------ names

const CJK = "\\u4e00-\\u9fff";
/** What may follow a name: punctuation, a particle, a space or the end. */
const NAME_END = `(?=[，。、！？：；…“”「」（）,.!?:;()\\s的说]|$)`;
/** A surname that is also a common word start ("许多", "许久"): such a pair is never a name. */
const NOT_NAMES = new Set(["许多", "许久", "许可", "许愿", "许诺", "高兴", "高级", "张开", "张望", "周围", "周末", "白色", "白天", "江湖", "林子"]);

const isCjkName = (name: string) => new RegExp(`^[${CJK}]{2,4}$`).test(name);

/**
 * Characters that make a three-character run a phrase, not a name ("顾家人",
 * "周手里", "顾的人"): function words and the commonest nouns of place and
 * people. Precision first — a name that uses one is simply not checked.
 */
const NOT_IN_NAMES = new Set([..."的了在是不一这那个们人里手家上下中头边么着过说看到来去想要会能把被让给和与都也就还又她他它我你仅存只叔姨哥姐弟妹爷奶伯婶舅城区仓库"]);

/** First characters of a cast name that are prefixes, not surnames ("老周", "小敏", "阿杰"): never read as one. */
const NAME_PREFIXES = new Set(["老", "小", "阿"]);

/** A run that could be a given name after the surname: no function word or common noun in it. */
const nameShaped = (token: string) => [...token.slice(1)].every((char) => !NOT_IN_NAMES.has(char));

/** The story's own text: the bible and the outline, as one string. */
function storyText(bible: StoryBible, outline: EpisodeOutline | null): string {
  return JSON.stringify({ bible, outline });
}

/**
 * The names the story establishes: its characters and the people their
 * relationships name, plus three-character CJK names in the bible or outline
 * that start with a character's surname and stand as a name ("父亲许建山的名字"),
 * and capitalized Latin words of the characters' names.
 */
export function storyNames(bible: StoryBible, outline: EpisodeOutline | null): string[] {
  const names = new Set<string>();
  const cast = [...bible.characters.map((c) => c.name), ...bible.characters.flatMap((c) => c.relationships.map((r) => r.name))].map((n) => n.trim());
  for (const name of cast) {
    if (!name) continue;
    names.add(name);
    if (!isCjkName(name)) for (const word of name.split(/\s+/)) if (/^[A-Z][a-z]{3,}$/.test(word)) names.add(word);
  }
  const surnames = new Set(cast.filter(isCjkName).map((name) => name[0]).filter((first) => !NAME_PREFIXES.has(first)));
  const text = storyText(bible, outline);
  const pattern = new RegExp(`([${CJK}])([${CJK}]{2})${NAME_END}`, "g");
  for (const match of text.matchAll(pattern)) {
    const token = match[1] + match[2];
    if (!surnames.has(match[1]) || NOT_NAMES.has(token.slice(0, 2)) || !nameShaped(token)) continue;
    if (cast.some((name) => token.startsWith(name))) continue;
    names.add(token);
  }
  return [...names];
}

/** True when two strings of one length differ in exactly one position. */
function oneSubstitution(a: string, b: string): boolean {
  const x = [...a];
  const y = [...b];
  if (x.length !== y.length) return false;
  let differences = 0;
  for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i] && ++differences > 1) return false;
  return differences === 1;
}

/** Levenshtein distance of at most one (Latin names: a typo, a dropped or an added letter). */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) return oneSubstitution(a, b);
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < long.length; i += 1) if (long.slice(0, i) + long.slice(i + 1) === short) return true;
  return false;
}

/** The people the story named beyond its cast and their relationships (e.g. 许建山): what a script prompt must keep. */
export function establishedNames(bible: StoryBible, outline: EpisodeOutline | null): string[] {
  const cast = new Set([...bible.characters.map((c) => c.name.trim()), ...bible.characters.flatMap((c) => c.relationships.map((r) => r.name.trim()))]);
  return storyNames(bible, outline).filter((name) => !cast.has(name) && isCjkName(name));
}

export type NameMismatch = {
  /** The name as the script writes it. */
  written: string;
  /** The established name it is one character away from. */
  known: string;
};

/**
 * Names in `scriptText` one character away from a name the story establishes
 * (storyNames) that the story itself never uses: likely the same person,
 * misnamed. Each written form is reported once, in order of first use.
 */
export function nearMissNames(bible: StoryBible, outline: EpisodeOutline | null, scriptText: string): NameMismatch[] {
  const known = storyNames(bible, outline);
  const story = storyText(bible, outline);
  const found: NameMismatch[] = [];
  const report = (written: string, name: string) => {
    if (!story.includes(written) && !found.some((entry) => entry.written === written)) found.push({ written, known: name });
  };
  for (const name of known.filter((n) => isCjkName(n) && [...n].length === 3)) {
    const pattern = new RegExp(`${name[0]}[${CJK}]{2}${NAME_END}`, "g");
    for (const match of scriptText.matchAll(pattern)) {
      const written = match[0];
      if (NOT_NAMES.has(written.slice(0, 2)) || !nameShaped(written)) continue;
      if (oneSubstitution(written, name) && !known.includes(written)) report(written, name);
    }
  }
  const latin = known.filter((n) => /^[A-Z][a-z]{3,}$/.test(n));
  for (const match of scriptText.matchAll(/\b[A-Z][a-z]{3,}\b/g)) {
    const written = match[0];
    if (known.includes(written)) continue;
    // Only a capital inside a sentence marks a name: "Cold neon…" opens a sentence, "…told Mira" doesn't.
    const before = scriptText.slice(0, match.index).trimEnd();
    if (before === "" || /[.!?:;\]\)"”]$/.test(before)) continue;
    const near = latin.find((name) => withinOneEdit(written, name));
    if (near) report(written, near);
  }
  return found;
}
