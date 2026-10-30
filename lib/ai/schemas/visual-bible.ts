import { z } from "zod";

import { optionalText, text } from "@/lib/ai/schemas/text";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { STORY_LIMITS } from "@/lib/config/stories";
import { VISUAL_BIBLE_LIMITS, VISUAL_BIBLE_LOCATION_DIGEST, VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import { normalizeLocation } from "@/lib/visual-bible/locations";
import type { LookRunKind, VisualBibleRunKind } from "@/lib/visual-bible/types";

/**
 * The visual bible's output contracts (review item R-15; schema versions in
 * lib/ai/operations.ts). Drafting the cast's looks and redrafting one
 * character share one answer: looks keyed by the number the server gave each
 * character in the prompt's <cast> (1…n in bible order; a redraft's one
 * character is number 1). The model never writes a name — identity stays in
 * the story bible, and the server maps numbers back to bible names
 * (toVisualBibleResult). Every string is bounded by the character profile's
 * own limits (MEDIA_LIMITS, the same the profile save and the
 * media_characters columns enforce), so a suggestion the user takes over
 * always fits the profile, and every string is storable
 * (lib/ai/schemas/text.ts).
 *
 * The answer is a suggestion: it is stored in the run's result and reaches a
 * profile only through the user's own save (saveCharacterProfile's revision
 * compare-and-swap) — never written to media_characters by a run.
 */

const characterNumber = () => z.number().int().min(1).max(VISUAL_BIBLE_LIMITS.castMax);

/** One character's drafted look. */
export const lookDraftSchema = z.object({
  number: characterNumber().describe("The character's number in <cast>."),
  appearance: text(MEDIA_LIMITS.appearanceMaxChars).describe(
    "What the camera sees of the person: an adult age range, face, hair, build and distinctive features.",
  ),
  wardrobe: text(MEDIA_LIMITS.wardrobeMaxChars).describe(
    "The character's default outfit for most of the story: garments, fabrics and colors fitting the setting and era.",
  ),
  consistentTraits: text(MEDIA_LIMITS.traitsMaxChars).describe(
    "What stays the same in every shot: signature items, colors and accessories.",
  ),
});

/**
 * The answer of both operations (also their provider schema,
 * lib/ai/schemas/provider.ts): every character in <cast> exactly once, with a
 * look or — when the story makes them a minor — skipped (parseCastLooks).
 */
export const castLooksSchema = z.object({
  characters: z.array(lookDraftSchema).max(VISUAL_BIBLE_LIMITS.castMax).describe("One entry per character who gets a look."),
  skipped: z
    .array(characterNumber())
    .max(VISUAL_BIBLE_LIMITS.castMax)
    .describe("The numbers of the characters the story makes a minor: no look is drafted for them (usually empty)."),
});

export type LookDraftAnswer = z.infer<typeof lookDraftSchema>;
export type CastLooksAnswer = z.infer<typeof castLooksSchema>;

const numbersOf = (castSize: number) => (castSize === 1 ? "the number 1" : `the numbers 1 to ${castSize}`);

/**
 * A whole-cast answer for a cast of `castSize` characters: every number from
 * 1 to castSize exactly once, in "characters" or in "skipped". Messages carry
 * numbers only, never text (a retry's correction note quotes them). An answer
 * that skips everyone is valid here; the service settles it as REFUSED (the
 * user isn't charged for nothing).
 */
export function parseCastLooks(value: unknown, castSize: number) {
  if (!Number.isInteger(castSize) || castSize < 1 || castSize > VISUAL_BIBLE_LIMITS.castMax) {
    throw new RangeError("parseCastLooks: castSize out of range");
  }
  return castLooksSchema
    .superRefine((answer, ctx) => {
      const seen = new Set<number>();
      const check = (number: number, path: (string | number)[]) => {
        if (number > castSize) {
          ctx.addIssue({ code: "custom", path, message: `Character ${number} isn't in <cast>: use ${numbersOf(castSize)}.` });
        } else if (seen.has(number)) {
          ctx.addIssue({ code: "custom", path, message: `Character ${number} is listed more than once.` });
        }
        seen.add(number);
      };
      answer.characters.forEach((look, index) => check(look.number, ["characters", index, "number"]));
      answer.skipped.forEach((number, index) => check(number, ["skipped", index]));
      const missing = Array.from({ length: castSize }, (_, index) => index + 1).filter((number) => !seen.has(number));
      if (missing.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["characters"],
          message:
            castSize === 1
              ? 'Missing character 1. Return it once, in "characters" or in "skipped".'
              : `Missing characters: ${missing.join(", ")}. Return each number from 1 to ${castSize} once, in "characters" or in "skipped".`,
        });
      }
    })
    .safeParse(value);
}

