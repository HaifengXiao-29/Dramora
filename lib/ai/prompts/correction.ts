import type { z } from "zod";

/**
 * The note appended to the prompt of a retry after the model's previous
 * answer was rejected (part of every operation's prompt: bump the prompt
 * versions in lib/ai/operations.ts when it changes).
 *
 * It is written by the server from the validation result only: field paths
 * and the schema's own rules (limits, allowed values, our refinement
 * messages) — never any of the rejected answer's content, which can echo the
 * user's text. Retrying with the same prompt tends to repeat the same
 * mistake (most often a length or count limit, which the provider's
 * structured output doesn't enforce); naming it makes the retry likelier to pass.
 */

/** At most this many problems are listed (the rest are summarized as a count). */
const MAX_LISTED = 8;
/** A longer field path is cut (its start still locates the field). */
const MAX_PATH = 120;
/** Our refinement messages are short sentences; anything longer is cut. */
const MAX_MESSAGE = 200;
/**
 * The listed problems together stay within this many characters: a problem
 * that doesn't fit is counted instead of listed — a line is never cut, so an
 * enum's allowed values are always given in full (the analyzer's longest list
 * is ~230 characters; eight of them fit).
 */
const MAX_LISTING = 2_400;

type Issue = z.core.$ZodIssue;

/** A field path such as "characters[2].name" (schema keys and indexes only). */
export function formatIssuePath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else if (typeof segment === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(segment)) out += out ? `.${segment}` : segment;
    else out += out ? ".?" : "?";
  }
  if (!out) return "(the whole answer)";
  return out.length > MAX_PATH ? `${out.slice(0, MAX_PATH - 1)}…` : out;
}

function sizeNoun(origin: string): string {
  if (origin === "string") return "characters";
  if (origin === "array" || origin === "set") return "items";
  return "";
}

/** The rule an issue broke, from its code and the schema's parameters (never the received value). */
export function describeIssue(issue: Issue): string {
  switch (issue.code) {
    case "invalid_type":
      return `must be ${issue.expected}`;
    case "too_big": {
      const noun = sizeNoun(issue.origin);
      return noun ? `too long: at most ${String(issue.maximum)} ${noun}` : `too large: at most ${String(issue.maximum)}`;
    }
    case "too_small": {
      const noun = sizeNoun(issue.origin);
      if (noun === "characters" && Number(issue.minimum) === 1) return "must not be empty";
      return noun ? `too short: at least ${String(issue.minimum)} ${noun}` : `too small: at least ${String(issue.minimum)}`;
    }
    case "invalid_value":
      return `must be one of: ${issue.values.map((value) => JSON.stringify(value)).join(", ")}`;
    case "unrecognized_keys":
      return "contains fields that aren't in the schema";
    case "invalid_format":
      return `must be a valid ${issue.format}`;
    case "custom":
      // Our own refinement messages (lib/ai/schemas/*): fixed text and numbers only.
      return issue.message.length > MAX_MESSAGE ? `${issue.message.slice(0, MAX_MESSAGE - 1)}…` : issue.message;
    default:
      return "is invalid";
  }
}

/** The retry note for an answer that failed schema validation. */
export function buildSchemaCorrection(issues: readonly Issue[]): string {
  const lines: string[] = [];
  let length = 0;
  for (const issue of issues) {
    const line = `- ${formatIssuePath(issue.path)}: ${describeIssue(issue)}`;
    // The first problem is always listed; the rest while they fit.
    if (lines.length >= MAX_LISTED || (lines.length > 0 && length + line.length > MAX_LISTING)) break;
    lines.push(line);
    length += line.length;
  }
  const rest = issues.length - lines.length;
  if (rest > 0) lines.push(`- …and ${rest} more ${rest === 1 ? "problem" : "problems"}.`);
  return [
    "Your previous answer to this request was rejected because it broke the output schema:",
    ...lines,
    "Write the complete answer again from the start, keeping every field within the limits the schema describes (shorten or drop material rather than exceed a limit).",
  ].join("\n");
}

/** The retry note for an answer that wasn't valid JSON at all. */
export const INVALID_JSON_CORRECTION =
  "Your previous answer to this request was rejected because it was not valid JSON. Write the complete answer again from the start, as a single JSON object that matches the output schema and keeps every field within its limits.";

/** The prompt of a retry: the original prompt (unchanged, with its fences) followed by the note. */
export function withCorrection(prompt: string, correction: string | null): string {
  return correction ? `${prompt}\n\n${correction}` : prompt;
}
