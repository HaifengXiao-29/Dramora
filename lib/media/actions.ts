"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import type { MediaJobKind, VideoAudioMode } from "@/lib/config/media";
import { hasActiveMediaJob } from "@/lib/db/media";
import { ERROR_MESSAGES } from "@/lib/errors";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS, getMediaConfig } from "@/lib/media/config";
import { MEDIA_ERROR_MESSAGES, isMediaError, type MediaErrorCode } from "@/lib/media/errors";
import { getMediaService, type MediaJobOutcome } from "@/lib/media/service";
import { getMediaWorkerDeps, runMediaWorker } from "@/lib/media/worker";
import { consumeRateLimit, userSubject } from "@/lib/rate-limit";
import {
  approveKeyframeSchema,
  approveLocationReferenceSchema,
  approveReferenceSchema,
  cancelMediaJobSchema,
  clearLocationReferenceSchema,
  clearReferenceSchema,
  createShotSchema,
  removeShotSchema,
  saveCharacterProfileSchema,
  selectTakeSchema,
  startCharacterReferenceSchema,
  startKeyframeSchema,
  startLocationReferenceSchema,
  startVideoClipSchema,
  updateShotSchema,
  type CreateShotField,
  type SaveCharacterProfileField,
  type UpdateShotField,
} from "@/lib/validation/media";

/**
 * Media server actions (M11): the story page's "Character references"
 * section (P1.2) — its characters and, since review item R-15 phase 3, its
 * locations' reference images — and the episode page's "Video shots"
 * section (P1.3). The
 * browser sends only ids, its request id, the revision the page showed
 * (a profile's or a shot's) and the user's own text and choices: the user
 * comes from the session, and access, ownership, cost, provider and limits
 * are all decided by the media service (lib/media/service.ts).
 */

export type SaveCharacterProfileState = FormState<SaveCharacterProfileField> & {
  /** Set on errors a fresh retry may get past. */
  retryable?: boolean;
  /** The profile as saved (success only): the form's new starting point. */
  saved?: { characterId: string; revision: number; appearance: string; wardrobe: string; consistentTraits: string };
};

export type CreateShotState = FormState<CreateShotField> & {
  /** Set on errors a fresh retry may get past. */
  retryable?: boolean;
  /** The new shot (success only). */
  created?: { shotId: string; sceneNumber: number };
};

export type UpdateShotState = FormState<UpdateShotField> & {
  /** Set on errors a fresh retry may get past. */
  retryable?: boolean;
  /** The direction as saved (success only): the form's new starting point. */
  saved?: { shotId: string; revision: number; prompt: string; durationSeconds: number; audioMode: VideoAudioMode; locationId: string | null };
};

export type MediaActionResult = { status: "ok"; message: string } | { status: "error"; message: string; retryable: boolean };

/** What refreshMediaAction did: whether it asked the worker to run (never an error — polling just goes on). */
export type MediaRefreshResult = { kicked: boolean };

const storyPath = (id: string) => `/dashboard/stories/${id}`;
/** Every episode page (shots live there; an action knows the shot, not the episode number). */
const EPISODE_PAGES = "/dashboard/stories/[id]/episodes/[number]";

/** Errors a fresh try (a new request) may get past; every other refusal needs something to change first. */
const RETRYABLE: readonly MediaErrorCode[] = ["START_FAILED", "SAVE_FAILED", "QUOTA_UNAVAILABLE"];

/**
 * Start refusals that started nothing — no job claimed (or the claim undone
 * at once), nothing charged, no provider call — so they record no analytics:
 * a client resubmitting them can't write rows. INSUFFICIENT_CREDITS is still
 * recorded (a funnel signal); each one used an attempt, so the daily limit
 * bounds it.
 */