/** A redraft's answer: its one character (number 1), in "characters" or in "skipped" — exactly one of them. */
export function parseCharacterLook(value: unknown) {
  return parseCastLooks(value, 1);
}

// ------------------------------------------------------------ stored result

/**
 * A bible name's key, as the database keys characters (media_characters.name_key,
 * visual_bible_runs.target_name_key: lower(btrim(name))) and the media service
 * matches them. Drafts are keyed by it.
 */
export function lookNameKey(name: string): string {
  return name.trim().toLowerCase();
}

const storedName = () => text(VISUAL_BIBLE_LIMITS.nameMax);
/** Lower-casing can lengthen a name ("İ" → "i̇", two code units), never more than twice; it must match the name anyway. */
const storedKey = () => text(2 * VISUAL_BIBLE_LIMITS.nameMax);

const storedLookSchema = z.object({
  nameKey: storedKey(),
  name: storedName(),
  appearance: text(MEDIA_LIMITS.appearanceMaxChars),
  wardrobe: text(MEDIA_LIMITS.wardrobeMaxChars),
  consistentTraits: text(MEDIA_LIMITS.traitsMaxChars),
});

const storedSkipSchema = z.object({ nameKey: storedKey(), name: storedName() });

/**
 * A completed run's result (visual_bible_runs.result), as the service stores
 * it after mapping the answer's numbers to bible names: one entry per
 * character, keyed by its name key. Validated again whenever it is read
 * (lib/db) — stored jsonb is never trusted blindly.
 */
export const visualBibleResultSchema = z
  .object({
    characters: z.array(storedLookSchema).max(VISUAL_BIBLE_LIMITS.castMax),
    skipped: z.array(storedSkipSchema).max(VISUAL_BIBLE_LIMITS.castMax),
  })
  .superRefine((result, ctx) => {
    const seen = new Set<string>();
    const check = (entry: { nameKey: string; name: string }, path: (string | number)[]) => {
      if (entry.nameKey !== lookNameKey(entry.name)) {
        ctx.addIssue({ code: "custom", path: [...path, "nameKey"], message: "The name key doesn't match the name." });
      } else if (seen.has(entry.nameKey)) {
        ctx.addIssue({ code: "custom", path: [...path, "nameKey"], message: "The character is listed more than once." });
      }
      seen.add(entry.nameKey);
    };
    result.characters.forEach((entry, index) => check(entry, ["characters", index]));
    result.skipped.forEach((entry, index) => check(entry, ["skipped", index]));
  });

export type VisualBibleResult = z.infer<typeof visualBibleResultSchema>;

/**
 * A stored result, validated on read for its run's kind. The looks' kinds: a
 * completed run drafted at least one look (one that drafts none is settled as
 * REFUSED), and a redraft's result is exactly its one character. A location
 * extraction ("locations", phase 2): its own result (locationsRunResultSchema).
 * A result of one kind never validates as another's.
 */
