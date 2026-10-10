"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import type { StoryOperation } from "@/lib/config/stories";
import { getAnalysis } from "@/lib/db/analyses";
import { getProject } from "@/lib/db/projects";
import {
  createStory,
  findStoryIdByRequest,
  listStories,
  setCurrentVersion,
  updateStoryBrief,
  type StoryPage,
} from "@/lib/db/stories";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { logger } from "@/lib/logger";
import { withNotice, type NoticeCode } from "@/lib/notices";
import { consumeRateLimit, userSubject } from "@/lib/rate-limit";
import { STORY_ERROR_MESSAGES, isStoryError, type StoryErrorCode } from "@/lib/stories/errors";
import { getStoryService } from "@/lib/stories/service";
import {
  createStorySchema,
  generateStorySchema,
  restoreVersionSchema,
  storyCursorSchema,
  storyIdSchema,
  updateStoryBriefSchema,
  type CreateStoryInput,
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

/**
 * Failures a fresh retry wouldn't fix: the story is busy, gone or changed,
 * or a per-user limit refused the run (nothing was claimed or charged).
 */
const NOT_RETRYABLE: readonly StoryErrorCode[] = [
  "GENERATION_IN_PROGRESS",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "BRIEF_CHANGED",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
];

/**
 * Refusals that started nothing — no run claimed (or the claim undone at
 * once), nothing charged, no AI call — so they record no analytics: a client
 * resubmitting them can't write rows. INSUFFICIENT_CREDITS is still recorded
 * (a funnel signal); each one used an attempt, so the hourly limit bounds it.
 */
const PRE_CLAIM: readonly StoryErrorCode[] = [
  "GENERATOR_UNAVAILABLE",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "BRIEF_CHANGED",
  "NOT_READY",
  "TARGET_NOT_FOUND",
  "GENERATION_IN_PROGRESS",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
];

/** Records a failed generation, unless it was a refusal that started nothing (PRE_CLAIM). */
async function trackGenerationFailure(userId: string, operation: StoryOperation, error: unknown): Promise<void> {
  if (isStoryError(error) && PRE_CLAIM.includes(error.code)) return;
  const reason = isStoryError(error) ? error.code : "INTERNAL";
  await track("story_generation_failed", { userId, properties: { operation, reason } });
}

/** Per-user AI limits: the run was refused before anything was claimed or charged. */
const AI_LIMITS: readonly StoryErrorCode[] = ["ATTEMPT_LIMIT", "RUNNING_LIMIT", "FAILURE_LIMIT"];

/**
 * The notice a new story lands with when its generation didn't run or didn't
 * complete (fixed text by key, never the error itself). The story page shows
 * a failed run in detail; refusals that started nothing say why here.
 */
function savedStoryNotice(error: unknown): NoticeCode {
  if (!isStoryError(error)) return "story-saved";
  if (error.code === "INSUFFICIENT_CREDITS") return "story-saved-no-credits";
  if (error.code === "GENERATOR_UNAVAILABLE") return "story-saved-unavailable";
  if (AI_LIMITS.includes(error.code)) return "story-saved-limited";
  return "story-saved";
}

/** Ownership of the brief's project and analysis, through the user's RLS client. */
async function checkBriefReferences(input: StoryBriefInput): Promise<StoryErrorCode | null> {
  if (input.projectId && !(await getProject(input.projectId))) return "PROJECT_NOT_FOUND";
  if (input.sourceAnalysisId) {
    const analysis = await getAnalysis(input.sourceAnalysisId);
    if (analysis?.status !== "completed") return "ANALYSIS_NOT_FOUND";
  }
  return null;
}

/**
 * The story of this create submission: the one an earlier submission of it
 * (same request id: a double click, a retry, another tab) created — never
 * refused or counted again — or a new one within the user's daily creation
 * limit. Null when the limit is used up.
 */
async function createOrReplayStory(userId: string, input: CreateStoryInput): Promise<string | null> {
  const previous = await findStoryIdByRequest(input);
  if (previous) return previous;
  // Creating is free, so it's limited per day (the database caps the total as
  // a backstop). Counted before creating: atomic, so a burst can't get past it together.
  if (!(await consumeRateLimit("contentCreates", userSubject(userId)))) {
    // A twin of this submission may have created the story (and used the last one) since the lookup.
    return findStoryIdByRequest(input);
  }
  // A twin that created the story since the lookup is found by createStory's replay path.
  return (await createStory(input)).id;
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
    const id = await createOrReplayStory(context.user.id, input);
    if (!id) return { status: "error", message: STORY_ERROR_MESSAGES.CREATE_LIMIT, values };
    storyId = id;
  } catch (error) {
    if (!isAppError(error)) logger.error("stories.create_action_failed", { userId: context.user.id, error });
    // AppError messages are user-facing (lib/errors.ts), e.g. a limit the database enforces.
    return { status: "error", message: isAppError(error) ? error.message : ERROR_MESSAGES.DATABASE, values };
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
      shownEpisodeCount: null,
      // A new story has no version yet; a replayed submission is matched by its request id first.
      baseVersionId: null,
    });
    if (!outcome.replayed) await track("story_generated", { userId: context.user.id, properties: { operation: "story", new_story: true } });
  } catch (error) {
    await trackGenerationFailure(context.user.id, "story", error);
    notice = savedStoryNotice(error);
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
  const parsed = generateStorySchema.safeParse({
    ...values,
    requestId: getFormString(formData, "requestId"),
    shownEpisodeCount: getFormString(formData, "shownEpisodeCount"),
  });
  if (!parsed.success) {
    const state = validationErrorState<GenerateStoryField>(parsed.error, values);
    for (const hidden of ["requestId", "storyId", "baseVersionId", "operation", "target", "shownEpisodeCount"] as const) {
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
      // Compared only (an outline is refused if the brief changed); the server decides the cost.
      shownEpisodeCount: input.shownEpisodeCount ?? null,
    });
  } catch (error) {
    await trackGenerationFailure(context.user.id, input.operation, error);
    // Credits changed (charged and refunded) or not; either way refresh what's shown.
    revalidatePath("/dashboard", "layout");
    if (isStoryError(error)) {
      return {
        status: "error",
        message: error.message,
        values,
        retryable: !NOT_RETRYABLE.includes(error.code),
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