const MEDIA_START_PRE_CLAIM: readonly MediaErrorCode[] = [
  "UNAUTHORIZED",
  "NO_MEDIA_ACCESS",
  "NO_VIDEO_ACCESS",
  "MEDIA_UNAVAILABLE",
  "CHARACTER_NOT_FOUND",
  "STORY_NOT_FOUND",
  "CHARACTER_NOT_IN_STORY",
  "PROFILE_CHANGED",
  "APPEARANCE_REQUIRED",
  "LOCATION_NOT_FOUND",
  "LOCATION_CHANGED",
  "DESCRIPTION_REQUIRED",
  "SHOT_NOT_FOUND",
  "SHOT_CHANGED",
  "REFERENCE_REQUIRED",
  "KEYFRAME_REQUIRED",
  "GENERATION_IN_PROGRESS",
  "STORY_BUSY",
  "MINOR_CHARACTER",
  "REGENERATION_LIMIT",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
  "QUOTA_UNAVAILABLE",
  "SPEND_LIMIT",
];

const UNAUTHORIZED: ActionError = { status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED, retryable: false };

type ActionError = Extract<MediaActionResult, { status: "error" }>;

/** A known media refusal as the page shows it; anything else is logged and gets `fallback` (never its message). */
function failure(action: string, userId: string, error: unknown, fallback: MediaErrorCode): ActionError {
  if (isMediaError(error)) return { status: "error", message: error.message, retryable: RETRYABLE.includes(error.code) };
  logger.error(`media.${action}_action_failed`, { userId, error });
  return { status: "error", message: MEDIA_ERROR_MESSAGES[fallback], retryable: true };
}

/**
 * The first field message of a non-form action's validation (its inputs are
 * ids the page sent; the schemas word every field's message). Anything that
 * isn't even an object of fields gets the generic message.
 */
function invalid(error: { issues: { message: string; path: PropertyKey[] }[] }): ActionError {
  const issue = error.issues.find((candidate) => candidate.path.length > 0);
  return { status: "error", message: issue?.message ?? ERROR_MESSAGES.DATABASE, retryable: false };
}

/**
 * Lifts the first message of a form's hidden fields (ids and revisions the
 * page put there, which the user can't fix) to the form message.
 */
function liftHidden<F extends string>(state: FormState<F>, hidden: readonly F[]): FormState<F> {
  for (const field of hidden) {
    const message = state.fieldErrors?.[field]?.[0];
    if (message) return { ...state, message };
  }
  return state;
}

/**
 * Kicks the media worker after the response so a job runs now (otherwise
 * only the cron would pick it up): the same budget and deadline as a cron
 * tick, less the time this request already took (the page's maxDuration
 * covers it). Never throws into the response; `context` (ids only) goes into
 * the log line of a failure.
 */
function kickWorker(context: Record<string, string>, startedAt: number): void {
  try {
    after(async () => {
      try {
        const elapsed = Date.now() - startedAt;
        const budgetMs = MEDIA_TIMINGS.workerBudgetMs - elapsed;
        if (budgetMs <= 0) return;
        await runMediaWorker(getMediaWorkerDeps(), {
          workerId: `action-${randomUUID()}`,
          budgetMs,
          deadlineMs: MEDIA_TIMINGS.workerDeadlineMs - elapsed,
        });
      } catch (error) {
        logger.error("media.worker_kick_failed", { ...context, error });
      }
    });
  } catch (error) {
    // Outside a request scope: the cron picks the job up.
    logger.error("media.worker_kick_failed", { ...context, error });
  }
}

/** Records a failed start, unless it was a refusal that started nothing (MEDIA_START_PRE_CLAIM). */
async function trackStartFailure(userId: string, kind: MediaJobKind, error: unknown): Promise<void> {
  if (isMediaError(error) && MEDIA_START_PRE_CLAIM.includes(error.code)) return;
  const reason = isMediaError(error) ? error.code : "INTERNAL";
  await track("media_job_start_failed", { userId, properties: { kind, reason } });
}

/**
 * Saves a character's visual profile (free): created on first save for a
 * character of the story's current bible, then saved only while it is still
 * at the revision the page showed (else PROFILE_CHANGED: reload first).
 */