export function parseVisualBibleResult(value: unknown, kind: LookRunKind): z.ZodSafeParseResult<VisualBibleResult>;
export function parseVisualBibleResult(value: unknown, kind: "locations"): z.ZodSafeParseResult<LocationsRunResult>;
export function parseVisualBibleResult(
  value: unknown,
  kind: VisualBibleRunKind,
): z.ZodSafeParseResult<VisualBibleResult> | z.ZodSafeParseResult<LocationsRunResult>;
export function parseVisualBibleResult(
  value: unknown,
  kind: VisualBibleRunKind,
): z.ZodSafeParseResult<VisualBibleResult> | z.ZodSafeParseResult<LocationsRunResult> {
  if (kind === "locations") return locationsRunResultSchema.safeParse(value);
  return visualBibleResultSchema
    .superRefine((result, ctx) => {
      if (result.characters.length === 0) {
        ctx.addIssue({ code: "custom", path: ["characters"], message: "A completed run has at least one look." });
      }
      if (kind === "character_look" && (result.characters.length !== 1 || result.skipped.length !== 0)) {
        ctx.addIssue({ code: "custom", path: [], message: "A redraft's result is its one character's look." });
      }
    })
    .safeParse(value);
}

/** A character of the run's cast as the prompt numbered it (lib/visual-bible/digest.ts castForRun). */
export type NumberedName = { number: number; name: string; nameKey: string };

/**
 * The stored result of a validated answer: each number mapped back to the
 * bible name it stood for, in cast order. Names and keys come only from the
 * cast the server built, never from the model.
 */
export function toVisualBibleResult(answer: CastLooksAnswer, cast: readonly NumberedName[]): VisualBibleResult {
  const byNumber = new Map(cast.map((member) => [member.number, member]));
  const member = (number: number) => {
    const found = byNumber.get(number);
    if (!found) throw new RangeError("toVisualBibleResult: a number outside the cast");
    return found;
  };
  const characters = [...answer.characters]
    .sort((a, b) => a.number - b.number)
    .map((look) => {
      const { name, nameKey } = member(look.number);
      return { nameKey, name, appearance: look.appearance, wardrobe: look.wardrobe, consistentTraits: look.consistentTraits };
    });
  const skipped = [...answer.skipped]
    .sort((a, b) => a - b)
    .map((number) => {
      const { name, nameKey } = member(number);
      return { nameKey, name };
    });
  return { characters, skipped };
}

// ------------------------------------------------------- locations (phase 2)

/*
 * Extracting the story's locations (operation extractLocations, run kind
 * "locations"; decision S-5). The prompt numbers the scene groups — the
 * unmapped scenes, grouped by their script location text — in
 * <scene_groups> (1…n) and the story's saved locations in
 * <existing_locations> (1…m, fixed entries). The answer puts every group
 * number in exactly one entry: an existing location ("existing": its number)
 * or a new one ("existing": 0, with its drafted text) — or, only once every
 * new location the run may add is used, in "unplaced". The server maps
 * numbers back to its scenes and location ids (planLocationExtraction,
 * lib/visual-bible/locations.ts): the model never names a scene or an id.
 *
 * Drafted text is bounded by what an extraction may draft
 * (VISUAL_BIBLE_LOCATION_LIMITS.draft*, within the columns' limits) and
 * storable. A saved location's text is never changed: whatever the model
 * writes for an existing entry is validated (storable, bounded) and ignored.
 */

const { perStory, newPerRun, nameMax, draftDescriptionMax, draftNotesMax } = VISUAL_BIBLE_LOCATION_LIMITS;
const { groupsMax } = VISUAL_BIBLE_LOCATION_DIGEST;

const groupNumber = () => z.number().int().min(1).max(groupsMax);

/**
 * A drafted field that may be empty (an existing entry's fields, notes with
 * nothing to say): optionalText without its null, so the provider schema
 * stays free of unions. Trimmed, bounded and storable like every output string.
 */
const draftText = (max: number) => optionalText(max).unwrap();

