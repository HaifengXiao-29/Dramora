/**
 * The visual bible's shared types (review item R-15): what the story page
 * reads (lib/db/visual-bible.ts) and what its actions answer
 * (lib/visual-bible/actions.ts). Client-safe: types only.
 *
 * Phase 1 drafts character looks. A draft is a suggestion: it lives in the
 * run's result and reaches a character's profile only when the user moves it
 * into the profile form and saves (saveCharacterProfile's revision
 * compare-and-swap). Identity stays in the story bible — drafts are keyed by
 * the bible name's key (lower(trim(name)), as media_characters.name_key).
 */

/** The run kinds of phase 1 (phase 2 adds "locations"). */
export type VisualBibleRunKind = "cast_looks" | "character_look";

/** The three profile fields a look fills (media_characters columns; bounds in MEDIA_LIMITS). */
export type CharacterLook = {
  appearance: string;
  /** The character's default wardrobe (per-episode or per-scene outfits may come later; R-15 V-3). */
  wardrobe: string;
  consistentTraits: string;
};

/** The latest drafted look of one bible character. */
export type LookDraft = {
  nameKey: string;
  /** The bible name as the run read it. */
  name: string;
  look: CharacterLook;
  runId: string;
  kind: VisualBibleRunKind;
  /** The story version whose bible the run read. */
  storyVersionId: string;
  completedAt: string;
  /** False when the story's current version is another one (the page says "from an earlier story version"). */
  fromCurrentStoryVersion: boolean;
};

/** A character the latest run left out because the story makes them a minor (no look is drafted for minors). */
export type SkippedCharacter = {
  nameKey: string;
  name: string;
  runId: string;
  /** The story version whose bible the run read. */
  storyVersionId: string;
  /** False when the story has changed since: the skip may no longer hold (the page offers a draft again). */
  fromCurrentStoryVersion: boolean;
};

/** A run that ended without a result, for honest status on the page. */
export type FailedLookRun = {
  runId: string;
  kind: VisualBibleRunKind;
  /** The character a redraft targeted; null for a whole-cast draft. */
  targetNameKey: string | null;
  /** A code from lib/visual-bible/errors.ts. */
  errorCode: string;
  creditsCharged: number;
  /** True when the charge was refunded (or nothing was charged); false = refund pending. */
  refunded: boolean;
  at: string;
};

/** What the story page knows about the cast's drafted looks. */
export type StoryLookDrafts = {
  /** The latest completed draft per bible name key (a whole-cast draft or a redraft, whichever completed last). */
  drafts: Readonly<Record<string, LookDraft>>;
  /** Characters the latest whole-cast draft skipped, by name key. */
  skipped: Readonly<Record<string, SkippedCharacter>>;
  /** The run in progress for this story, if any (at most one at a time). */
  processing: { runId: string; kind: VisualBibleRunKind; targetNameKey: string | null; startedAt: string } | null;
  /** The newest run, when it failed (shown until a later run completes). */
  lastFailure: FailedLookRun | null;
};

/**
 * What a visual-bible action answers. Success copy comes from the
 * dictionaries by `outcome`; a refusal or failure carries the errors module's
 * message (English until i18n phase 3) and whether a fresh retry may help.
 */
export type VisualBibleActionResult =
  | { status: "ok"; outcome: "drafted" | "skipped"; replayed: boolean }
  | { status: "error"; code: string; message: string; retryable: boolean };
