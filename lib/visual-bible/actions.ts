"use server";

import { revalidatePath } from "next/cache";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import { consumeRateLimit, userSubject } from "@/lib/rate-limit";
import {
  createLocationSchema,
  draftCastLooksSchema,
  extractLocationsSchema,
  mergeLocationsSchema,
  moveSceneSchema,
  redraftCharacterLookSchema,
  removeLocationSchema,
  updateLocationSchema,
  type CreateLocationInput,
  type DraftCastLooksInput,
  type ExtractLocationsInput,
  type MergeLocationsInput,
  type MoveSceneInput,
  type RedraftCharacterLookInput,
  type RemoveLocationInput,
  type UpdateLocationInput,
} from "@/lib/validation/visual-bible";
import {
  VISUAL_BIBLE_ERROR_MESSAGES,
  isVisualBibleError,
  locationErrorMessage,
  type VisualBibleErrorCode,
} from "@/lib/visual-bible/errors";
import {
  getVisualBibleService,
  type DraftLooksOutcome,
  type DraftLooksRequest,
  type ExtractLocationsOutcome,
  type LocationEditOutcome,
} from "@/lib/visual-bible/service";
import type {
  ExtractLocationsActionResult,
  LocationEditActionResult,
  VisualBibleActionError,
  VisualBibleActionResult,
  VisualBibleRunKind,
} from "@/lib/visual-bible/types";

/**
 * Visual bible server actions (review item R-15). Phase 1: the story page's
 * "Draft looks" (every character of the bible) and "Redraft" (one
 * character). Phase 2: "Extract locations" (paid) and the free location
 * edits — add, save, move a scene, merge, remove. The browser sends only
 * ids, its request id, the story version (or script version, or location
 * revision) the page showed, a bible name, an optional direction and a
 * location's own text: the user comes from the session, and access,
 * ownership, cost, model and limits are the service's
 * (lib/visual-bible/service.ts). Look drafts are suggestions the page shows
 * next to each profile; nothing here writes a profile.
 *
 * Success copy comes from the dictionaries by `outcome`; refusals and
 * failures carry the errors module's message (English until i18n phase 3;
 * an extraction's and a location edit's worded for locations).
 */

export type {
  CreateLocationInput,
  DraftCastLooksInput,
  ExtractLocationsInput,
  MergeLocationsInput,
  MoveSceneInput,
  RedraftCharacterLookInput,
  RemoveLocationInput,
  UpdateLocationInput,
};

const storyPath = (id: string) => `/dashboard/stories/${id}`;

/**
 * Failures a fresh retry wouldn't fix: something has to change first (a
 * reload, access, the story or its scripts, a finished run, a limit's window,
 * the user's own text) — nothing was claimed or charged.
 */
const NOT_RETRYABLE: readonly VisualBibleErrorCode[] = [
  "UNAUTHORIZED",
  "INVALID_INPUT",
  "MEDIA_UNAVAILABLE",
  "NO_MEDIA_ACCESS",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "NOT_READY",
  "CHARACTER_NOT_IN_STORY",
  "CHARACTER_SKIPPED_MINOR",
  "GENERATION_IN_PROGRESS",
  "REFUSED",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
  "NO_SCRIPTS",
  "NOTHING_TO_EXTRACT",
  "LOCATION_LIMIT",
  "LOCATION_NAME_TAKEN",
  "LOCATION_CHANGED",
  "LOCATION_NOT_FOUND",
  "LOCATION_IN_USE",
  "SCRIPT_CHANGED",
  "SCENE_NOT_FOUND",
  "EDIT_LIMIT",
];

/**
 * Refusals that started nothing — no run claimed (or the claim undone at
 * once), nothing charged, no AI call — so they record no analytics: a client
 * resubmitting them can't write rows. INSUFFICIENT_CREDITS is still recorded
 * (a funnel signal); each one used an attempt, so the hourly limit bounds it.
 */
const VISUAL_BIBLE_PRE_CLAIM: readonly VisualBibleErrorCode[] = [
  "GENERATOR_UNAVAILABLE",
  "MEDIA_UNAVAILABLE",
  "NO_MEDIA_ACCESS",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "NOT_READY",
  "CHARACTER_NOT_IN_STORY",
  "CHARACTER_SKIPPED_MINOR",
  "GENERATION_IN_PROGRESS",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
  "NO_SCRIPTS",
  "NOTHING_TO_EXTRACT",
  "LOCATION_LIMIT",
];