/** One entry of an extraction's answer: an existing location or a new one, with the scene groups that take place there. */
export const locationDraftSchema = z.object({
  existing: z
    .number()
    .int()
    .min(0)
    .max(perStory)
    .describe("0 for a new location; otherwise the number of the entry in <existing_locations> where these groups take place."),
  name: draftText(nameMax).describe(
    "A new location's short, specific name, in the story's language. Empty for an existing location.",
  ),
  description: draftText(draftDescriptionMax).describe(
    "A new location for an image model, in 2 to 4 sentences: the place, its era, its architecture or interior, its palette, its lighting and its mood. No people, no plot, no rendering style. Empty for an existing location.",
  ),
  dayNotes: draftText(draftNotesMax).describe(
    "A new location only: what changes in daylight (also used at dawn and dusk). Empty when nothing changes, and for an existing location.",
  ),
  nightNotes: draftText(draftNotesMax).describe(
    "A new location only: what changes at night. Empty when nothing changes, and for an existing location.",
  ),
  groups: z
    .array(groupNumber())
    .max(groupsMax)
    .describe("The numbers of the groups in <scene_groups> that take place here."),
});

/**
 * An extraction's answer (also its provider schema, lib/ai/schemas/provider.ts:
 * every field required, no union). Validated with parseLocationExtraction.
 */
export const locationExtractionSchema = z.object({
  locations: z
    .array(locationDraftSchema)
    .max(perStory + newPerRun)
    .describe("The locations the groups take place in: existing ones they belong to, and new ones."),
  unplaced: z
    .array(groupNumber())
    .max(groupsMax)
    .describe("Groups left over once you have added every new location you may add (otherwise empty)."),
});

export type LocationDraftAnswer = z.infer<typeof locationDraftSchema>;
export type LocationExtractionAnswer = z.infer<typeof locationExtractionSchema>;

/**
 * A validated extraction, normalized: the groups each saved location gets (by
 * its number in <existing_locations>; entries of the same location merged),
 * the new locations in the answer's order (their index is their position),
 * and the groups left unplaced. Group numbers ascending.
 */
export type LocationExtraction = {
  existing: { number: number; groups: number[] }[];
  created: { name: string; description: string; dayNotes: string; nightNotes: string; groups: number[] }[];
  unplaced: number[];
};

/** What an answer is checked against: the digest's numbering and how many new locations the run may add. */
export type LocationExtractionOptions = {
  /** Groups in <scene_groups>, numbered 1…groupCount. */
  groupCount: number;
  /** Entries in <existing_locations>, numbered 1…existingCount. */
  existingCount: number;
  /** Their names, in number order (a new entry named like one of them is that location). */
  existingNames: readonly string[];
  /** New locations the run may add (locationsMaxNew, lib/visual-bible/locations.ts). */
  maxNew: number;
};

type Issue = { path: (string | number)[]; message: string };

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Something visible: not only whitespace, control or format characters (e.g. U+200B), which would show as blank. */
const VISIBLE = /[^\s\p{Cc}\p{Cf}]/u;
const isBlank = (text: string) => !VISIBLE.test(text);

/** At most this many numbers in a message (a retry's correction note quotes it). */
const LISTED_NUMBERS = 30;

function listNumbers(numbers: readonly number[]): string {
  const shown = numbers.slice(0, LISTED_NUMBERS).join(", ");
  return numbers.length > LISTED_NUMBERS ? `${shown} and ${numbers.length - LISTED_NUMBERS} more` : shown;
}

/**
 * The checks and the normalization of S-5, in one pass (messages carry
 * numbers only, never text: a retry's correction note quotes them).
 *
 * Refused: an existing number outside <existing_locations>; a group number
 * unknown, listed twice (across locations and "unplaced") or missing; a new
 * location without a name or description (or with one made only of
 * invisible characters: whitespace, control or format characters such as
 * U+200B); two new locations with the same name (normalizeLocation); more
 * new locations than maxNew; "unplaced" used while fewer than maxNew new
 * locations were added.
 *
 * Normalized: entries of the same existing location are merged; a new entry
 * named like a saved location (normalizeLocation) is that location, its text
 * ignored; an existing entry's text is ignored; a new entry with no group
 * adds nothing (it is left out); a new name's whitespace runs become one space.
 */
