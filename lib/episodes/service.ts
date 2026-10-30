import "server-only";

import type { z } from "zod";

import { getAIProvider } from "@/lib/ai";
import { isAIError } from "@/lib/ai/errors";
import { AI_OPERATIONS, type AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated, type AIQuota } from "@/lib/ai/paid-operation";
import {
  EPISODE_SYSTEM_PROMPT,
  buildDialoguePrompt,
  buildEpisodeScriptPrompt,
  buildScenePrompt,
  type PreviousEpisodeEnding,
} from "@/lib/ai/prompts/episode";
import type { AIProvider } from "@/lib/ai/provider";
import { getAIQuota } from "@/lib/ai/quota";
import {
  dialogueLineIndices,
  parseDialogueInScript,
  parseGeneratedEpisodeScript,
  parseSceneInScript,
  parseStoredEpisodeScript,
  type EpisodeScript,
} from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { parseStoryContent, type StoryContent } from "@/lib/ai/schemas/story";
import {
  EPISODE_GENERATION_STALE_AFTER_MS,
  episodeOperationCost,
  isSceneOperation,
  type EpisodeOperation,
} from "@/lib/config/episodes";
import { isCreditError } from "@/lib/credits/errors";
import { deductCredits, refundCredits } from "@/lib/credits/service";
import { establishedNames, previousEpisodeEnding } from "@/lib/episodes/continuity";
import { EpisodeError, type EpisodeFailureCode } from "@/lib/episodes/errors";
import {
  EPISODE_BUSY,
  EPISODE_FULL,
  createEpisodeRepository,
  type EpisodeRecord,
  type EpisodeRepository,
} from "@/lib/episodes/repository";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { logger } from "@/lib/logger";
import { createStoryRepository, type StoryRepository } from "@/lib/stories/repository";
import { toStoryBrief } from "@/lib/stories/service";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

/**
 * Episode Generator service — writes an episode's script from the story's
 * current outline, like the other paid AI operations (lib/ai/paid-operation.ts):
 *
 *   load the story, its outline and the episode (the user's own, server-side)
 *     → check it fits (the outline has the episode, the scene exists — with
 *       dialogue, for a dialogue rewrite — the page wasn't stale) — nothing
 *       is charged otherwise
 *     → per-user limits (runs at once, failures today, attempts per hour;
 *       a replayed request never gets here) — refused before the claim,
 *       unless a twin of the request was claimed meanwhile (it replays)
 *   claim (unique per user + requestId; one change per episode at a time)
 *     → deduct (reference "episode:{version id}", server-side cost)
 *     → generate (bounded retry, time budget) → validate → save the package
 *       and its screenplay as a new version (numbered and made current by
 *       the database; earlier versions never change). A scene or its
 *       dialogue is merged into a copy of the current script on the server
 *       and the whole script validated again.
 *   on any failure → mark failed (guarded) → refund → mark refunded
 *
 * Edits of the screenplay text are free versions built on the current one
 * (limited per user per day).
 * Interrupted changes and pending refunds are settled by settleUnfinished().
 */

export type GenerateEpisodeRequest = {
  userId: string;
  storyId: string;
  episodeNumber: number;
  requestId: string;
  operation: EpisodeOperation;
  /** Scene number for "scene" and "dialogue"; null for "episode". */
  target: number | null;
  direction: string | null;
  /** The episode's current version the user was looking at (null = no script yet). */
  baseVersionId: string | null;
};

export type SaveEpisodeEditRequest = {
  userId: string;
  storyId: string;
  episodeNumber: number;
  requestId: string;
  scriptText: string;
  /** The version the edit was made on: must still be current. */
  baseVersionId: string;
};

export type EpisodeOutcome = {
  versionId: string;
  episodeId: string;
  status: "processing" | "completed" | "failed";
  /** True when this request had already been submitted (nothing was charged or saved again). */
  replayed: boolean;
};

