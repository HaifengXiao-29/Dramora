import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { StoryBible, StoryCharacter } from "@/lib/ai/schemas/story";
import { lookNameKey, type NumberedName } from "@/lib/ai/schemas/visual-bible";
import { TIMES_OF_DAY, type TimeOfDay } from "@/lib/config/episodes";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { VISUAL_BIBLE_DIGEST, VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";

/**
 * What a visual-bible draft reads (review item R-15), built on the server,
 * deterministically, from stored data: the story bible, the episode scripts
 * (their generated versions' production packages) and the looks the user
 * saved. Pure: the same input always gives the same digest, so a retry sends
 * the same prompt and the price stays predictable. Bounded by
 * VISUAL_BIBLE_DIGEST (lib/config/visual-bible.ts): scripts are never sent
 * whole, only where each character appears.
 *
 * The prompt module (lib/ai/prompts/visual-bible.ts) fences every block as
 * data; this module only selects, collapses whitespace and cuts. Characters
 * are numbered by the server (castForRun) and the model answers by number,
 * so identity stays in the bible.
 */

export { lookNameKey };

/** A bible character as a run's cast numbers it: 1…n in bible order, or a redraft's one character as 1. */
export type CastMember = NumberedName & { character: StoryCharacter };

/** One episode's script as a draft reads it: the generated version's package (see lib/episodes/ancestor.ts). */
export type DigestScript = { episodeNumber: number; script: EpisodeScript };

/** A profile's saved look (media_characters), matched to bible characters by name key. */
export type SavedLook = {
  nameKey: string;
  displayName: string;
  appearance: string;
  wardrobe: string;
  consistentTraits: string;
};

/** Whitespace runs as one space, trimmed: names and excerpts stay on one line. */
export function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * A scene location's normalized form (also how identical place names are
 * grouped later, R-15 phase 2): NFKC (full-width → half-width), whitespace
 * collapsed and trimmed, lower-cased.
 */
export function normalizeLocation(text: string): string {
  return collapse(text.normalize("NFKC")).toLowerCase();
}

