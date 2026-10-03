"use server";

import { revalidatePath } from "next/cache";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { readEpisode, setCurrentEpisodeVersion } from "@/lib/db/episodes";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import { EPISODE_ERROR_MESSAGES, isEpisodeError } from "@/lib/episodes/errors";
import { getEpisodeService } from "@/lib/episodes/service";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { logger } from "@/lib/logger";
import {
  generateEpisodeSchema,
  restoreEpisodeVersionSchema,
  saveEpisodeEditSchema,
  type GenerateEpisodeField,
  type SaveEpisodeEditField,
} from "@/lib/validation/episode";

/**
 * Episode Generator server actions. The browser sends only forms: the user
 * comes from the session, the story and episode are looked up as the user's
 * own on the server, and the cost, model and limits are decided there.
 */

export type GenerateEpisodeState = FormState<GenerateEpisodeField> & {
  /** Set when the failure was settled without a charge (or refunded), so the form can offer a fresh retry. */
  retryable?: boolean;
};

export type SaveEpisodeEditState = FormState<SaveEpisodeEditField> & { retryable?: boolean };

export type EpisodeActionResult = { status: "ok" } | { status: "error"; message: string };

const episodePath = (storyId: string, episodeNumber: number) => `/dashboard/stories/${storyId}/episodes/${episodeNumber}`;

/** Field errors of hidden fields become the form-level message. */
function hiddenFieldMessage<T extends string>(state: FormState<T>, fields: readonly T[]): string | undefined {
  for (const field of fields) {
    const message = state.fieldErrors?.[field]?.[0];
    if (message) return message;
  }
  return undefined;
}

/** Writes or rewrites the episode's script, or regenerates one scene (paid). */
export async function generateEpisodeAction(
  _prev: GenerateEpisodeState,
  formData: FormData,
): Promise<GenerateEpisodeState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: EPISODE_ERROR_MESSAGES.UNAUTHORIZED };

  const values = {
    storyId: getFormString(formData, "storyId"),
    episodeNumber: getFormString(formData, "episodeNumber"),
    baseVersionId: getFormString(formData, "baseVersionId"),
    operation: getFormString(formData, "operation"),
    target: getFormString(formData, "target"),
    direction: getFormString(formData, "direction"),
  };
  const parsed = generateEpisodeSchema.safeParse({ ...values, requestId: getFormString(formData, "requestId") });
  if (!parsed.success) {
    const state = validationErrorState<GenerateEpisodeField>(parsed.error, values);
    const message = hiddenFieldMessage(state, [
      "requestId",
      "storyId",
      "episodeNumber",
      "baseVersionId",
      "operation",
      "target",
    ] as const);
    return message ? { ...state, message, retryable: true } : state;
  }
  const input = parsed.data;

  let outcome;
  try {
    outcome = await getEpisodeService().generate({
      userId: context.user.id,
      storyId: input.storyId,
      episodeNumber: input.episodeNumber,
      requestId: input.requestId,
      operation: input.operation,
      target: input.target,
      direction: input.direction,
      baseVersionId: input.baseVersionId,
    });
  } catch (error) {
    const reason = isEpisodeError(error) ? error.code : "INTERNAL";
    await track("episode_generation_failed", { userId: context.user.id, properties: { operation: input.operation, reason } });
    // Credits changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath("/dashboard", "layout");
    if (isEpisodeError(error)) {
      return {
        status: "error",
        message: error.message,
        values,
        retryable: !["GENERATION_IN_PROGRESS", "STORY_NOT_FOUND", "EPISODE_CHANGED", "VERSION_LIMIT"].includes(error.code),
      };
    }
    logger.error("episodes.generate_action_failed", { userId: context.user.id, error });
    return { status: "error", message: EPISODE_ERROR_MESSAGES.GENERATION_FAILED, values, retryable: true };
  }

  // A replayed request was already counted when it first ran.
  if (!outcome.replayed) await track("episode_generated", { userId: context.user.id, properties: { operation: input.operation } });
  revalidatePath("/dashboard", "layout");
  // A replayed request reports what actually happened to the first submission.
  if (outcome.status === "failed") {
    return { status: "error", message: EPISODE_ERROR_MESSAGES.GENERATION_FAILED, values, retryable: true };
  }
  if (outcome.status === "processing") {
    return { status: "success", message: "This script is still being written. The page updates when it's done." };
  }
  return { status: "success", message: "Script written. The new version is now current." };
}

