import "server-only";

import { z } from "zod";

import { getAIProvider } from "@/lib/ai";
import { isAIError } from "@/lib/ai/errors";
import { AI_OPERATIONS, type AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated, type AIQuota } from "@/lib/ai/paid-operation";
import {
  STORY_SYSTEM_PROMPT,
  buildCharacterPrompt,
  buildEpisodeOutlinePrompt,
  buildOutlineEpisodePrompt,
  buildStoryBiblePrompt,
  type StoryBrief,
} from "@/lib/ai/prompts/story";
import type { AIProvider } from "@/lib/ai/provider";
import { getAIQuota } from "@/lib/ai/quota";
import { parseDramaAnalysis, type DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import {
  parseCharacterRegeneration,
  parseEpisodeOutline,
  parseEpisodeRegeneration,
  parseStoryBible,
  parseStoryContent,
  type EpisodeOutline,
  type OutlineEpisode,
  type StoryBible,
  type StoryCharacter,
  type StoryContent,
} from "@/lib/ai/schemas/story";
import { createAnalyzerRepository } from "@/lib/analyzer/repository";
import {
  STORY_CONTENT_MAX_BYTES,
  STORY_GENERATION_STALE_AFTER_MS,
  platformLabel,
  storyOperationCost,
  type StoryOperation,
} from "@/lib/config/stories";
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
 *       episode must exist) and the page wasn't stale (the current version,
 *       and for an outline the brief's episode count it is charged by, are
 *       what the user saw) — nothing is charged otherwise
 *     → per-user limits (runs at once, failures today, attempts per hour;
 *       a replayed request never gets here) — refused before the claim,
 *       unless a twin of the request was claimed meanwhile (it replays)
 *   claim the request (unique per user + requestId; one generation per story
 *   at a time) → deduct (reference "story:{version id}", server-side cost)
 *     → generate (bounded retry, time budget) → validate the output and the
 *       full story snapshot it makes (it must fit the stored size) → save the
 *       snapshot as a new version (the database numbers it and makes it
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
  /**
   * The brief's episode count the page showed, which an outline's size and
   * cost follow. Only compared, never used: an outline is refused before
   * anything is claimed or charged unless the stored brief still asks for
   * this many episodes (it may have been edited in another tab), so the user
   * is charged what the page said. The story page always sends it; null (a
   * page that didn't say, e.g. one loaded before it did) is refused too.
   * Required, so no caller can skip the check by leaving it out; operations
   * other than the outline ignore it (pass null).
   */
  shownEpisodeCount: number | null;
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
  /** Per-user AI limits (lib/ai/quota.ts in production). */
  quota: AIQuota;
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
  episode: "Outline entry regeneration",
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
  /** Validates the output and returns the story's full next snapshot. */
  validate: (output: unknown) => z.ZodSafeParseResult<StoryContent>;
};

/** A snapshot's size as stored: the UTF-8 bytes of its JSON (STORY_CONTENT_MAX_BYTES). */
function storyContentBytes(content: StoryContent): number {
  return Buffer.byteLength(JSON.stringify(content), "utf8");
}

/**
 * An operation's validator: its output must pass the operation's own parse,
 * and the snapshot it makes (`apply`, on the base version) must fit the
 * stored size — the schema's per-field limits alone allow more (CJK text is
 * 3 bytes a character), and the database would refuse it at save. Too big is
 * invalid output, like any broken limit: retried once with a note (lengths
 * only, never the text) saying how much to shorten what the model wrote
 * (`path`), then counted toward the failure budget and refunded.
 */