export async function saveCharacterProfileAction(
  _prev: SaveCharacterProfileState,
  formData: FormData,
): Promise<SaveCharacterProfileState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED };

  const values = {
    storyId: getFormString(formData, "storyId"),
    name: getFormString(formData, "name"),
    appearance: getFormString(formData, "appearance"),
    wardrobe: getFormString(formData, "wardrobe"),
    consistentTraits: getFormString(formData, "consistentTraits"),
    shownRevision: getFormString(formData, "shownRevision"),
  };
  const parsed = saveCharacterProfileSchema.safeParse(values);
  if (!parsed.success) {
    return liftHidden(validationErrorState<SaveCharacterProfileField>(parsed.error, values), ["storyId", "name", "shownRevision"]);
  }
  const input = parsed.data;

  let saved;
  try {
    saved = await getMediaService().saveCharacterProfile(context.user.id, {
      storyId: input.storyId,
      name: input.name,
      profile: { appearance: input.appearance, wardrobe: input.wardrobe, consistentTraits: input.consistentTraits },
      shownRevision: input.shownRevision,
    });
  } catch (error) {
    const { message, retryable } = failure("save_profile", context.user.id, error, "SAVE_FAILED");
    return { status: "error", message, values, retryable };
  }

  revalidatePath(storyPath(saved.story_id));
  return {
    status: "success",
    message: "Description saved.",
    saved: {
      characterId: saved.id,
      revision: saved.profile_revision,
      appearance: saved.appearance,
      wardrobe: saved.wardrobe,
      consistentTraits: saved.consistent_traits,
    },
  };
}

/** A form's location field (R-15 phase 4) as the schemas take it: absent when the form had none (then unchanged). */
function locationField(formData: FormData): { locationId?: string } {
  return formData.has("locationId") ? { locationId: getFormString(formData, "locationId") } : {};
}

/** What the page says about a start the server accepted (or had already accepted: a replay charges nothing). */
function startedMessage(outcome: MediaJobOutcome): string {
  if (outcome.replayed) return "This generation was already started. Its status is shown below.";
  switch (outcome.kind) {
    case "character_reference":
    case "location_reference":
      return "Generating the reference image. It appears here when it's ready.";
    case "keyframe":
      return "Generating the keyframe. It appears here when it's ready.";
    case "video_clip":
      return "The clip is on its way. Clips take several minutes; it appears here when it's ready.";
  }
}

/**
 * Starts a paid job of `kind` for `request` (validated): the service checks
 * access, the shown revision, the limits and the balance, then charges. A
 * new start is recorded and kicks the worker; a replay does neither (it was
 * counted when it first ran). Credits may have changed either way, so the
 * dashboard layout (balance) and its pages are revalidated.
 */
async function startJob(
  action: string,
  userId: string,
  kind: MediaJobKind,
  request: { subjectId: string; requestId: string; shownRevision?: number; shotRevision?: number },
  startedAt: number,
): Promise<MediaActionResult> {
  let outcome: MediaJobOutcome;
  try {
    outcome = await getMediaService().startJob(userId, { kind, ...request });
  } catch (error) {
    await trackStartFailure(userId, kind, error);
    // Credits may have changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath("/dashboard", "layout");
    return failure(action, userId, error, "START_FAILED");
  }

  // A replayed request was counted (and its worker kicked) when it first ran.
  if (!outcome.replayed) {
    await track("media_job_started", { userId, properties: { kind: outcome.kind } });
    kickWorker({ jobId: outcome.jobId }, startedAt);
  }
  // The balance changed: the layout shows it too.
  revalidatePath("/dashboard", "layout");
  return { status: "ok", message: startedMessage(outcome) };
}

/**
 * Generates one reference image of the character from its saved profile
 * (paid: the service checks access, the shown revision, the limits and the
 * balance, then charges). One request id per attempt: a retry of the same id
 * replays the job instead of charging again.
 */