export type EpisodeServiceDeps = {
  provider: () => AIProvider | null;
  repo: EpisodeRepository;
  stories: Pick<StoryRepository, "findStory" | "findVersionContent">;
  deductCredits: typeof deductCredits;
  refundCredits: typeof refundCredits;
  /** Per-user AI limits, and the daily limit of free edits (lib/ai/quota.ts in production). */
  quota: AIQuota;
  now: () => Date;
};

const OPERATION_CONFIG: Record<EpisodeOperation, { name: keyof typeof AI_OPERATIONS; config: AIOperationConfig }> = {
  episode: { name: "generateEpisodeScript", config: AI_OPERATIONS.generateEpisodeScript },
  scene: { name: "regenerateEpisodeScene", config: AI_OPERATIONS.regenerateEpisodeScene },
  dialogue: { name: "regenerateEpisodeDialogue", config: AI_OPERATIONS.regenerateEpisodeDialogue },
};

const LEDGER_DESCRIPTION: Record<EpisodeOperation, string> = {
  episode: "Episode script",
  scene: "Scene regeneration",
  dialogue: "Dialogue regeneration",
};

/**
 * The package format every version's content is stored in (generated,
 * regenerated or edited). Free edits record it as their schema version; AI
 * runs record their operation's answer contract (lib/ai/operations.ts), which
 * for a dialogue rewrite is not this format.
 */
const PACKAGE_SCHEMA_VERSION = AI_OPERATIONS.generateEpisodeScript.schemaVersion;

const creditReference = (versionId: string) => `episode:${versionId}`;

type GenerationPlan = {
  prompt: string;
  schema: z.ZodType;
  /** Validates the output and returns the episode's full new script. */
  validate: (output: unknown) => z.ZodSafeParseResult<EpisodeScript>;
};

