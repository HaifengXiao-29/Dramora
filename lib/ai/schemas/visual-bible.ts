import { z } from "zod";

import { text } from "@/lib/ai/schemas/text";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";
import type { VisualBibleRunKind } from "@/lib/visual-bible/types";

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
 * A stored result, validated on read for its run's kind: a completed run
 * drafted at least one look (one that drafts none is settled as REFUSED), and
 * a redraft's result is exactly its one character.
 */
export function parseVisualBibleResult(value: unknown, kind: VisualBibleRunKind) {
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