export async function startCharacterReferenceAction(input: {
  requestId: string;
  characterId: string;
  shownRevision: number;
}): Promise<MediaActionResult> {
  const startedAt = Date.now();
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = startCharacterReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { characterId, requestId, shownRevision } = parsed.data;
  return startJob("start_reference", context.user.id, "character_reference", { subjectId: characterId, requestId, shownRevision }, startedAt);
}

/**
 * Makes one of the character's reference images its approved reference
 * (free). Recorded only when the approval changed: approving the image that
 * already is the reference (a second tab, a double submit) is a replay.
 */
export async function approveReferenceAction(input: { characterId: string; assetId: string }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = approveReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  let approval;
  try {
    approval = await getMediaService().approveReference(context.user.id, parsed.data.characterId, parsed.data.assetId);
  } catch (error) {
    return failure("approve_reference", context.user.id, error, "SAVE_FAILED");
  }
  const { character } = approval;

  if (approval.changed) await track("media_reference_approved", { userId: context.user.id });
  revalidatePath(storyPath(character.story_id));
  return { status: "ok", message: `Approved as ${character.display_name}'s reference.` };
}

/** Clears the character's approved reference (free; the images stay). */
export async function clearReferenceAction(input: { characterId: string }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = clearReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  let character;
  try {
    character = await getMediaService().clearReference(context.user.id, parsed.data.characterId);
  } catch (error) {
    return failure("clear_reference", context.user.id, error, "SAVE_FAILED");
  }

  revalidatePath(storyPath(character.story_id));
  return { status: "ok", message: `${character.display_name} has no approved reference now.` };
}

// ---------------------------------------------------------------- locations (R-15 phase 3)

/**
 * Generates one reference image of the location from its saved text (paid:
 * the service checks access, the shown revision, the limits and the
 * balance, then charges). One request id per attempt: a retry of the same id
 * replays the job instead of charging again.
 */
export async function startLocationReferenceAction(input: {
  requestId: string;
  locationId: string;
  shownRevision: number;
}): Promise<MediaActionResult> {
  const startedAt = Date.now();
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = startLocationReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { locationId, requestId, shownRevision } = parsed.data;
  return startJob("start_location_reference", context.user.id, "location_reference", { subjectId: locationId, requestId, shownRevision }, startedAt);
}

/**
 * Makes one of the location's reference images its approved reference
 * (free; keyframes use it). Recorded only when the approval changed.
 */
export async function approveLocationReferenceAction(input: { locationId: string; assetId: string }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = approveLocationReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  let approval;
  try {
    approval = await getMediaService().approveLocationReference(context.user.id, parsed.data.locationId, parsed.data.assetId);
  } catch (error) {
    return failure("approve_location_reference", context.user.id, error, "SAVE_FAILED");
  }
  const { location } = approval;

  if (approval.changed) await track("media_location_reference_approved", { userId: context.user.id });
  revalidatePath(storyPath(location.story_id));
  return { status: "ok", message: `Approved as the reference of ${location.name}.` };
}

/** Clears the location's approved reference (free; the images stay). */
export async function clearLocationReferenceAction(input: { locationId: string }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = clearLocationReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  let location;
  try {
    location = await getMediaService().clearLocationReference(context.user.id, parsed.data.locationId);
  } catch (error) {
    return failure("clear_location_reference", context.user.id, error, "SAVE_FAILED");
  }

  revalidatePath(storyPath(location.story_id));
  return { status: "ok", message: `${location.name} has no approved reference now.` };
}

/** Cancels a generation that was never sent to the provider (refunded); anything else is NOT_CANCELLABLE. */
export async function cancelMediaJobAction(input: { jobId: string }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = cancelMediaJobSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  try {
    await getMediaService().cancelJob(context.user.id, parsed.data.jobId);
  } catch (error) {
    // A worker may have started it meanwhile: show what it is doing now.
    revalidatePath("/dashboard", "layout");
    return failure("cancel_job", context.user.id, error, "SAVE_FAILED");
  }

  // Refunded: the balance changed (the layout shows it too).
  revalidatePath("/dashboard", "layout");
  return { status: "ok", message: "Generation cancelled. Its refund is shown below." };
}

