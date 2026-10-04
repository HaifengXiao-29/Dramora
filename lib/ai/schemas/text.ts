import { z } from "zod";

/**
 * The string builders of every AI output schema (lib/ai/schemas/*): trimmed,
 * bounded and storable. Postgres refuses U+0000 and ill-formed UTF-16 (a lone
 * surrogate, which JSON's \uXXXX escapes can carry) in text and jsonb, so
 * output that passed validation would still fail the save. Rejected here, it
 * is invalid output like any other: retried once with a correction note, then
 * counted toward the user's failure budget — never stored, never an uncounted
 * save failure.
 *
 * A refinement, not a transform: the provider's JSON schema is generated from
 * these schemas (lib/ai/anthropic.ts), which a transform can't be, and the
 * refinement leaves that schema unchanged.
 */

/** The refinement's message; the retry's correction note quotes it (lib/ai/prompts/correction.ts). */
export const STORABLE_TEXT_MESSAGE = "Use plain text without control characters.";

/** Whether Postgres can store the string in text and jsonb: no U+0000, no lone surrogate. */
export function isStorableText(value: string): boolean {
  return !value.includes("\u0000") && value.isWellFormed();
}

/** A required string of 1…max characters (after trimming). */
export const text = (max: number) => z.string().trim().min(1).max(max).refine(isStorableText, STORABLE_TEXT_MESSAGE);

/** A string of at most max characters (after trimming), or null. */
export const optionalText = (max: number) =>
  z.string().trim().max(max).refine(isStorableText, STORABLE_TEXT_MESSAGE).nullable();
