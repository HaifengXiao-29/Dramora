"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { getAnalysis } from "@/lib/db/analyses";
import { getProject } from "@/lib/db/projects";
import { createStory, listStories, setCurrentVersion, updateStoryBrief, type StoryPage } from "@/lib/db/stories";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { logger } from "@/lib/logger";
import { withNotice, type NoticeCode } from "@/lib/notices";
import { STORY_ERROR_MESSAGES, isStoryError, type StoryErrorCode } from "@/lib/stories/errors";
import { getStoryService } from "@/lib/stories/service";
import {
  createStorySchema,
  generateStorySchema,
  restoreVersionSchema,
  storyCursorSchema,
  storyIdSchema,
  updateStoryBriefSchema,
  type GenerateStoryField,
  type StoryBriefField,
  type StoryBriefInput,
} from "@/lib/validation/story";

/**
 * Story Generator server actions. The browser sends only forms: the user comes
 * from the session, projects and analyses are checked against the user's own
 * (RLS), and the cost, model and limits are decided on the server.
 */

export type StoryFormState = FormState<StoryBriefField>;

export type GenerateStoryState = FormState<GenerateStoryField> & {
  /** Set when the failure was settled without a charge (or refunded), so the form can offer a fresh retry. */
  retryable?: boolean;
};

export type StoryActionResult = { status: "ok" } | { status: "error"; message: string };

const BRIEF_FIELDS = [
  "projectId",
  "sourceAnalysisId",
  "title",
  "premise",
  "genre",
  "tone",
  "targetAudience",
  "platform",
  "episodeCount",
  "episodeLengthSeconds",
] as const;

function readBrief(formData: FormData) {
  return Object.fromEntries(BRIEF_FIELDS.map((field) => [field, getFormString(formData, field)])) as Record<
    (typeof BRIEF_FIELDS)[number],
    string
  >;
}

const storyPath = (id: string) => `/dashboard/stories/${id}`;

/** Ownership of the brief's project and analysis, through the user's RLS client. */
async function checkBriefReferences(input: StoryBriefInput): Promise<StoryErrorCode | null> {
  if (input.projectId && !(await getProject(input.projectId))) return "PROJECT_NOT_FOUND";
  if (input.sourceAnalysisId) {
    const analysis = await getAnalysis(input.sourceAnalysisId);
    if (analysis?.status !== "completed") return "ANALYSIS_NOT_FOUND";
  }
  return null;
}

/** Field errors for a hidden field are reported at the form level. */
function withHiddenFieldMessage<T extends FormState<string>>(state: T, field: string): T {
  const hiddenError = state.fieldErrors?.[field as keyof typeof state.fieldErrors]?.[0];
  return hiddenError ? { ...state, message: hiddenError } : state;
}

/**
 * Creates the story from the brief and, when the user chose to, generates it
 * (one submission, one charge at most). "Save" never charges.
 */
export async function createStoryAction(_prev: StoryFormState, formData: FormData): Promise<StoryFormState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: STORY_ERROR_MESSAGES.UNAUTHORIZED };

  const values = readBrief(formData);
  const parsed = createStorySchema.safeParse({
    ...values,
    requestId: getFormString(formData, "requestId"),
    intent: getFormString(formData, "intent"),
  });
  if (!parsed.success) {
    const state = validationErrorState<StoryBriefField>(parsed.error, values);
    return withHiddenFieldMessage(withHiddenFieldMessage(state, "intent"), "requestId");
  }
  const input = parsed.data;

  let storyId: string;
  try {
    const referenceError = await checkBriefReferences(input);
    if (referenceError) return { status: "error", message: STORY_ERROR_MESSAGES[referenceError], values };
    storyId = (await createStory(input)).id;
  } catch (error) {
    if (!isAppError(error)) logger.error("stories.create_action_failed", { userId: context.user.id, error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE, values };
  }

  if (input.intent === "save") {
    revalidatePath("/dashboard", "layout");
    redirect(withNotice(storyPath(storyId), "story-saved"));
  }

  // The story is saved; generating it is a separate paid step that may fail
  // (then the story page shows why, and nothing stays charged).
  let notice: NoticeCode = "story-created";
  try {
    const outcome = await getStoryService().generate({
      userId: context.user.id,
      storyId,
      requestId: input.requestId,
      operation: "story",
      target: null,
      direction: null,
      // A new story has no version yet; a replayed submission is matched by its request id first.
      baseVersionId: null,
    });
    if (!outcome.replayed) await track("story_generated", { userId: context.user.id, properties: { operation: "story", new_story: true } });
  } catch (error) {
    const reason = isStoryError(error) ? error.code : "INTERNAL";
    await track("story_generation_failed", { userId: context.user.id, properties: { operation: "story", reason } });
    notice = isStoryError(error) && error.code === "INSUFFICIENT_CREDITS" ? "story-saved-no-credits" : "story-saved";
    if (!isStoryError(error)) logger.error("stories.create_generate_failed", { userId: context.user.id, storyId, error });
  }

  revalidatePath("/dashboard", "layout");
  redirect(withNotice(storyPath(storyId), notice));
}