// ---------------------------------------------------------------- shots (P1.3)

/**
 * Adds a shot (free) to one scene of the script version the page pinned
 * (a completed, generated version — the service and the database check it),
 * with up to three of the story's characters, fixed from now on.
 */
export async function createShotAction(_prev: CreateShotState, formData: FormData): Promise<CreateShotState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED };

  const values = {
    episodeVersionId: getFormString(formData, "episodeVersionId"),
    sceneNumber: getFormString(formData, "sceneNumber"),
    prompt: getFormString(formData, "prompt"),
    durationSeconds: getFormString(formData, "durationSeconds"),
    audioMode: getFormString(formData, "audioMode"),
    ...locationField(formData),
  };
  const characterIds = formData.getAll("characterIds").filter((value): value is string => typeof value === "string");
  const parsed = createShotSchema.safeParse({ ...values, characterIds });
  if (!parsed.success) return liftHidden(validationErrorState<CreateShotField>(parsed.error, values), ["episodeVersionId"]);

  let shot;
  try {
    shot = await getMediaService().createShot(context.user.id, parsed.data);
  } catch (error) {
    const { message, retryable } = failure("create_shot", context.user.id, error, "SAVE_FAILED");
    return { status: "error", message, values, retryable };
  }

  revalidatePath(EPISODE_PAGES, "page");
  return {
    status: "success",
    message: "Shot added. Generate its keyframe next.",
    created: { shotId: shot.id, sceneNumber: shot.scene_number },
  };
}

/**
 * Saves a shot's direction (free): prompt, clip length, sound and location — only while
 * the shot is still at the revision the page showed (else SHOT_CHANGED:
 * another tab edited it; reload first). Jobs already started keep their input.
 */
export async function updateShotAction(_prev: UpdateShotState, formData: FormData): Promise<UpdateShotState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED };

  const values = {
    shotId: getFormString(formData, "shotId"),
    shotRevision: getFormString(formData, "shotRevision"),
    prompt: getFormString(formData, "prompt"),
    durationSeconds: getFormString(formData, "durationSeconds"),
    audioMode: getFormString(formData, "audioMode"),
    ...locationField(formData),
  };
  const parsed = updateShotSchema.safeParse(values);
  if (!parsed.success) return liftHidden(validationErrorState<UpdateShotField>(parsed.error, values), ["shotId", "shotRevision"]);

  let shot;
  try {
    shot = await getMediaService().updateShot(context.user.id, parsed.data);
  } catch (error) {
    const { message, retryable } = failure("update_shot", context.user.id, error, "SAVE_FAILED");
    return { status: "error", message, values, retryable };
  }

  revalidatePath(EPISODE_PAGES, "page");
  return {
    status: "success",
    message: "Direction saved.",
    saved: {
      shotId: shot.id,
      revision: shot.revision,
      prompt: shot.prompt,
      durationSeconds: shot.duration_seconds,
      audioMode: shot.audio_mode,
      locationId: shot.location_id,
    },
  };
}

/** Removes a shot nothing was ever generated for (free; else SHOT_IN_USE). */
export async function removeShotAction(input: { shotId: string }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = removeShotSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  try {
    await getMediaService().removeShot(context.user.id, parsed.data.shotId);
  } catch (error) {
    return failure("remove_shot", context.user.id, error, "SAVE_FAILED");
  }

  revalidatePath(EPISODE_PAGES, "page");
  return { status: "ok", message: "Shot removed." };
}

/**
 * Generates a keyframe of the shot (paid) from the direction the page showed
 * (`shotRevision`) and the approved references of its characters. One
 * request id per attempt: a retry of the same id replays the job.
 */
export async function startKeyframeAction(input: { requestId: string; shotId: string; shotRevision: number }): Promise<MediaActionResult> {
  const startedAt = Date.now();
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = startKeyframeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { shotId, requestId, shotRevision } = parsed.data;
  return startJob("start_keyframe", context.user.id, "keyframe", { subjectId: shotId, requestId, shotRevision }, startedAt);
}