function interpretLocationExtraction(
  answer: LocationExtractionAnswer,
  options: LocationExtractionOptions,
): { issues: Issue[]; extraction: LocationExtraction } {
  const { groupCount, existingCount, existingNames, maxNew } = options;
  const issues: Issue[] = [];

  // A saved location's normalized name → its number (the first, should two normalize alike).
  const savedNames = new Map<string, number>();
  existingNames.forEach((name, index) => {
    const key = normalizeLocation(name);
    if (key !== "" && !savedNames.has(key)) savedNames.set(key, index + 1);
  });

  const existingGroups = new Map<number, number[]>();
  const created: LocationExtraction["created"] = [];
  const newNames = new Map<string, number>();

  answer.locations.forEach((entry, index) => {
    const at = index + 1;
    if (entry.existing > existingCount) {
      issues.push({
        path: ["locations", index, "existing"],
        message:
          existingCount === 0
            ? `Location ${at}: <existing_locations> is empty, so "existing" must be 0 (a new location).`
            : `Location ${at}: existing location ${entry.existing} isn't in <existing_locations>: use 0 for a new location or ${existingCount === 1 ? "1" : `1 to ${existingCount}`}.`,
      });
      return;
    }
    const sameAsSaved = entry.existing === 0 ? savedNames.get(normalizeLocation(entry.name)) : undefined;
    const number = sameAsSaved ?? entry.existing;
    if (number > 0) {
      existingGroups.set(number, [...(existingGroups.get(number) ?? []), ...entry.groups]);
      return;
    }
    if (entry.groups.length === 0) return;
    if (isBlank(entry.name)) {
      issues.push({ path: ["locations", index, "name"], message: `Location ${at} is new but has no name.` });
    }
    if (isBlank(entry.description)) {
      issues.push({ path: ["locations", index, "description"], message: `Location ${at} is new but has no description.` });
    }
    const key = normalizeLocation(entry.name);
    if (key !== "") {
      const first = newNames.get(key);
      if (first === undefined) newNames.set(key, at);
      else {
        issues.push({
          path: ["locations", index, "name"],
          message: `Locations ${first} and ${at} are both new and have the same name: make them one location.`,
        });
      }
    }
    created.push({
      // A name stays on one line (the page and later prompts show it as one).
      name: entry.name.replace(/\s+/g, " "),
      description: entry.description,
      dayNotes: entry.dayNotes,
      nightNotes: entry.nightNotes,
      groups: [...entry.groups].sort((a, b) => a - b),
    });
  });

  if (created.length > maxNew) {
    issues.push({
      path: ["locations"],
      message:
        maxNew === 0
          ? 'No new location can be added: put each group in an existing location or in "unplaced".'
          : `Too many new locations: ${created.length}, at most ${maxNew}. Merge places that are the same, or put the groups left over in "unplaced".`,
    });
  }

  const seen = new Set<number>();
  const groupNumbers = groupCount === 1 ? "the number 1" : `the numbers 1 to ${groupCount}`;
  const checkGroup = (group: number, path: (string | number)[]) => {
    if (group > groupCount) issues.push({ path, message: `Group ${group} isn't in <scene_groups>: use ${groupNumbers}.` });
    else if (seen.has(group)) issues.push({ path, message: `Group ${group} is listed more than once.` });
    seen.add(group);
  };
  answer.locations.forEach((entry, index) => entry.groups.forEach((group, at) => checkGroup(group, ["locations", index, "groups", at])));
  answer.unplaced.forEach((group, at) => checkGroup(group, ["unplaced", at]));
  const missing = Array.from({ length: groupCount }, (_, index) => index + 1).filter((group) => !seen.has(group));
  if (missing.length > 0) {
    issues.push({
      path: ["locations"],
      message: `Missing ${plural(missing.length, "group", "groups")}: ${listNumbers(missing)}. Put each group from 1 to ${groupCount} in exactly one location's "groups", or in "unplaced".`,
    });
  }

  if (answer.unplaced.length > 0 && created.length < maxNew) {
    issues.push({
      path: ["unplaced"],
      message: `"unplaced" is only for groups left over once ${maxNew} new ${plural(maxNew, "location is", "locations are")} added: put each of these groups in an existing location or a new one.`,
    });
  }

  return {
    issues,
    extraction: {
      existing: [...existingGroups.entries()]
        .filter(([, groups]) => groups.length > 0)
        .sort(([a], [b]) => a - b)
        .map(([number, groups]) => ({ number, groups: [...groups].sort((a, b) => a - b) })),
      created,
      unplaced: [...answer.unplaced].sort((a, b) => a - b),
    },
  };
}