export function createEpisodeService(deps: EpisodeServiceDeps) {
  const { repo } = deps;
  const { refund, settleFailure, settleSaveFailure } = createSettlement({
    store: repo,
    refundCredits: deps.refundCredits,
    reference: creditReference,
    description: "Refund: episode script did not complete",
    idKey: "episode_version_id",
    logKey: "versionId",
    logPrefix: "episodes",
    now: deps.now,
    chargeSettledAfterMs: EPISODE_GENERATION_STALE_AFTER_MS,
    quota: deps.quota,
  });

  /** The story's current version (bible + outline), validated; null when it has none. */
  async function loadStoryContent(userId: string, storyId: string, versionId: string | null): Promise<StoryContent | null> {
    if (!versionId) return null;
    const parsed = parseStoryContent(await deps.stories.findVersionContent(userId, storyId, versionId));
    if (parsed.success) return parsed.data;
    logger.error("episodes.story_content_invalid", { storyId, versionId });
    throw new EpisodeError("GENERATION_FAILED");
  }

  /** The episode's current script, validated; null when it has none. */
  async function loadCurrentScript(userId: string, episode: EpisodeRecord | null): Promise<EpisodeScript | null> {
    if (!episode?.current_version_id) return null;
    const stored = await repo.findVersionContent(userId, episode.id, episode.current_version_id);
    const parsed = parseStoredEpisodeScript(stored?.content);
    if (parsed.success) return parsed.data;
    logger.error("episodes.base_version_invalid", { episodeId: episode.id, versionId: episode.current_version_id });
    throw new EpisodeError("GENERATION_FAILED");
  }

  /**
   * How the previous episode's current script ends (lib/episodes/continuity.ts),
   * for the next episode's script; null for episode 1, when it has no script,
   * or when it can't be read (logged — the script is then written from the
   * outline alone, as before).
   */
  async function loadPreviousEnding(userId: string, storyId: string, number: number): Promise<PreviousEpisodeEnding | null> {
    if (number <= 1) return null;
    try {
      const episode = await repo.findEpisode(userId, storyId, number - 1);
      if (!episode?.current_version_id) return null;
      const stored = await repo.findVersionContent(userId, episode.id, episode.current_version_id);
      const parsed = parseStoredEpisodeScript(stored?.content);
      if (!parsed.success) {
        logger.warn("episodes.previous_ending_unreadable", { episodeId: episode.id, versionId: episode.current_version_id });
        return null;
      }
      return previousEpisodeEnding({ number: number - 1, script: parsed.data, scriptText: stored?.scriptText ?? null });
    } catch (error) {
      logger.warn("episodes.previous_ending_failed", { storyId, episodeNumber: number - 1, error });
      return null;
    }
  }

  /**
   * The base-version check runs before the claim; a change that completed (or
   * a restore) in between would slip past it. Once claimed, nothing else can
   * change the episode, so checking again is final. Undoes the claim (nothing
   * was charged yet) when the base moved.
   */
  async function ensureStillCurrent(
    userId: string,
    storyId: string,
    episodeNumber: number,
    baseVersionId: string | null,
    claimedId: string,
  ): Promise<void> {
    const now = await repo.findEpisode(userId, storyId, episodeNumber);
    if ((now?.current_version_id ?? null) === baseVersionId) return;
    await deleteUnstarted(claimedId);
    throw new EpisodeError("EPISODE_CHANGED");
  }

  /** Undoes a claim that never started (nothing was charged). */
  async function deleteUnstarted(versionId: string): Promise<void> {
    await repo.deleteUnstarted(versionId).catch((error: unknown) => {
      logger.error("episodes.delete_unstarted_failed", { versionId, error });
    });
  }

  async function replayed(userId: string, requestId: string): Promise<EpisodeOutcome | null> {
    const previous = await repo.findByRequest(userId, requestId);
    if (!previous) return null;
    logger.info("episodes.replayed", { versionId: previous.id, status: previous.status });
    return { versionId: previous.id, episodeId: previous.episode_id, status: previous.status, replayed: true };
  }

  /**
   * Fails and refunds this user's interrupted script changes, and retries
   * refunds that didn't go through. Safe to call any time (idempotent).
   */
  async function settleUnfinished(userId: string): Promise<void> {
    const staleBefore = new Date(deps.now().getTime() - EPISODE_GENERATION_STALE_AFTER_MS);
    let rows;
    try {
      rows = await repo.findUnsettled(userId, staleBefore);
    } catch (error) {
      logger.error("episodes.settle_lookup_failed", { userId, error });
      return;
    }
    for (const row of rows) {
      if (row.status === "processing") await settleFailure(userId, row.id, "INTERRUPTED", row.created_at);
      else await refund(userId, row.id, row.error_code ?? "unknown", "settle_refund_failed", row.created_at);
    }
  }

  async function generate(request: GenerateEpisodeRequest): Promise<EpisodeOutcome> {
    const provider = deps.provider();
    if (!provider) throw new EpisodeError("GENERATOR_UNAVAILABLE");

    await settleUnfinished(request.userId);

    // The same submission again (double click, retry, refresh): no second charge.
    const replay = await replayed(request.userId, request.requestId);
    if (replay) return replay;

    const story = await deps.stories.findStory(request.userId, request.storyId);
    if (!story) throw new EpisodeError("STORY_NOT_FOUND");

    const episode = await repo.findEpisode(request.userId, story.id, request.episodeNumber);
    // A stale page (another tab changed the script meanwhile) must not rewrite the wrong scene.
    if ((episode?.current_version_id ?? null) !== request.baseVersionId) throw new EpisodeError("EPISODE_CHANGED");

    const storyContent = await loadStoryContent(request.userId, story.id, story.current_version_id);
    const outline = storyContent?.outline ?? null;
    const brief = toStoryBrief(story);
    const current = await loadCurrentScript(request.userId, episode);
    const { direction } = request;
    const number = request.episodeNumber;

    let plan: GenerationPlan;
    if (request.operation === "episode") {
      if (!storyContent || !outline) throw new EpisodeError("OUTLINE_REQUIRED");
      if (!outline.episodes.some((e) => e.number === number)) throw new EpisodeError("EPISODE_NOT_FOUND");
      const previousEnding = await loadPreviousEnding(request.userId, story.id, number);
      plan = {
        prompt: buildEpisodeScriptPrompt({
          brief,
          bible: storyContent.bible,
          outline,
          number,
          previous: current,
          previousEnding,
          establishedNames: establishedNames(storyContent.bible, outline),
          direction,
        }),
        schema: PROVIDER_SCHEMAS.generateEpisodeScript,
        validate: parseGeneratedEpisodeScript,
      };
    } else {
      if (!current || !storyContent) throw new EpisodeError("NOT_READY");
      const sceneNumber = request.target ?? 0;
      const scene = current.scenes.find((candidate) => candidate.number === sceneNumber);
      if (!scene) throw new EpisodeError("TARGET_NOT_FOUND");
      const context = {
        brief,
        bible: storyContent.bible,
        outline,
        episodeNumber: number,
        script: current,
        sceneNumber,
        direction,
      };
      if (request.operation === "dialogue") {
        if (dialogueLineIndices(scene).length === 0) throw new EpisodeError("NO_DIALOGUE");
        plan = {
          prompt: buildDialoguePrompt(context),
          schema: PROVIDER_SCHEMAS.regenerateEpisodeDialogue,
          // Exactly the scene's dialogue lines, merged into it; the whole script must stay valid (e.g. its length).
          validate: (output) => parseDialogueInScript(output, current, sceneNumber),
        };
      } else {
        plan = {
          prompt: buildScenePrompt(context),
          schema: PROVIDER_SCHEMAS.regenerateEpisodeScene,
          // The scene must be valid on its own and the whole script with it (e.g. its length).
          validate: (output) => parseSceneInScript(output, current, sceneNumber),
        };
      }
    }

    // Per-user limits, before anything is written (not even the episode row).
    const refusal = await deps.quota.admit(request.userId);
    if (refusal) {
      // A twin of this submission (another tab, a network retry) may have been
      // claimed since the check above — and counted by admit(): replay it.
      const twin = await replayed(request.userId, request.requestId);
      if (twin) return twin;
      throw new EpisodeError(refusal);
    }

    const target = await (episode ? Promise.resolve(episode) : repo.ensureEpisode(request.userId, story.id, number));
    const { name, config } = OPERATION_CONFIG[request.operation];
    const cost = episodeOperationCost(request.operation);

    const claimed = await repo.claimVersion({
      userId: request.userId,
      episodeId: target.id,
      requestId: request.requestId,
      kind: request.operation,
      target: isSceneOperation(request.operation) ? request.target : null,
      baseVersionId: target.current_version_id,
      storyVersionId: story.current_version_id,
      direction,
      creditsCharged: cost,
      provider: provider.name,
      model: provider.model,
      promptVersion: config.promptVersion,
      schemaVersion: config.schemaVersion,
    });
    if (claimed === EPISODE_FULL) throw new EpisodeError("VERSION_LIMIT");
    if (claimed === EPISODE_BUSY || !claimed) {
      // The same submission claimed concurrently (it may have hit either unique key): replay it.
      const existing = await replayed(request.userId, request.requestId);
      if (existing) return existing;
      throw new EpisodeError(claimed === EPISODE_BUSY ? "GENERATION_IN_PROGRESS" : "GENERATION_FAILED");
    }
    await ensureStillCurrent(request.userId, story.id, number, request.baseVersionId, claimed.id);
    // Concurrent requests may all have passed admit(); counted with this claim, the limit holds.
    const overLimit = await deps.quota.confirm(request.userId);
    if (overLimit) {
      await deleteUnstarted(claimed.id);
      throw new EpisodeError(overLimit);
    }

    const versionId = claimed.id;
    const claimedAt = claimed.created_at;
    try {
      await deps.deductCredits({
        userId: request.userId,
        amount: cost,
        referenceId: creditReference(versionId),
        type: "generation",
        description: LEDGER_DESCRIPTION[request.operation],
        metadata: { story_id: story.id, episode_id: target.id, episode_version_id: versionId, operation: request.operation },
      });
    } catch (error) {
      if (isCreditError(error) && error.code === "INSUFFICIENT_CREDITS") {
        await deleteUnstarted(versionId);
        throw new EpisodeError("INSUFFICIENT_CREDITS");
      }
      logger.error("episodes.charge_failed", { versionId, error });
      await settleFailure(request.userId, versionId, "CREDITS_FAILED" satisfies EpisodeFailureCode, claimedAt);
      throw new EpisodeError("GENERATION_FAILED", { cause: error });
    }

    const startedAt = deps.now().getTime();
    let result: Awaited<ReturnType<typeof generateValidated<unknown>>>;
    try {
      result = await generateValidated({
        provider,
        operation: name,
        config,
        system: EPISODE_SYSTEM_PROMPT,
        prompt: plan.prompt,
        schema: plan.schema,
        validate: plan.validate,
        now: deps.now,
        logPrefix: "episodes",
        logContext: { versionId, userId: request.userId },
      });
    } catch (error) {
      const code: EpisodeFailureCode = isAIError(error) ? error.code : "INTERNAL";
      if (!isAIError(error)) logger.error("episodes.generate_crashed", { versionId, error });
      const usage = isAIError(error) ? error.usage : undefined;
      const details = isAIError(error) ? error.details : undefined;
      await settleFailure(request.userId, versionId, code, claimedAt, deps.now().getTime() - startedAt, usage, details);
      throw new EpisodeError(code === "RATE_LIMITED" || code === "UNAVAILABLE" ? "GENERATOR_BUSY" : "GENERATION_FAILED", {
        cause: error,
      });
    }

    const latencyMs = deps.now().getTime() - startedAt;
    const script = result.output as EpisodeScript;
    let saved = false;
    let saveError: unknown = null;
    try {
      saved = await repo.markCompleted(versionId, {
        content: script as unknown as Json,
        scriptText: renderScreenplay(script, { episodeNumber: number }),
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        latencyMs,
      });
    } catch (error) {
      saveError = error;
      logger.error("episodes.save_failed", { versionId, error });
    }
    if (!saved) {
      // The user didn't get a result, so they don't pay for it — unless the
      // save did go through and only its response was lost. Counted toward
      // the failure budget when the database refused the content itself.
      const settled = await settleSaveFailure(request.userId, versionId, saveError, claimedAt, latencyMs, result.usage);
      if (!settled) {
        const row = await repo.findById(request.userId, versionId).catch(() => null);
        if (row?.status === "completed") return { versionId, episodeId: target.id, status: "completed", replayed: false };
      }
      throw new EpisodeError("GENERATION_FAILED");
    }

    logger.info("episodes.completed", {
      versionId,
      episodeId: target.id,
      storyId: story.id,
      userId: request.userId,
      operation: request.operation,
      provider: provider.name,
      model: result.model,
      credits: cost,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      latencyMs,
    });
    return { versionId, episodeId: target.id, status: "completed", replayed: false };
  }

  /**
   * Saves the user's edit of the screenplay text as a new (free) version built
   * on the current one; the production package carries over unchanged.
   */
  async function saveEdit(request: SaveEpisodeEditRequest): Promise<EpisodeOutcome> {
    // An interrupted change would otherwise block the edit until something settles it.
    await settleUnfinished(request.userId);

    const replay = await replayed(request.userId, request.requestId);
    if (replay) return replay;

    const story = await deps.stories.findStory(request.userId, request.storyId);
    if (!story) throw new EpisodeError("STORY_NOT_FOUND");
    const episode = await repo.findEpisode(request.userId, story.id, request.episodeNumber);
    if (!episode?.current_version_id) throw new EpisodeError("NOT_READY");
    if (episode.current_version_id !== request.baseVersionId) throw new EpisodeError("EPISODE_CHANGED");

    const stored = await repo.findVersionContent(request.userId, episode.id, episode.current_version_id);
    const base = parseStoredEpisodeScript(stored?.content);
    if (!base.success) {
      logger.error("episodes.base_version_invalid", { episodeId: episode.id, versionId: episode.current_version_id });
      throw new EpisodeError("SAVE_FAILED");
    }
    // Saving the same text again would only add a version.
    if (stored?.scriptText?.trim() === request.scriptText.trim()) throw new EpisodeError("NO_CHANGES");

    // Edits are free, so they are limited per day instead (each stores a full version).
    const editRefusal = await deps.quota.admitEdit(request.userId);
    if (editRefusal) {
      // A twin of this edit (same requestId) may have used the last one since the check above: replay it.
      const twin = await replayed(request.userId, request.requestId);
      if (twin) return twin;
      throw new EpisodeError(editRefusal);
    }

    const claimed = await repo.claimVersion({
      userId: request.userId,
      episodeId: episode.id,
      requestId: request.requestId,
      kind: "edit",
      target: null,
      baseVersionId: episode.current_version_id,
      storyVersionId: story.current_version_id,
      direction: null,
      creditsCharged: 0,
      provider: null,
      model: null,
      promptVersion: null,
      schemaVersion: PACKAGE_SCHEMA_VERSION,
    });
    if (claimed === EPISODE_FULL) throw new EpisodeError("VERSION_LIMIT");
    if (claimed === EPISODE_BUSY || !claimed) {
      const existing = await replayed(request.userId, request.requestId);
      if (existing) return existing;
      throw new EpisodeError(claimed === EPISODE_BUSY ? "GENERATION_IN_PROGRESS" : "SAVE_FAILED");
    }
    await ensureStillCurrent(request.userId, story.id, request.episodeNumber, request.baseVersionId, claimed.id);

    let saved = false;
    try {
      saved = await repo.markCompleted(claimed.id, { content: base.data as unknown as Json, scriptText: request.scriptText });
    } catch (error) {
      logger.error("episodes.edit_save_failed", { versionId: claimed.id, error });
    }
    if (!saved) {
      // Nothing was charged: record the failure as settled.
      await repo.markFailed(claimed.id, { errorCode: "SAVE_FAILED", refunded: true }).catch((error: unknown) => {
        logger.error("episodes.mark_failed_failed", { versionId: claimed.id, error });
      });
      const row = await repo.findById(request.userId, claimed.id).catch(() => null);
      if (row?.status === "completed") return { versionId: claimed.id, episodeId: episode.id, status: "completed", replayed: false };
      throw new EpisodeError("SAVE_FAILED");
    }

    logger.info("episodes.edited", { versionId: claimed.id, episodeId: episode.id, userId: request.userId });
    return { versionId: claimed.id, episodeId: episode.id, status: "completed", replayed: false };
  }

  return { generate, saveEdit, settleUnfinished };
}

export type EpisodeService = ReturnType<typeof createEpisodeService>;

let defaultService: EpisodeService | null = null;

/** The production Episode Generator: configured AI provider, service-role DB, credit service. */
export function getEpisodeService(): EpisodeService {
  if (!defaultService) {
    const admin = createAdminClient();
    defaultService = createEpisodeService({
      provider: getAIProvider,
      repo: createEpisodeRepository(admin),
      stories: createStoryRepository(admin),
      deductCredits,
      refundCredits,
      quota: getAIQuota(),
      now: () => new Date(),
    });
  }
  return defaultService;
}