/**
 * Generates a clip of the shot (paid; priced from the length and sound the
 * page showed — `shotRevision`) starting from its approved keyframe. One
 * request id per attempt: a retry of the same id replays the job.
 */
export async function startClipAction(input: { requestId: string; shotId: string; shotRevision: number }): Promise<MediaActionResult> {
  const startedAt = Date.now();
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = startVideoClipSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { shotId, requestId, shotRevision } = parsed.data;
  return startJob("start_clip", context.user.id, "video_clip", { subjectId: shotId, requestId, shotRevision }, startedAt);
}

/**
 * Approves one of the shot's keyframes as the first frame its clips start
 * from, or clears it (assetId null). Free. Recorded only when a keyframe
 * became the approved one (never for a clear or a no-op).
 */
export async function approveKeyframeAction(input: { shotId: string; assetId: string | null }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = approveKeyframeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { shotId, assetId } = parsed.data;

  let change;
  try {
    change = await getMediaService().approveKeyframe(context.user.id, shotId, assetId);
  } catch (error) {
    return failure("approve_keyframe", context.user.id, error, "SAVE_FAILED");
  }

  if (change.changed && assetId !== null) await track("media_keyframe_approved", { userId: context.user.id });
  revalidatePath(EPISODE_PAGES, "page");
  return {
    status: "ok",
    message: assetId ? "Keyframe approved: this shot's clips start from it." : "This shot has no approved keyframe now.",
  };
}

/**
 * Selects one of the shot's clips as its take, or clears it (assetId null).
 * Free. Recorded only when a clip became the selected take (never for a
 * clear or a no-op).
 */
export async function selectTakeAction(input: { shotId: string; assetId: string | null }): Promise<MediaActionResult> {
  const context = await getAuthContext();
  if (!context) return UNAUTHORIZED;

  const parsed = selectTakeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { shotId, assetId } = parsed.data;

  let change;
  try {
    change = await getMediaService().selectTake(context.user.id, shotId, assetId);
  } catch (error) {
    return failure("select_take", context.user.id, error, "SAVE_FAILED");
  }

  if (change.changed && assetId !== null) await track("media_take_selected", { userId: context.user.id });
  revalidatePath(EPISODE_PAGES, "page");
  return { status: "ok", message: assetId ? "Take selected." : "This shot has no selected take now." };
}

/**
 * Called by the page's polling while one of its jobs is running: asks the
 * worker to run after the response — only while media is available (like
 * the cron tick: with media off, queued jobs wait), only when the signed-in
 * user has a job the worker still works on, and at most
 * RATE_LIMITS.mediaRefreshKicks times per window (about every 15 s). This
 * limiter deliberately stays fail-open (consumeRateLimit), unlike the media
 * quota's fail-closed checks (lib/media/quota.ts, review item R-7): a kick
 * starts and charges nothing, and leases make extra worker runs harmless.
 * Without a cron (local development) this is what moves a clip along.
 * Changes nothing itself, revalidates nothing (the page refreshes on its own)
 * and never throws.
 */
export async function refreshMediaAction(): Promise<MediaRefreshResult> {
  const startedAt = Date.now();
  let userId: string | null = null;
  try {
    const context = await getAuthContext();
    if (!context) return { kicked: false };
    userId = context.user.id;
    if (!getMediaConfig().enabled) return { kicked: false };
    if (!(await hasActiveMediaJob())) return { kicked: false };
    // Fail-open on purpose (see above): never the media quota's strict checks.
    if (!(await consumeRateLimit("mediaRefreshKicks", userSubject(userId)))) return { kicked: false };
    kickWorker({ userId, source: "refresh" }, startedAt);
    return { kicked: true };
  } catch (error) {
    logger.error("media.refresh_action_failed", { userId, error });
    return { kicked: false };
  }
}
