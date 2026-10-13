"use server";

import { revalidatePath } from "next/cache";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import {
  draftCastLooksSchema,
  redraftCharacterLookSchema,
  type DraftCastLooksInput,
  type RedraftCharacterLookInput,
} from "@/lib/validation/visual-bible";
import {
  VISUAL_BIBLE_ERROR_MESSAGES,
  isVisualBibleError,
  type VisualBibleErrorCode,
} from "@/lib/visual-bible/errors";
import { getVisualBibleService, type DraftLooksOutcome, type DraftLooksRequest } from "@/lib/visual-bible/service";
import type { VisualBibleActionResult, VisualBibleRunKind } from "@/lib/visual-bible/types";

/**
 * Visual bible server actions (review item R-15, phase 1): the story page's
 * "Draft looks" (every character of the bible) and "Redraft" (one
 * character). The browser sends only ids, its request id, the story version
 * the page showed, a bible name and an optional direction: the user comes
 * from the session, and access, ownership, cost, model and limits are the
 * service's (lib/visual-bible/service.ts). The drafts are suggestions the
 * page shows next to each profile; nothing here writes a profile.
 *
 * Success copy comes from the dictionaries by `outcome`; refusals and
 * failures carry the errors module's message (English until i18n phase 3).
 */

export type { DraftCastLooksInput, RedraftCharacterLookInput };

const storyPath = (id: string) => `/dashboard/stories/${id}`;

/**
 * Failures a fresh retry wouldn't fix: something has to change first (a
 * reload, access, the story, a finished run, a limit's window) — nothing was
 * claimed or charged.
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
  "GENERATION_IN_PROGRESS",
  "REFUSED",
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
const VISUAL_BIBLE_PRE_CLAIM: readonly VisualBibleErrorCode[] = [
  "GENERATOR_UNAVAILABLE",
  "MEDIA_UNAVAILABLE",
  "NO_MEDIA_ACCESS",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "NOT_READY",
  "CHARACTER_NOT_IN_STORY",
  "GENERATION_IN_PROGRESS",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
];

type ActionError = Extract<VisualBibleActionResult, { status: "error" }>;

const refusal = (code: VisualBibleErrorCode): ActionError => ({
  status: "error",
  code,
  message: VISUAL_BIBLE_ERROR_MESSAGES[code],
  retryable: !NOT_RETRYABLE.includes(code),
});

/** The first field message of the validation (the schemas word every one); anything else gets the generic one. */
function invalid(error: { issues: { message: string; path: PropertyKey[] }[] }): ActionError {
  const issue = error.issues.find((candidate) => candidate.path.length > 0);
  return { ...refusal("INVALID_INPUT"), message: issue?.message ?? VISUAL_BIBLE_ERROR_MESSAGES.INVALID_INPUT };
}

/** Records a failed draft, unless it was a refusal that started nothing (VISUAL_BIBLE_PRE_CLAIM). */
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