/**
 * An extraction's answer for the digest it was asked about (decision S-5):
 * the full schema, the cross checks, then the normalization
 * (interpretLocationExtraction). Throws on options the schema can't express
 * (a programming error, never the model's).
 */
export function parseLocationExtraction(value: unknown, options: LocationExtractionOptions): z.ZodSafeParseResult<LocationExtraction> {
  const { groupCount, existingCount, existingNames, maxNew } = options;
  if (!Number.isInteger(groupCount) || groupCount < 1 || groupCount > groupsMax) {
    throw new RangeError("parseLocationExtraction: groupCount out of range");
  }
  if (!Number.isInteger(existingCount) || existingCount < 0 || existingCount > perStory || existingNames.length !== existingCount) {
    throw new RangeError("parseLocationExtraction: existingCount out of range or not matching existingNames");
  }
  if (!Number.isInteger(maxNew) || maxNew < 0 || maxNew > Math.min(newPerRun, perStory - existingCount)) {
    throw new RangeError("parseLocationExtraction: maxNew out of range");
  }
  return locationExtractionSchema
    .superRefine((answer, ctx) => {
      for (const issue of interpretLocationExtraction(answer, options).issues) {
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    })
    .transform((answer) => interpretLocationExtraction(answer, options).extraction)
    .safeParse(value);
}

// ------------------------------------------------- the extraction's stored result

/** Scenes one story can have: every episode of the outline at its most scenes. */
const STORY_SCENES_MAX = STORY_LIMITS.episodesMax * EPISODE_LIMITS.scenesMax;

const sceneCount = () => z.number().int().min(0).max(STORY_SCENES_MAX);

/**
 * A completed extraction's result (visual_bible_runs.result for kind
 * "locations"; decision S-6), written when the run's mappings are applied:
 * the locations it added (their ids and names; their text lives in
 * media_locations), the scenes it mapped, the scenes it left unplaced and the
 * scenes whose mapping, written meanwhile by the user or carry-over, was kept.
 * Bounded and validated again whenever it is read.
 */
export const locationsRunResultSchema = z
  .object({
    newLocations: z.array(z.object({ id: z.guid(), name: text(nameMax) })).max(newPerRun),
    mappedScenes: sceneCount(),
    unplacedScenes: sceneCount(),
    keptScenes: sceneCount(),
  })
  .superRefine((result, ctx) => {
    const ids = new Set<string>();
    result.newLocations.forEach((location, index) => {
      const id = location.id.toLowerCase();
      if (ids.has(id)) ctx.addIssue({ code: "custom", path: ["newLocations", index, "id"], message: "A location is listed more than once." });
      ids.add(id);
    });
    if (result.mappedScenes + result.unplacedScenes + result.keptScenes > STORY_SCENES_MAX) {
      ctx.addIssue({ code: "custom", path: [], message: `A story has at most ${STORY_SCENES_MAX} scenes.` });
    }
  });

export type LocationsRunResult = z.infer<typeof locationsRunResultSchema>;
