"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { ERROR_MESSAGES } from "@/lib/errors";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS } from "@/lib/media/config";
import { MEDIA_ERROR_MESSAGES, isMediaError, type MediaErrorCode } from "@/lib/media/errors";
import { getMediaService, type MediaJobOutcome } from "@/lib/media/service";
import { getMediaWorkerDeps, runMediaWorker } from "@/lib/media/worker";
import {
  approveReferenceSchema,
  cancelMediaJobSchema,
  clearReferenceSchema,
  saveCharacterProfileSchema,
  startCharacterReferenceSchema,
  type SaveCharacterProfileField,
} from "@/lib/validation/media";

/**
 * Character reference server actions (M11 P1.2), used by the story page's
 * "Character references" section. The browser sends only ids, its request
 * id, the profile revision the page showed and the user's own description:
 * the user comes from the session, and access, ownership, cost, provider and
 * limits are all decided by the media service (lib/media/service.ts).
 */

export type SaveCharacterProfileState = FormState<SaveCharacterProfileField> & {
  /** Set on errors a fresh retry may get past. */
  retryable?: boolean;
  /** The profile as saved (success only): the form's new starting point. */
  saved?: { characterId: string; revision: number; appearance: string; wardrobe: string; consistentTraits: string };
};

export type MediaActionResult = { status: "ok"; message: string } | { status: "error"; message: string; retryable: boolean };

const storyPath = (id: string) => `/dashboard/stories/${id}`;

/** Errors a fresh try (a new request) may get past; every other refusal needs something to change first. */
const RETRYABLE: readonly MediaErrorCode[] = ["START_FAILED", "SAVE_FAILED"];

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
  "MEDIA_UNAVAILABLE",
  "CHARACTER_NOT_FOUND",
  "STORY_NOT_FOUND",
  "CHARACTER_NOT_IN_STORY",
  "PROFILE_CHANGED",
  "APPEARANCE_REQUIRED",
  "GENERATION_IN_PROGRESS",
  "REGENERATION_LIMIT",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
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
 * Kicks the media worker after the response so the job the user just
 * started runs now (otherwise only the cron would pick it up): the same
 * budget and deadline as a cron tick, less the time this request already
 * took (the page's maxDuration covers it). Never throws into the response.
 */
function kickWorker(jobId: string, startedAt: number): void {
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
        logger.error("media.worker_kick_failed", { jobId, error });
      }
    });
  } catch (error) {
    // Outside a request scope: the cron picks the job up.
    logger.error("media.worker_kick_failed", { jobId, error });
  }
}

/** Records a failed start, unless it was a refusal that started nothing (MEDIA_START_PRE_CLAIM). */
async function trackStartFailure(userId: string, error: unknown): Promise<void> {
  if (isMediaError(error) && MEDIA_START_PRE_CLAIM.includes(error.code)) return;
  const reason = isMediaError(error) ? error.code : "INTERNAL";
  await track("media_job_start_failed", { userId, properties: { kind: "character_reference", reason } });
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
    const state = validationErrorState<SaveCharacterProfileField>(parsed.error, values);
    for (const hidden of ["storyId", "name", "shownRevision"] as const) {
      const message = state.fieldErrors?.[hidden]?.[0];
      if (message) return { ...state, message };
    }
    return state;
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

/** What the page says about a start the server accepted (or had already accepted: a replay charges nothing). */
function startedMessage(outcome: MediaJobOutcome): string {
  if (outcome.replayed) return "This generation was already started. Its status is shown below.";
  return "Generating the reference image. It appears here when it's ready.";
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
  const userId = context.user.id;

  let outcome: MediaJobOutcome;
  try {
    outcome = await getMediaService().startJob(userId, {
      kind: "character_reference",
      subjectId: parsed.data.characterId,
      requestId: parsed.data.requestId,
      shownRevision: parsed.data.shownRevision,
    });
  } catch (error) {
    await trackStartFailure(userId, error);
    // Credits may have changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath("/dashboard", "layout");
    return failure("start_reference", userId, error, "START_FAILED");
  }

  // A replayed request was counted (and its worker kicked) when it first ran.
  if (!outcome.replayed) {
    await track("media_job_started", { userId, properties: { kind: outcome.kind } });
    kickWorker(outcome.jobId, startedAt);
  }
  // The balance changed: the layout shows it too.
  revalidatePath("/dashboard", "layout");
  return { status: "ok", message: startedMessage(outcome) };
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