function snapshotValidator<T>(
  parse: (output: unknown) => z.ZodSafeParseResult<T>,
  apply: (data: T) => StoryContent,
  path: PropertyKey[],
): (output: unknown) => z.ZodSafeParseResult<StoryContent> {
  return (output) => {
    const parsed = parse(output);
    if (!parsed.success) return { success: false, error: new z.ZodError(parsed.error.issues) as z.ZodError<StoryContent> };
    const content = apply(parsed.data);
    const bytes = storyContentBytes(content);
    if (bytes <= STORY_CONTENT_MAX_BYTES) return { success: true, data: content };
    const issue: z.core.$ZodIssue = {
      code: "custom",
      path,
      message: `Too long to store: with this answer the story would take ${bytes} bytes, at most ${STORY_CONTENT_MAX_BYTES}. Shorten it by at least ${bytes - STORY_CONTENT_MAX_BYTES} bytes (a CJK character takes 3 bytes, a Latin letter 1).`,
    };
    return { success: false, error: new z.ZodError([issue]) as z.ZodError<StoryContent> };
  };
}

export function createStoryService(deps: StoryServiceDeps) {
  const { repo } = deps;
  const { refund, settleFailure, settleSaveFailure } = createSettlement({
    store: repo,
    refundCredits: deps.refundCredits,
    reference: creditReference,
    description: "Refund: story generation did not complete",
    idKey: "story_version_id",
    logKey: "versionId",
    logPrefix: "stories",
    now: deps.now,
    chargeSettledAfterMs: STORY_GENERATION_STALE_AFTER_MS,
    quota: deps.quota,
  });

  /** Undoes a claim that never started (nothing was charged). */
  async function deleteUnstarted(versionId: string): Promise<void> {
    await repo.deleteUnstarted(versionId).catch((error: unknown) => {
      logger.error("stories.delete_unstarted_failed", { versionId, error });
    });
  }

  /** The outcome of an earlier submission of this request (nothing is charged again), if there is one. */
  async function replayed(userId: string, requestId: string): Promise<GenerateStoryOutcome | null> {
    const previous = await repo.findByRequest(userId, requestId);
    if (!previous) return null;
    logger.info("stories.replayed", { versionId: previous.id, status: previous.status });
    return { versionId: previous.id, storyId: previous.story_id, status: previous.status, replayed: true };
  }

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
          schema: PROVIDER_SCHEMAS.generateStoryBible,
          validate: snapshotValidator(
            parseStoryBible,
            // A new bible starts a new outline: the previous one stays in the earlier version.
            (bible: StoryBible) => ({ bible, outline: null }),
            [],
          ),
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
          schema: PROVIDER_SCHEMAS.generateEpisodeOutline,
          validate: snapshotValidator(
            (output) => parseEpisodeOutline(output, brief.episodeCount),
            (outline: EpisodeOutline) => ({ bible: base.bible, outline }),
            ["episodes"],
          ),
        };
      }
      case "character": {
        if (!base) throw new StoryError("NOT_READY");
        const index = target ?? -1;
        if (index < 0 || index >= base.bible.characters.length) throw new StoryError("TARGET_NOT_FOUND");
        const otherNames = base.bible.characters.filter((_, i) => i !== index).map((c) => c.name);
        return {
          prompt: buildCharacterPrompt({ brief, bible: base.bible, outline: base.outline, index, direction }),
          schema: PROVIDER_SCHEMAS.regenerateStoryCharacter,
          validate: snapshotValidator(
            (output) => parseCharacterRegeneration(output, otherNames),
            ({ character }: { character: StoryCharacter }) => {
              const characters = base.bible.characters.map((c, i) => (i === index ? character : c));
              return { bible: { ...base.bible, characters }, outline: base.outline };
            },
            ["character"],
          ),
        };
      }
      case "episode": {
        if (!base?.outline) throw new StoryError("NOT_READY");
        const outline = base.outline;
        const number = target ?? 0;
        if (!outline.episodes.some((episode) => episode.number === number)) throw new StoryError("TARGET_NOT_FOUND");
        return {
          prompt: buildOutlineEpisodePrompt({ brief, bible: base.bible, outline, number, direction }),
          schema: PROVIDER_SCHEMAS.regenerateOutlineEpisode,
          validate: snapshotValidator(
            (output) => parseEpisodeRegeneration(output, number),
            ({ episode }: { episode: OutlineEpisode }) => {
              const episodes = outline.episodes.map((e) => (e.number === number ? episode : e));
              return { bible: base.bible, outline: { episodes } };
            },
            ["episode"],
          ),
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
    const replay = await replayed(request.userId, request.requestId);
    if (replay) return replay;

    const story = await repo.findStory(request.userId, request.storyId);
    if (!story) throw new StoryError("STORY_NOT_FOUND");
    // A stale page (another tab generated or restored meanwhile) must not rewrite the wrong part.
    if (story.current_version_id !== request.baseVersionId) throw new StoryError("STORY_CHANGED");
    // An outline's size and cost follow the brief: refuse if it isn't what the page showed.
    if (request.operation === "outline" && request.shownEpisodeCount !== story.episode_count) {
      throw new StoryError("BRIEF_CHANGED");
    }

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

    const refusal = await deps.quota.admit(request.userId);
    if (refusal) {
      // A twin of this submission (another tab, a network retry) may have been
      // claimed since the check above — and counted by admit(): replay it.
      const twin = await replayed(request.userId, request.requestId);
      if (twin) return twin;
      throw new StoryError(refusal);
    }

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
      const existing = await replayed(request.userId, request.requestId);
      if (existing) return existing;
      throw new StoryError(claimed === STORY_BUSY ? "GENERATION_IN_PROGRESS" : "GENERATION_FAILED");
    }

    // The base check ran before the claim; once claimed nothing else can change
    // the story, so check again and undo the (uncharged) claim if it moved.
    const latest = await repo.findStory(request.userId, story.id);
    if ((latest?.current_version_id ?? null) !== request.baseVersionId) {
      await deleteUnstarted(claimed.id);
      throw new StoryError("STORY_CHANGED");
    }
    // Likewise the brief an outline is sized and charged by (edits stay possible while it runs;
    // the claimed brief and cost are what this outline uses from here on).
    if (request.operation === "outline" && latest?.episode_count !== story.episode_count) {
      await deleteUnstarted(claimed.id);
      throw new StoryError("BRIEF_CHANGED");
    }
    // Concurrent requests may all have passed admit(); counted with this claim, the limit holds.
    const overLimit = await deps.quota.confirm(request.userId);
    if (overLimit) {
      await deleteUnstarted(claimed.id);
      throw new StoryError(overLimit);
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
        await deleteUnstarted(versionId);
        throw new StoryError("INSUFFICIENT_CREDITS");
      }
      logger.error("stories.charge_failed", { versionId, error });
      await settleFailure(request.userId, versionId, "CREDITS_FAILED" satisfies StoryFailureCode, claimedAt);
      throw new StoryError("GENERATION_FAILED", { cause: error });
    }

    const startedAt = deps.now().getTime();
    let result: Awaited<ReturnType<typeof generateValidated<StoryContent>>>;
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
        logContext: { versionId, userId: request.userId },
      });
    } catch (error) {
      const code: StoryFailureCode = isAIError(error) ? error.code : "INTERNAL";
      if (!isAIError(error)) logger.error("stories.generate_crashed", { versionId, error });
      const usage = isAIError(error) ? error.usage : undefined;
      const details = isAIError(error) ? error.details : undefined;
      await settleFailure(request.userId, versionId, code, claimedAt, deps.now().getTime() - startedAt, usage, details);
      throw new StoryError(code === "RATE_LIMITED" || code === "UNAVAILABLE" ? "GENERATOR_BUSY" : "GENERATION_FAILED", {
        cause: error,
      });
    }

    const latencyMs = deps.now().getTime() - startedAt;
    let saved = false;
    let saveError: unknown = null;
    try {
      saved = await repo.markCompleted(versionId, {
        content: result.output as unknown as Json,
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        latencyMs,
      });
    } catch (error) {
      saveError = error;
      logger.error("stories.save_failed", { versionId, error });
    }
    if (!saved) {
      // The user didn't get a result, so they don't pay for it — unless the
      // save did go through and only its response was lost. Counted toward
      // the failure budget when the database refused the content itself.
      const settled = await settleSaveFailure(request.userId, versionId, saveError, claimedAt, latencyMs, result.usage);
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
      quota: getAIQuota(),
      now: () => new Date(),
    });
  }
  return defaultService;
}