/** At most `max` UTF-16 code units, never inside a surrogate pair; a cut ends with "…". */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const char of text) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out.trimEnd()}…`;
}

/**
 * The cast a run drafts, as the prompt numbers it: the whole bible (null
 * target), or the one character whose name matches `target` by name key
 * (null when the current bible has no such character).
 */
export function castForRun(bible: StoryBible, target: string | null): CastMember[] | null {
  const members = bible.characters.map((character, index) => ({
    number: index + 1,
    name: character.name,
    nameKey: lookNameKey(character.name),
    character,
  }));
  if (target === null) return members;
  const key = lookNameKey(target);
  const found = members.find((member) => member.nameKey === key);
  return found ? [{ ...found, number: 1 }] : null;
}

// ------------------------------------------------------------ story and cast

/**
 * The whole bible (overview, world and season arc), as a costume designer
 * needs it: what the story is about, where and when it happens — and every
 * field that may state a character's age (e.g. "her twelve-year-old son" in
 * the core conflict or the arc), which the minors rule depends on. The
 * prompt's "no plot in a look" rule is about the answer, not the input.
 */
export function storyDigest(bible: StoryBible) {
  return { overview: bible.overview, world: bible.world, arc: bible.arc };
}

/** Who each character is (every bible field: role, personality, motivation, goal, weakness, relationships, arc), numbered as the run's cast. */
export function castDigest(cast: readonly CastMember[]) {
  return cast.map(({ number, character }) => ({
    number,
    name: collapse(character.name),
    role: character.role,
    personality: character.personality,
    motivation: character.motivation,
    goal: character.goal,
    weakness: character.weakness,
    relationships: character.relationships.map((relationship) => ({
      name: collapse(relationship.name),
      relationship: relationship.relationship,
    })),
    arc: character.arc,
  }));
}

/** A saved look's non-empty fields, each within its profile limit; null when it says nothing. */
function lookFields(look: SavedLook | undefined) {
  if (!look) return null;
  const fields = {
    appearance: clip(look.appearance.trim(), MEDIA_LIMITS.appearanceMaxChars),
    wardrobe: clip(look.wardrobe.trim(), MEDIA_LIMITS.wardrobeMaxChars),
    consistentTraits: clip(look.consistentTraits.trim(), MEDIA_LIMITS.traitsMaxChars),
  };
  const present = Object.entries(fields).filter(([, value]) => value !== "");
  return present.length > 0 ? (Object.fromEntries(present) as Partial<typeof fields>) : null;
}

/** The saved look of a bible name, matched the way the server matches profiles (its key, or its display name's). */
function savedLookFor(name: string, saved: readonly SavedLook[]): SavedLook | undefined {
  const key = lookNameKey(name);
  return saved.find((look) => look.nameKey === key) ?? saved.find((look) => lookNameKey(look.displayName) === key);
}

/** The looks the user already saved for the run's cast (material to refine, never to contradict), by number. */
export function savedLooksDigest(cast: readonly CastMember[], saved: readonly SavedLook[]) {
  return cast.flatMap(({ number, name }) => {
    const fields = lookFields(savedLookFor(name, saved));
    return fields ? [{ number, ...fields }] : [];
  });
}

/** For a redraft: the rest of the cast, with their saved looks, to keep the character visually distinct from them. */
export function otherCharactersDigest(bible: StoryBible, target: CastMember, saved: readonly SavedLook[]) {
  return bible.characters
    .filter((character) => lookNameKey(character.name) !== target.nameKey)
    .map((character) => {
      const look = lookFields(savedLookFor(character.name, saved));
      return { name: collapse(character.name), role: character.role, ...(look ? { look } : {}) };
    });
}

// ------------------------------------------------------------------ scripts

/**
 * The scripts a draft reads (and pins): ordered by episode number, one per
 * episode (the first given), at most VISUAL_BIBLE_LIMITS.episodesMax. The
 * service pins exactly these (visual_bible_runs.episode_versions).
 */
export function selectDigestScripts<T extends { episodeNumber: number }>(scripts: readonly T[]): T[] {
  const seen = new Set<number>();
  return [...scripts]
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
    .filter((entry) => {
      if (seen.has(entry.episodeNumber)) return false;
      seen.add(entry.episodeNumber);
      return true;
    })
    .slice(0, VISUAL_BIBLE_LIMITS.episodesMax);
}

const fold = (text: string) => collapse(text.normalize("NFKC")).toLowerCase();

/** Scripts that separate words with spaces: there a name only counts as a whole word ("Mara", not "Marathon"). */
const SPACED = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]/u;
const WORD = /[\p{L}\p{M}\p{Nd}]/u;
/** A first name usable on its own: letters only (no "Dr."), at least two. */
const FIRST_NAME = /^[\p{L}\p{M}'’-]{2,}$/u;

/** Whether `haystack` names `needle` (both folded): a substring, at word boundaries for spaced scripts. */
function mentions(haystack: string, needle: string): boolean {
  const first = needle[0] ?? "";
  const last = needle[needle.length - 1] ?? "";
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = haystack[at - 1];
    const after = haystack[at + needle.length];
    const startOk = !SPACED.test(first) || before === undefined || !WORD.test(before);
    const endOk = !SPACED.test(last) || after === undefined || !WORD.test(after);
    if (startOk && endOk) return true;
  }
  return false;
}

/**
 * The names each bible character goes by in scripts, folded: the full name,
 * and — in scripts that separate words with spaces — its first word when it
 * is distinct across the whole bible ("Mara" for "Mara Quinn"). A CJK name
 * counts only in full (a family name alone would match its relatives).
 */
function nameVariants(bible: StoryBible): Map<string, string[]> {
  const fulls = bible.characters.map((character) => fold(character.name));
  const firsts = fulls.map((full) => {
    const words = full.split(" ");
    return words.length >= 2 && FIRST_NAME.test(words[0]) && SPACED.test(words[0][0]) ? words[0] : null;
  });
  const variants = new Map<string, string[]>();
  bible.characters.forEach((character, index) => {
    const first = firsts[index];
    const distinct =
      first !== null &&
      !fulls.includes(first) &&
      firsts.every((other, otherIndex) => otherIndex === index || other !== first);
    variants.set(lookNameKey(character.name), distinct ? [fulls[index], first] : [fulls[index]]);
  });
  return variants;
}

type Appearance = {
  episodes: number[];
  scenes: number;
  times: Set<string>;
  /** Normalized → first spelling, in order of appearance. */
  locations: Map<string, string>;
  /** Folded → excerpt, in script order. */
  excerpts: Map<string, string>;
};

/** Up to `count` items spread evenly over the list (its start, middle and end), in order. */
function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  return Array.from({ length: count }, (_, index) => items[Math.floor((index * items.length) / count)]);
}

/** The JSON length a digest entry adds to the prompt (before indentation). */
const size = (value: unknown) => JSON.stringify(value).length;

/** One character's entry within `budget`: places first (within their share), then excerpts, each while it fits. */
function boundedEntry(number: number, appearance: Appearance, budget: number) {
  const entry = {
    number,
    inEpisodes: appearance.episodes,
    scenes: appearance.scenes,
    times: TIMES_OF_DAY.map((time) => time.value).filter((time): time is TimeOfDay => appearance.times.has(time)),
    locations: [] as string[],
    excerpts: [] as string[],
  };
  for (const location of appearance.locations.values()) {
    const locations = [...entry.locations, location];
    if (size(locations) > VISUAL_BIBLE_DIGEST.locationCharsPerCharacter || size({ ...entry, locations }) > budget) break;
    entry.locations = locations;
  }
  for (const excerpt of spread([...appearance.excerpts.values()], VISUAL_BIBLE_DIGEST.excerptsPerCharacter)) {
    const excerpts = [...entry.excerpts, excerpt];
    if (size({ ...entry, excerpts }) > budget) break;
    entry.excerpts = excerpts;
  }
  return entry;
}

/**
 * Where each character of the run's cast appears in the scripts: the
 * episodes and the number of scenes that list them (scene.characters, by
 * full name or distinct first name), the distinct times of day and places of
 * those scenes, and up to VISUAL_BIBLE_DIGEST.excerptsPerCharacter action
 * lines or visual directions of those scenes that name them, spread over the
 * season — each cut to excerptMaxChars. Dialogue is left out (it says how a
 * character talks, not how they look). Every entry stays within
 * scriptCharsPerCharacter, and all of them within scriptCharsTotal.
 * Characters who appear in no scene have no entry. Null when no script was read.
 */
export function scriptDigest(bible: StoryBible, cast: readonly CastMember[], scripts: readonly DigestScript[]) {
  const selected = selectDigestScripts(scripts);
  if (selected.length === 0) return null;
  const variants = nameVariants(bible);
  const appearances = new Map<number, Appearance>();

  for (const { episodeNumber, script } of selected) {
    for (const scene of script.scenes) {
      const listed = new Set(scene.characters.map(fold));
      const sceneText = [
        ...scene.lines.filter((line) => line.kind === "action").map((line) => line.text),
        scene.visualDirection,
      ];
      for (const member of cast) {
        const names = variants.get(member.nameKey) ?? [fold(member.name)];
        if (!names.some((name) => listed.has(name))) continue;
        const appearance = appearances.get(member.number) ?? {
          episodes: [],
          scenes: 0,
          times: new Set<string>(),
          locations: new Map<string, string>(),
          excerpts: new Map<string, string>(),
        };
        appearances.set(member.number, appearance);
        if (appearance.episodes[appearance.episodes.length - 1] !== episodeNumber) appearance.episodes.push(episodeNumber);
        appearance.scenes += 1;
        appearance.times.add(scene.timeOfDay);
        const place = normalizeLocation(scene.location);
        if (place && !appearance.locations.has(place)) appearance.locations.set(place, collapse(scene.location));
        for (const line of sceneText) {
          const folded = fold(line);
          if (!folded || appearance.excerpts.has(folded) || !names.some((name) => mentions(folded, name))) continue;
          appearance.excerpts.set(folded, clip(`E${episodeNumber}S${scene.number}: ${collapse(line)}`, VISUAL_BIBLE_DIGEST.excerptMaxChars));
        }
      }
    }
  }

  const appearing = cast.filter((member) => appearances.has(member.number));
  const budget = Math.min(
    VISUAL_BIBLE_DIGEST.scriptCharsPerCharacter,
    Math.floor(VISUAL_BIBLE_DIGEST.scriptCharsTotal / Math.max(1, appearing.length)),
  );
  return {
    episodes: selected.map((entry) => entry.episodeNumber),
    characters: appearing.map((member) => boundedEntry(member.number, appearances.get(member.number)!, budget)),
  };
}

// ------------------------------------------------------------------ the run

/** Everything a draft's prompt carries, by block (lib/ai/prompts/visual-bible.ts fences each one). */
export type LookDigest = {
  /** <story>: the overview and world; for a redraft also the rest of the cast. */
  story: ReturnType<typeof storyDigest> & { otherCharacters?: ReturnType<typeof otherCharactersDigest> };
  /** <cast>: the characters to draft, numbered. */
  cast: ReturnType<typeof castDigest>;
  /** <looks>: their saved looks (empty: none saved). */
  looks: ReturnType<typeof savedLooksDigest>;
  /** <scripts>: where they appear (null: no script read). */
  scripts: ReturnType<typeof scriptDigest>;
};

/**
 * The digest of a whole-cast draft (target null) or of one character's
 * redraft (its name; null when the bible has no such character). `cast` is
 * the numbering the answer is keyed by (toVisualBibleResult).
 */
export function buildLookDigest(input: {
  bible: StoryBible;
  target: string | null;
  scripts: readonly DigestScript[];
  savedLooks: readonly SavedLook[];
}): { cast: CastMember[]; digest: LookDigest } | null {
  const cast = castForRun(input.bible, input.target);
  if (!cast) return null;
  const story = storyDigest(input.bible);
  return {
    cast,
    digest: {
      story: input.target === null ? story : { ...story, otherCharacters: otherCharactersDigest(input.bible, cast[0], input.savedLooks) },
      cast: castDigest(cast),
      looks: savedLooksDigest(cast, input.savedLooks),
      scripts: scriptDigest(input.bible, cast, input.scripts),
    },
  };
}