/** Runs one paid generation (story, outline, character or episode) on the user's story. */
export async function generateStoryAction(_prev: GenerateStoryState, formData: FormData): Promise<GenerateStoryState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: STORY_ERROR_MESSAGES.UNAUTHORIZED };

  const values = {
    storyId: getFormString(formData, "storyId"),
    baseVersionId: getFormString(formData, "baseVersionId"),
    operation: getFormString(formData, "operation"),
    target: getFormString(formData, "target"),
    direction: getFormString(formData, "direction"),
  };
  const parsed = generateStorySchema.safeParse({ ...values, requestId: getFormString(formData, "requestId") });
  if (!parsed.success) {
    const state = validationErrorState<GenerateStoryField>(parsed.error, values);
    for (const hidden of ["requestId", "storyId", "baseVersionId", "operation", "target"] as const) {
      const message = state.fieldErrors?.[hidden]?.[0];
      if (message) return { ...state, message, retryable: true };
    }
    return state;
  }
  const input = parsed.data;

  let outcome;
  try {
    outcome = await getStoryService().generate({
      userId: context.user.id,
      storyId: input.storyId,
      requestId: input.requestId,
      operation: input.operation,
      target: input.target,
      direction: input.direction,
      baseVersionId: input.baseVersionId,
    });
  } catch (error) {
    const reason = isStoryError(error) ? error.code : "INTERNAL";
    await track("story_generation_failed", { userId: context.user.id, properties: { operation: input.operation, reason } });
    // Credits changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath("/dashboard", "layout");
    if (isStoryError(error)) {
      return {
        status: "error",
        message: error.message,
        values,
        retryable: !["GENERATION_IN_PROGRESS", "STORY_NOT_FOUND", "STORY_CHANGED"].includes(error.code),
      };
    }
    logger.error("stories.generate_action_failed", { userId: context.user.id, error });
    return { status: "error", message: STORY_ERROR_MESSAGES.GENERATION_FAILED, values, retryable: true };
  }

  // A replayed request was already counted when it first ran.
  if (!outcome.replayed) await track("story_generated", { userId: context.user.id, properties: { operation: input.operation, new_story: false } });
  revalidatePath("/dashboard", "layout");
  // A replayed request reports what actually happened to the first submission.
  if (outcome.status === "failed") {
    return { status: "error", message: STORY_ERROR_MESSAGES.GENERATION_FAILED, values, retryable: true };
  }
  if (outcome.status === "processing") {
    return { status: "success", message: "This generation is still running. The page updates when it's done." };
  }
  return { status: "success", message: "Generated. The new version is now current." };
}

/** Edits the user's brief (free; it guides the next generation). */
export async function updateStoryBriefAction(_prev: StoryFormState, formData: FormData): Promise<StoryFormState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: STORY_ERROR_MESSAGES.UNAUTHORIZED };

  const values = readBrief(formData);
  const parsed = updateStoryBriefSchema.safeParse({ ...values, storyId: getFormString(formData, "storyId") });
  if (!parsed.success) {
    return withHiddenFieldMessage(validationErrorState<StoryBriefField>(parsed.error, values), "storyId");
  }

  try {
    const referenceError = await checkBriefReferences(parsed.data);
    if (referenceError) return { status: "error", message: STORY_ERROR_MESSAGES[referenceError], values };
    if (!(await updateStoryBrief(parsed.data.storyId, parsed.data))) {
      return { status: "error", message: STORY_ERROR_MESSAGES.STORY_NOT_FOUND, values };
    }
  } catch (error) {
    if (!isAppError(error)) logger.error("stories.update_action_failed", { userId: context.user.id, error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE, values };
  }

  revalidatePath(storyPath(parsed.data.storyId));
  return { status: "success", message: "Brief saved. It guides the next generation." };
}

/** Makes an earlier completed version current again (free; nothing is deleted). */
export async function restoreStoryVersionAction(storyId: string, versionId: string): Promise<StoryActionResult> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: STORY_ERROR_MESSAGES.UNAUTHORIZED };

  const parsed = restoreVersionSchema.safeParse({ storyId, versionId });
  if (!parsed.success) return { status: "error", message: STORY_ERROR_MESSAGES.VERSION_NOT_FOUND };

  try {
    const result = await setCurrentVersion(parsed.data.storyId, parsed.data.versionId);
    if (result === "generation_running") return { status: "error", message: STORY_ERROR_MESSAGES.GENERATION_IN_PROGRESS };
    if (result === "not_found") return { status: "error", message: STORY_ERROR_MESSAGES.VERSION_NOT_FOUND };
  } catch (error) {
    if (!isAppError(error)) logger.error("stories.restore_action_failed", { userId: context.user.id, error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }

  revalidatePath(storyPath(parsed.data.storyId));
  return { status: "ok" };
}

export type LoadMoreStoriesResult = { status: "ok"; page: StoryPage } | { status: "error"; message: string };

/**
 * Read-only: the next page of the user's stories. A tampered cursor is an
 * error rather than a silent jump back to the first page; RLS scopes every row.
 */
export async function loadMoreStories(cursor: string, projectId?: string): Promise<LoadMoreStoriesResult> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: ERROR_MESSAGES.UNAUTHORIZED };

  const validCursor = storyCursorSchema.safeParse(cursor).success;
  const validProject = projectId === undefined || storyIdSchema.safeParse(projectId).success;
  if (!validCursor || !validProject) {
    logger.warn("stories.invalid_cursor", { userId: context.user.id });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }

  try {
    return { status: "ok", page: await listStories({ cursor, projectId }) };
  } catch (error) {
    if (isAppError(error)) return { status: "error", message: error.message };
    logger.error("stories.load_more_unexpected", { userId: context.user.id, error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }
}