/** Saves the user's edit of the screenplay as a new version (free). */
export async function saveEpisodeEditAction(
  _prev: SaveEpisodeEditState,
  formData: FormData,
): Promise<SaveEpisodeEditState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: EPISODE_ERROR_MESSAGES.UNAUTHORIZED };

  const values = {
    storyId: getFormString(formData, "storyId"),
    episodeNumber: getFormString(formData, "episodeNumber"),
    baseVersionId: getFormString(formData, "baseVersionId"),
    scriptText: getFormString(formData, "scriptText"),
  };
  const parsed = saveEpisodeEditSchema.safeParse({ ...values, requestId: getFormString(formData, "requestId") });
  if (!parsed.success) {
    const state = validationErrorState<SaveEpisodeEditField>(parsed.error, values);
    const message = hiddenFieldMessage(state, ["requestId", "storyId", "episodeNumber", "baseVersionId"] as const);
    return message ? { ...state, message, retryable: true } : state;
  }
  const input = parsed.data;

  let outcome;
  try {
    outcome = await getEpisodeService().saveEdit({
      userId: context.user.id,
      storyId: input.storyId,
      episodeNumber: input.episodeNumber,
      requestId: input.requestId,
      scriptText: input.scriptText,
      baseVersionId: input.baseVersionId,
    });
  } catch (error) {
    if (isEpisodeError(error)) {
      return {
        status: "error",
        message: error.message,
        values,
        retryable: !["GENERATION_IN_PROGRESS", "STORY_NOT_FOUND", "EPISODE_CHANGED", "NOT_READY", "VERSION_LIMIT", "NO_CHANGES"].includes(error.code),
      };
    }
    logger.error("episodes.edit_action_failed", { userId: context.user.id, error });
    return { status: "error", message: EPISODE_ERROR_MESSAGES.SAVE_FAILED, values, retryable: true };
  }

  if (!outcome.replayed && outcome.status === "completed") await track("episode_edited", { userId: context.user.id });
  revalidatePath(episodePath(input.storyId, input.episodeNumber));
  if (outcome.status !== "completed") {
    return { status: "error", message: EPISODE_ERROR_MESSAGES.SAVE_FAILED, values, retryable: true };
  }
  return { status: "success", message: "Saved as a new version." };
}

/** Makes an earlier completed version of the episode current again (free; nothing is deleted). */
export async function restoreEpisodeVersionAction(
  storyId: string,
  episodeNumber: number,
  versionId: string,
): Promise<EpisodeActionResult> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: EPISODE_ERROR_MESSAGES.UNAUTHORIZED };

  const parsed = restoreEpisodeVersionSchema.safeParse({ storyId, episodeNumber, versionId });
  if (!parsed.success) return { status: "error", message: EPISODE_ERROR_MESSAGES.VERSION_NOT_FOUND };

  try {
    const episode = await readEpisode(parsed.data.storyId, parsed.data.episodeNumber);
    if (!episode) return { status: "error", message: EPISODE_ERROR_MESSAGES.VERSION_NOT_FOUND };
    const result = await setCurrentEpisodeVersion(episode.id, parsed.data.versionId);
    if (result === "generation_running") return { status: "error", message: EPISODE_ERROR_MESSAGES.GENERATION_IN_PROGRESS };
    if (result === "not_found") return { status: "error", message: EPISODE_ERROR_MESSAGES.VERSION_NOT_FOUND };
  } catch (error) {
    if (!isAppError(error)) logger.error("episodes.restore_action_failed", { userId: context.user.id, error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }

  revalidatePath(episodePath(parsed.data.storyId, parsed.data.episodeNumber));
  return { status: "ok" };
}