/** The two wordings of a refusal: the looks' (phase 1), and the locations' (an extraction, a location edit). */
type Wording = "looks" | "locations";

const refusal = (code: VisualBibleErrorCode, wording: Wording = "looks"): VisualBibleActionError => ({
  status: "error",
  code,
  message: wording === "locations" ? locationErrorMessage(code) : VISUAL_BIBLE_ERROR_MESSAGES[code],
  retryable: !NOT_RETRYABLE.includes(code),
});

/** The first field message of the validation (the schemas word every one); anything else gets the generic one. */
function invalid(error: { issues: { message: string; path: PropertyKey[] }[] }, wording: Wording = "looks"): VisualBibleActionError {
  const issue = error.issues.find((candidate) => candidate.path.length > 0);
  return { ...refusal("INVALID_INPUT", wording), message: issue?.message ?? VISUAL_BIBLE_ERROR_MESSAGES.INVALID_INPUT };
}

/** Records a failed run, unless it was a refusal that started nothing (VISUAL_BIBLE_PRE_CLAIM). */
async function trackFailure(userId: string, operation: VisualBibleRunKind, error: unknown): Promise<void> {
  if (isVisualBibleError(error) && VISUAL_BIBLE_PRE_CLAIM.includes(error.code)) return;
  const reason = isVisualBibleError(error) ? error.code : "INTERNAL";
  await track("visual_bible_generation_failed", { userId, properties: { operation, reason } });
}

/** What the page is told about a run the service answered for (a fresh one, or a replay's earlier run). */
function answer(outcome: DraftLooksOutcome): VisualBibleActionResult {
  // A replayed request reports what actually happened to the first submission.
  if (outcome.status === "failed") return refusal("GENERATION_FAILED");
  // Still running (another tab, or a reload during the first submission): the page polls until it settles.
  if (outcome.status === "processing") return refusal("GENERATION_IN_PROGRESS");
  return { status: "ok", outcome: (outcome.skippedCount ?? 0) > 0 ? "skipped" : "drafted", replayed: outcome.replayed };
}

async function run(userId: string, request: DraftLooksRequest): Promise<VisualBibleActionResult> {
  let outcome: DraftLooksOutcome;
  try {
    outcome = await getVisualBibleService().generate(request);
  } catch (error) {
    await trackFailure(userId, request.kind, error);
    // Credits changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath(storyPath(request.storyId));
    if (isVisualBibleError(error)) return refusal(error.code);
    logger.error("visual_bible.action_failed", { userId, kind: request.kind, error });
    return refusal("INTERNAL");
  }

  // A replayed request was already counted when it first ran.
  if (!outcome.replayed) await track("visual_bible_generated", { userId, properties: { operation: request.kind } });
  revalidatePath(storyPath(outcome.storyId));
  return answer(outcome);
}

/** Drafts a look (appearance, default wardrobe, consistent traits) for every character of the story bible (paid). */
export async function draftCastLooksAction(input: DraftCastLooksInput): Promise<VisualBibleActionResult> {
  const context = await getAuthContext();
  if (!context) return refusal("UNAUTHORIZED");

  const parsed = draftCastLooksSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { requestId, storyId, baseStoryVersionId } = parsed.data;

  return run(context.user.id, {
    userId: context.user.id,
    storyId,
    requestId,
    kind: "cast_looks",
    characterName: null,
    direction: null,
    baseStoryVersionId,
  });
}

/** Redrafts one bible character's look, with the user's optional direction (paid). */
export async function redraftCharacterLookAction(input: RedraftCharacterLookInput): Promise<VisualBibleActionResult> {
  const context = await getAuthContext();
  if (!context) return refusal("UNAUTHORIZED");

  const parsed = redraftCharacterLookSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { requestId, storyId, baseStoryVersionId, characterName, direction } = parsed.data;

  return run(context.user.id, {
    userId: context.user.id,
    storyId,
    requestId,
    kind: "character_look",
    characterName,
    direction,
    baseStoryVersionId,
  });
}

// ------------------------------------------------------------- locations (phase 2)

/** What the page is told about an extraction the service answered for (a fresh one, or a replay's earlier run). */
function extractionAnswer(outcome: ExtractLocationsOutcome): ExtractLocationsActionResult {
  if (outcome.status === "failed") return refusal("GENERATION_FAILED", "locations");
  if (outcome.status === "processing") return refusal("GENERATION_IN_PROGRESS", "locations");
  return { status: "ok", outcome: "extracted", replayed: outcome.replayed, summary: outcome.summary };
}

