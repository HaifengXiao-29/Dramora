import "server-only";

import type { z } from "zod";

import { getAIProvider } from "@/lib/ai";
import { isAIError } from "@/lib/ai/errors";
import { AI_OPERATIONS, type AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated } from "@/lib/ai/paid-operation";
import {
  STORY_SYSTEM_PROMPT,
  buildCharacterPrompt,
  buildEpisodeOutlinePrompt,
  buildOutlineEpisodePrompt,
  buildStoryBiblePrompt,
  type StoryBrief,
} from "@/lib/ai/prompts/story";
import type { AIProvider } from "@/lib/ai/provider";
import { parseDramaAnalysis, type DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import {
  characterRegenerationSchema,
  episodeOutlineSchema,
  episodeRegenerationSchema,
  parseCharacterRegeneration,
  parseEpisodeOutline,
  parseEpisodeRegeneration,
  parseStoryBible,
  parseStoryContent,
  storyBibleSchema,
  type StoryContent,
} from "@/lib/ai/schemas/story";
import { createAnalyzerRepository } from "@/lib/analyzer/repository";
import { STORY_GENERATION_STALE_AFTER_MS, platformLabel, storyOperationCost, type StoryOperation } from "@/lib/config/stories";
import { isCreditError } from "@/lib/credits/errors";
import { deductCredits, refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import { genreLabel } from "@/lib/projects/constants";
import { StoryError, type StoryFailureCode } from "@/lib/stories/errors";
import { STORY_BUSY, createStoryRepository, type StoryRecord, type StoryRepository } from "@/lib/stories/repository";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

/**
 * Story Generator service — runs one paid generation safely, like the Drama
 * Analyzer (lib/analyzer/service.ts), sharing its building blocks
 * (lib/ai/paid-operation.ts):
 *
 *   load the story and its current version (the user's own, server-side)
 *     → check the operation fits (an outline needs a story, a character or
 *       episode must exist) — nothing is charged otherwise
 *   claim the request (unique per user + requestId; one generation per story
 *   at a time) → deduct (reference "story:{version id}", server-side cost)
 *     → generate (bounded retry, time budget) → validate → save the full
 *       story snapshot as a new version (the database numbers it and makes it
 *       current; earlier versions are never changed)
 *   on any failure → mark failed (guarded) → refund → mark refunded
 *
 * Interrupted generations and pending refunds are settled by settleUnfinished().
 */

export type GenerateStoryRequest = {
  userId: string;
  storyId: string;
  requestId: string;
  operation: StoryOperation;
  /** Character index (0-based) or episode number; null for story and outline. */
  target: number | null;
  direction: string | null;
  /**
   * The current version the user was looking at (null = none yet). If the
   * story's current version is different now, nothing is generated or charged.
   */
  baseVersionId: string | null;
};

export type GenerateStoryOutcome = {
  versionId: string;
  storyId: string;
  status: "processing" | "completed" | "failed";
  /** True when this request had already been submitted (nothing was charged again). */
  replayed: boolean;
};

export type StoryServiceDeps = {
  provider: () => AIProvider | null;
  repo: StoryRepository;
  /** A completed analysis of this user (stored JSON, validated here), or null. */
  findAnalysis: (userId: string, analysisId: string) => Promise<unknown | null>;
  deductCredits: typeof deductCredits;
  refundCredits: typeof refundCredits;
  now: () => Date;
};

const OPERATION_CONFIG: Record<StoryOperation, { name: keyof typeof AI_OPERATIONS; config: AIOperationConfig }> = {
  story: { name: "generateStoryBible", config: AI_OPERATIONS.generateStoryBible },
  outline: { name: "generateEpisodeOutline", config: AI_OPERATIONS.generateEpisodeOutline },
  character: { name: "regenerateStoryCharacter", config: AI_OPERATIONS.regenerateStoryCharacter },
  episode: { name: "regenerateOutlineEpisode", config: AI_OPERATIONS.regenerateOutlineEpisode },
};

const LEDGER_DESCRIPTION: Record<StoryOperation, string> = {
  story: "Story generation",
  outline: "Episode outline",
  character: "Character regeneration",
  episode: "Episode regeneration",
};

const creditReference = (versionId: string) => `story:${versionId}`;

export function toStoryBrief(story: StoryRecord): StoryBrief {
  return {
    title: story.title,
    premise: story.premise,
    genre: genreLabel(story.genre),
    tone: story.tone,
    targetAudience: story.target_audience,
    platform: platformLabel(story.platform),
    episodeCount: story.episode_count,
    episodeLengthSeconds: story.episode_length_seconds,
  };
}

/** What one generation asks the model for, and how its output becomes the next story snapshot. */
type GenerationPlan = {
  prompt: string;
  schema: z.ZodType;
  validate: (output: unknown) => z.ZodSafeParseResult<unknown>;
  apply: (output: unknown) => StoryContent;
};

export function createStoryService(deps: StoryServiceDeps) {
  const { repo } = deps;
  const { refund, settleFailure } = createSettlement({
    store: repo,
    refundCredits: deps.refundCredits,
    reference: creditReference,
    description: "Refund: story generation did not complete",
    idKey: "story_version_id",
    logKey: "versionId",
    logPrefix: "stories",
    now: deps.now,
    chargeSettledAfterMs: STORY_GENERATION_STALE_AFTER_MS,
  });

  async function loadInspiration(userId: string, analysisId: string | null): Promise<DramaAnalysis | null> {
    if (!analysisId) return null;
    try {
      const stored = await deps.findAnalysis(userId, analysisId);
      if (stored === null) return null;
      const parsed = parseDramaAnalysis(stored);
      if (parsed.success) return parsed.data;
      logger.error("stories.inspiration_invalid", { analysisId });
    } catch (error) {
      // Inspiration is optional: generate without it rather than fail.
      logger.error("stories.inspiration_failed", { analysisId, error });
    }
    return null;
  }

  /** Checks the operation fits the story's current state and builds its prompt (nothing is charged yet). */
  function plan(
    request: GenerateStoryRequest,
    brief: StoryBrief,
    base: StoryContent | null,
    inspiration: DramaAnalysis | null,
  ): GenerationPlan {
    const { direction, target } = request;
    switch (request.operation) {
      case "story":
        return {
          prompt: buildStoryBiblePrompt({ brief, inspiration, previous: base?.bible ?? null, direction }),
          schema: storyBibleSchema,
          validate: parseStoryBible,
          // A new bible starts a new outline: the previous one stays in the earlier version.
          apply: (output) => ({ bible: output as StoryContent["bible"], outline: null }),
        };
      case "outline": {
        if (!base) throw new StoryError("NOT_READY");
        return {
          prompt: buildEpisodeOutlinePrompt({
            brief,
            bible: base.bible,
            inspiration,
            previous: base.outline,
            direction,
          }),
          schema: episodeOutlineSchema,
          validate: (output) => parseEpisodeOutline(output, brief.episodeCount),
          apply: (output) => ({ bible: base.bible, outline: output as NonNullable<StoryContent["outline"]> }),
        };
      }
      case "character": {
        if (!base) throw new StoryError("NOT_READY");
        const index = target ?? -1;
        if (index < 0 || index >= base.bible.characters.length) throw new StoryError("TARGET_NOT_FOUND");
        const otherNames = base.bible.characters.filter((_, i) => i !== index).map((c) => c.name);
        return {
          prompt: buildCharacterPrompt({ brief, bible: base.bible, outline: base.outline, index, direction }),
          schema: characterRegenerationSchema,
          validate: (output) => parseCharacterRegeneration(output, otherNames),
          apply: (output) => {
            const { character } = output as { character: StoryContent["bible"]["characters"][number] };
            const characters = base.bible.characters.map((c, i) => (i === index ? character : c));
            return { bible: { ...base.bible, characters }, outline: base.outline };
          },
        };
      }
      case "episode": {
        if (!base?.outline) throw new StoryError("NOT_READY");
        const outline = base.outline;
        const number = target ?? 0;
        if (!outline.episodes.some((episode) => episode.number === number)) throw new StoryError("TARGET_NOT_FOUND");
        return {
          prompt: buildOutlineEpisodePrompt({ brief, bible: base.bible, outline, number, direction }),
          schema: episodeRegenerationSchema,
          validate: (output) => parseEpisodeRegeneration(output, number),
          apply: (output) => {
            const { episode } = output as { episode: NonNullable<StoryContent["outline"]>["episodes"][number] };
            const episodes = outline.episodes.map((e) => (e.number === number ? episode : e));
            return { bible: base.bible, outline: { episodes } };
          },
        };
      }
    }
  }

  /**
   * Fails and refunds this user's interrupted generations, and retries refunds
   * that didn't go through. Safe to call any time (idempotent).
   */
  async function settleUnfinished(userId: string): Promise<void> {
    const staleBefore = new Date(deps.now().getTime() - STORY_GENERATION_STALE_AFTER_MS);
    let rows;
    try {
      rows = await repo.findUnsettled(userId, staleBefore);
    } catch (error) {
      logger.error("stories.settle_lookup_failed", { userId, error });
      return;
    }
    for (const row of rows) {
      if (row.status === "processing") await settleFailure(userId, row.id, "INTERRUPTED", row.created_at);
      else await refund(userId, row.id, row.error_code ?? "unknown", "settle_refund_failed", row.created_at);
    }
  }

  async function generate(request: GenerateStoryRequest): Promise<GenerateStoryOutcome> {
    const provider = deps.provider();
    if (!provider) throw new StoryError("GENERATOR_UNAVAILABLE");

    await settleUnfinished(request.userId);

    // The same submission again (double click, retry, refresh): no second charge.
    const previous = await repo.findByRequest(request.userId, request.requestId);
    if (previous) {
      logger.info("stories.replayed", { versionId: previous.id, status: previous.status });
      return { versionId: previous.id, storyId: previous.story_id, status: previous.status, replayed: true };
    }

    const story = await repo.findStory(request.userId, request.storyId);
    if (!story) throw new StoryError("STORY_NOT_FOUND");
    // A stale page (another tab generated or restored meanwhile) must not rewrite the wrong part.
    if (story.current_version_id !== request.baseVersionId) throw new StoryError("STORY_CHANGED");

    let base: StoryContent | null = null;
    if (story.current_version_id) {
      const stored = await repo.findVersionContent(request.userId, story.id, story.current_version_id);
      const parsed = parseStoryContent(stored);
      if (!parsed.success) {
        logger.error("stories.base_version_invalid", { storyId: story.id, versionId: story.current_version_id });
        throw new StoryError("GENERATION_FAILED");
      }
      base = parsed.data;
    }

    const brief = toStoryBrief(story);
    const usesInspiration = request.operation === "story" || request.operation === "outline";
    const inspiration = usesInspiration ? await loadInspiration(request.userId, story.source_analysis_id) : null;
    const generation = plan(request, brief, base, inspiration);
    const { name, config } = OPERATION_CONFIG[request.operation];
    const cost = storyOperationCost(request.operation, story.episode_count);

    const claimed = await repo.claimVersion({
      userId: request.userId,
      storyId: story.id,
      requestId: request.requestId,
      kind: request.operation,
      target: request.target,
      baseVersionId: story.current_version_id,
      brief: { ...brief, sourceAnalysisId: story.source_analysis_id, usedInspiration: inspiration !== null },
      direction: request.direction,
      creditsCharged: cost,
      provider: provider.name,
      model: provider.model,
      promptVersion: config.promptVersion,
      schemaVersion: config.schemaVersion,
    });

    if (claimed === STORY_BUSY || !claimed) {
      // The same submission claimed concurrently (it may have hit either unique key): replay it.
      const existing = await repo.findByRequest(request.userId, request.requestId);
      if (existing) {
        logger.info("stories.replayed", { versionId: existing.id, status: existing.status });
        return { versionId: existing.id, storyId: existing.story_id, status: existing.status, replayed: true };
      }
      throw new StoryError(claimed === STORY_BUSY ? "GENERATION_IN_PROGRESS" : "GENERATION_FAILED");
    }

    // The base check ran before the claim; once claimed nothing else can change
    // the story, so check again and undo the (uncharged) claim if it moved.
    const latest = await repo.findStory(request.userId, story.id);
    if ((latest?.current_version_id ?? null) !== request.baseVersionId) {
      await repo.deleteUnstarted(claimed.id).catch((error: unknown) => {
        logger.error("stories.delete_unstarted_failed", { versionId: claimed.id, error });
      });
      throw new StoryError("STORY_CHANGED");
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
        metadata: { story_id: story.id, story_version_id: versionId, operation: request.operation },
      });
    } catch (error) {
      if (isCreditError(error) && error.code === "INSUFFICIENT_CREDITS") {
        await repo.deleteUnstarted(versionId).catch((deleteError: unknown) => {
          logger.error("stories.delete_unstarted_failed", { versionId, error: deleteError });
        });
        throw new StoryError("INSUFFICIENT_CREDITS");
      }
      logger.error("stories.charge_failed", { versionId, error });
      await settleFailure(request.userId, versionId, "CREDITS_FAILED" satisfies StoryFailureCode, claimedAt);
      throw new StoryError("GENERATION_FAILED", { cause: error });
    }

    const startedAt = deps.now().getTime();
    let result: Awaited<ReturnType<typeof generateValidated<unknown>>>;
    try {
      result = await generateValidated({
        provider,
        operation: name,
        config,
        system: STORY_SYSTEM_PROMPT,
        prompt: generation.prompt,
        schema: generation.schema,
        validate: generation.validate,
        now: deps.now,
        logPrefix: "stories",
      });
    } catch (error) {
      const code: StoryFailureCode = isAIError(error) ? error.code : "INTERNAL";
      if (!isAIError(error)) logger.error("stories.generate_crashed", { versionId, error });
      await settleFailure(request.userId, versionId, code, claimedAt, deps.now().getTime() - startedAt);
      throw new StoryError(code === "RATE_LIMITED" || code === "UNAVAILABLE" ? "GENERATOR_BUSY" : "GENERATION_FAILED", {
        cause: error,
      });
    }

    const latencyMs = deps.now().getTime() - startedAt;
    let saved = false;
    try {
      const content = generation.apply(result.output);
      saved = await repo.markCompleted(versionId, {
        content: content as unknown as Json,
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        latencyMs,
      });
    } catch (error) {
      logger.error("stories.save_failed", { versionId, error });
    }
    if (!saved) {
      // The user didn't get a result, so they don't pay for it — unless the
      // save did go through and only its response was lost.
      const settled = await settleFailure(request.userId, versionId, "SAVE_FAILED", claimedAt, latencyMs);
      if (!settled) {
        const row = await repo.findById(request.userId, versionId).catch(() => null);
        if (row?.status === "completed") return { versionId, storyId: story.id, status: "completed", replayed: false };
      }
      throw new StoryError("GENERATION_FAILED");
    }

    logger.info("stories.completed", {
      versionId,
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
    return { versionId, storyId: story.id, status: "completed", replayed: false };
  }

  return { generate, settleUnfinished };
}

export type StoryService = ReturnType<typeof createStoryService>;

let defaultService: StoryService | null = null;

/** The production Story Generator: configured AI provider, service-role DB, credit service. */
export function getStoryService(): StoryService {
  if (!defaultService) {
    const admin = createAdminClient();
    const analyses = createAnalyzerRepository(admin);
    defaultService = createStoryService({
      provider: getAIProvider,
      repo: createStoryRepository(admin),
      findAnalysis: (userId, analysisId) => analyses.findCompletedAnalysis(userId, analysisId),
      deductCredits,
      refundCredits,
      now: () => new Date(),
    });
  }
  return defaultService;
}