/**
 * Extracts the story's locations from the scenes of its current scripts that
 * no location covers yet (paid, fixed cost): merges spellings of the same
 * place, drafts each new place and maps the scenes. Saved locations' text is
 * never changed, and a mapping made by hand always wins.
 */
export async function extractLocationsAction(input: ExtractLocationsInput): Promise<ExtractLocationsActionResult> {
  const context = await getAuthContext();
  if (!context) return refusal("UNAUTHORIZED", "locations");
  const userId = context.user.id;

  const parsed = extractLocationsSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error, "locations");
  const { requestId, storyId, baseStoryVersionId } = parsed.data;

  let outcome: ExtractLocationsOutcome;
  try {
    outcome = await getVisualBibleService().extractLocations({ userId, storyId, requestId, baseStoryVersionId });
  } catch (error) {
    await trackFailure(userId, "locations", error);
    // Credits changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath(storyPath(storyId));
    if (isVisualBibleError(error)) return refusal(error.code, "locations");
    logger.error("visual_bible.action_failed", { userId, kind: "locations", error });
    return refusal("INTERNAL", "locations");
  }

  // A replayed request was already counted when it first ran.
  if (!outcome.replayed) await track("visual_bible_generated", { userId, properties: { operation: "locations" } });
  revalidatePath(storyPath(outcome.storyId));
  return extractionAnswer(outcome);
}

type EditOutcome = Extract<LocationEditActionResult, { status: "ok" }>["outcome"];

/**
 * A free location edit: session → Zod → the daily edit limit (fail-open,
 * like the other free edits; the per-story cap and the revision
 * compare-and-swap bound what an edit can do) → the service (gate,
 * ownership, compare-and-swap) → refresh the story page. No analytics.
 */
async function edit<T extends { storyId: string }>(
  input: unknown,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string; path: PropertyKey[] }[] } } },
  outcome: EditOutcome,
  perform: (userId: string, data: T) => Promise<LocationEditOutcome>,
): Promise<LocationEditActionResult> {
  const context = await getAuthContext();
  if (!context) return refusal("UNAUTHORIZED", "locations");
  const userId = context.user.id;

  const parsed = schema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error, "locations");

  if (!(await consumeRateLimit("locationEdits", userSubject(userId)))) return refusal("EDIT_LIMIT", "locations");

  let result: LocationEditOutcome;
  try {
    result = await perform(userId, parsed.data);
  } catch (error) {
    if (isVisualBibleError(error)) {
      // A stale page or a racing change: what's shown is out of date either way.
      revalidatePath(storyPath(parsed.data.storyId));
      return refusal(error.code, "locations");
    }
    logger.error("visual_bible.location_edit_failed", { userId, outcome, error });
    return refusal("EDIT_FAILED", "locations");
  }
  if (result.changed) revalidatePath(storyPath(parsed.data.storyId));
  return { status: "ok", outcome, changed: result.changed };
}

/** Adds a location to the story by hand (free). */
export async function createLocationAction(input: CreateLocationInput): Promise<LocationEditActionResult> {
  return edit(input, createLocationSchema, "location_created", (userId, data) =>
    getVisualBibleService().createLocation({ userId, ...data }),
  );
}

/** Saves a location's name, description and day/night notes (free; only at the revision the page showed). */
export async function updateLocationAction(input: UpdateLocationInput): Promise<LocationEditActionResult> {
  return edit(input, updateLocationSchema, "location_saved", (userId, data) =>
    getVisualBibleService().updateLocation({ userId, ...data }),
  );
}

/** Moves one scene of an episode's current script to a location, or to "No location" (free). */
export async function moveSceneAction(input: MoveSceneInput): Promise<LocationEditActionResult> {
  return edit(input, moveSceneSchema, "scene_moved", (userId, data) => getVisualBibleService().moveScene({ userId, ...data }));
}

/** Merges one location into another of the story: its scenes move, it is removed, the other's text stays (free). */
export async function mergeLocationsAction(input: MergeLocationsInput): Promise<LocationEditActionResult> {
  return edit(input, mergeLocationsSchema, "locations_merged", (userId, data) =>
    getVisualBibleService().mergeLocations({ userId, ...data }),
  );
}

/** Removes a location (free; only at the revision the page showed): its scenes are unmapped again. */
export async function removeLocationAction(input: RemoveLocationInput): Promise<LocationEditActionResult> {
  return edit(input, removeLocationSchema, "location_removed", (userId, data) =>
    getVisualBibleService().removeLocation({ userId, ...data }),
  );
}
