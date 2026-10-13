import "server-only";

import type { z } from "zod";

import { getAIProvider } from "@/lib/ai";
import { isAIError } from "@/lib/ai/errors";
import { AI_OPERATIONS, type AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated, type AIQuota } from "@/lib/ai/paid-operation";
import { VISUAL_BIBLE_SYSTEM_PROMPT, buildCastLooksPrompt, buildCharacterLookPrompt } from "@/lib/ai/prompts/visual-bible";
import type { AIProvider } from "@/lib/ai/provider";
import { getAIQuota } from "@/lib/ai/quota";
import { parseStoredEpisodeScript } from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { parseStoryContent, type StoryContent } from "@/lib/ai/schemas/story";
import {
  parseCastLooks,
  parseCharacterLook,
  parseVisualBibleResult,
  toVisualBibleResult,
  type CastLooksAnswer,
} from "@/lib/ai/schemas/visual-bible";
import { visualBibleOperationCost } from "@/lib/config/credits";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { isCreditError } from "@/lib/credits/errors";
import { deductCredits, refundCredits } from "@/lib/credits/service";
import { pinnedGeneratedVersion } from "@/lib/episodes/ancestor";
import { createEpisodeRepository, type EpisodeRecord, type EpisodeRepository, type EpisodeScriptReads } from "@/lib/episodes/repository";
import { logger } from "@/lib/logger";
import { createMediaRepository } from "@/lib/media/repository";
import { getMediaService } from "@/lib/media/service";
import { createStoryRepository, type StoryRepository } from "@/lib/stories/repository";
import { createAdminClient } from "@/lib/supabase/admin";
import { castForRun, selectDigestScripts, type CastMember, type DigestScript, type SavedLook } from "@/lib/visual-bible/digest";
import { VisualBibleError, type VisualBibleFailureCode } from "@/lib/visual-bible/errors";
import {
  VISUAL_BIBLE_BUSY,
  createVisualBibleRepository,
  type PinnedEpisodeVersion,
  type VisualBibleRepository,
} from "@/lib/visual-bible/repository";
import type { VisualBibleRunKind } from "@/lib/visual-bible/types";
import type { Json } from "@/types/database";

/**
 * Visual bible service (review item R-15, phase 1: character looks) — runs
 * one paid text generation safely, step for step like the Story Generator
 * (lib/stories/service.ts), with the shared building blocks
 * (lib/ai/paid-operation.ts):
 *
 *   a replay of the request is answered first (never refused, never charged
 *   again) → the media gate (looks are drafted only where the media section
 *   is shown: getMediaService().getAvailability) → load the story, its
 *   current version (the one the page showed, else STORY_CHANGED) and its
 *   bible, a redraft's character (in the current bible), the episode
 *   scripts of the current outline (each episode's current generated
 *   version: lib/episodes/ancestor.ts) and the looks the user saved, and
 *   build the digest and prompt — nothing is charged up to here
 *     → per-user limits (the text tools' shared quota) — refused before the
 *       claim, unless a twin of the request was claimed meanwhile (it replays)
 *   claim the request (unique per user + requestId; one run per story at a
 *   time) → recheck the story version (undoing the claim) → deduct
 *   (reference "visual_bible:{run id}", server-side cost) → generate
 *   (bounded retry, time budget) → validate (every character in the cast
 *   exactly once, by number) → save the drafts as the run's result
 *   on any failure → mark failed (guarded) → refund → mark refunded
 *
 * A run that drafts no look at all (every character it covered is one the
 * story makes a minor, or the model declined) is settled as REFUSED: the user
 * isn't charged for nothing. Drafts are suggestions: they stay in the run's
 * result and reach a character's profile only through the user's own save
 * (saveCharacterProfile's revision compare-and-swap) — a run never writes
 * media_characters.
 *
 * Interrupted runs and pending refunds are settled by settleUnfinished().
 */

export type DraftLooksRequest = {
  userId: string;
  storyId: string;
  requestId: string;
  kind: VisualBibleRunKind;
  /** The bible name a redraft targets (matched by name key); null for a whole-cast draft. */
  characterName: string | null;
  /** The user's note for a redraft (null: none). */
  direction: string | null;
  /**
   * The story version the page showed. If the story's current version is
   * another one now, nothing is generated or charged (STORY_CHANGED).
   */
  baseStoryVersionId: string;
};

export type DraftLooksOutcome = {
  runId: string;
  storyId: string;
  kind: VisualBibleRunKind;
  status: "processing" | "completed" | "failed";
  /** True when this request had already been submitted (nothing was charged again). */
  replayed: boolean;
  /** Characters the completed run skipped (the story makes them minors); null when not known (a replay). */
  skippedCount: number | null;
};

/** Why the media gate refused (null: the media section is shown to this user). */
export type VisualBibleGateRefusal = "MEDIA_UNAVAILABLE" | "NO_MEDIA_ACCESS";

export type VisualBibleServiceDeps = {
  provider: () => AIProvider | null;
  repo: VisualBibleRepository;
  stories: Pick<StoryRepository, "findStory" | "findVersionContent">;
  episodes: Pick<EpisodeRepository, "findVersionContent"> & EpisodeScriptReads;
  /** The looks saved in the story's character profiles (media_characters, through the media repository). */
  listSavedLooks: (userId: string, storyId: string) => Promise<SavedLook[]>;
  /**
   * The media gate: null when the media section is available to the user
   * (getMediaService().getAvailability — media_access keeps its one reader,
   * the media service), else why not. Never throws in production.
   */
  mediaGate: (userId: string) => Promise<VisualBibleGateRefusal | null>;
  deductCredits: typeof deductCredits;
  refundCredits: typeof refundCredits;
  /** Per-user AI limits (lib/ai/quota.ts in production; shared with the text tools). */
  quota: AIQuota;
  now: () => Date;
};

const OPERATION_CONFIG: Record<
  VisualBibleRunKind,
  { name: "draftCastLooks" | "redraftCharacterLook"; config: AIOperationConfig }
> = {
  cast_looks: { name: "draftCastLooks", config: AI_OPERATIONS.draftCastLooks },
  character_look: { name: "redraftCharacterLook", config: AI_OPERATIONS.redraftCharacterLook },
};

const LEDGER_DESCRIPTION: Record<VisualBibleRunKind, string> = {
  cast_looks: "Cast looks draft",
  character_look: "Character look redraft",
};

const creditReference = (runId: string) => `visual_bible:${runId}`;

/** What one run reads: the scripts its digest uses, and the versions it pins for them. */
type LoadedScripts = { scripts: DigestScript[]; pins: PinnedEpisodeVersion[] };

/** What one run asks the model for. */
type LookPlan = {
  cast: CastMember[];
  prompt: string;
  schema: z.ZodType;
  validate: (output: unknown) => z.ZodSafeParseResult<CastLooksAnswer>;
};

export function createVisualBibleService(deps: VisualBibleServiceDeps) {
  const { repo } = deps;
  const { refund, settleFailure, settleSaveFailure } = createSettlement({
    store: repo,
    refundCredits: deps.refundCredits,
    reference: creditReference,
    description: "Refund: visual bible draft did not complete",
    idKey: "visual_bible_run_id",
    logKey: "runId",
    logPrefix: "visual_bible",
    now: deps.now,
    chargeSettledAfterMs: VISUAL_BIBLE_STALE_AFTER_MS,
    quota: deps.quota,
  });

  /** Undoes a claim that never started (nothing was charged). */
  async function deleteUnstarted(runId: string): Promise<void> {
    await repo.deleteUnstarted(runId).catch((error: unknown) => {
      logger.error("visual_bible.delete_unstarted_failed", { runId, error });
    });
  }

  /** The outcome of an earlier submission of this request (nothing is charged again), if there is one. */
  async function replayed(userId: string, requestId: string): Promise<DraftLooksOutcome | null> {
    const previous = await repo.findByRequest(userId, requestId);
    if (!previous) return null;
    logger.info("visual_bible.replayed", { runId: previous.id, status: previous.status });
    return {
      runId: previous.id,
      storyId: previous.story_id,
      kind: previous.kind,
      status: previous.status,
      replayed: true,
      skippedCount: null,
    };
  }

  /** The story's current bible (and outline), validated; null when it has none that can be read. */
  async function loadContent(userId: string, storyId: string, versionId: string): Promise<StoryContent | null> {
    const stored = await deps.stories.findVersionContent(userId, storyId, versionId);
    if (stored === null) return null;
    const parsed = parseStoryContent(stored);
    if (parsed.success) return parsed.data;
    logger.error("visual_bible.story_content_invalid", { storyId, versionId });
    return null;
  }

  /**
   * The episode scripts of the current outline a draft reads: for each of
   * its episodes with a script, the generated version the current version
   * derives from (an edit reads its generated ancestor's scenes, as shots
   * do), validated. An episode whose chain can't be resolved or whose
   * stored script doesn't validate is left out (logged); the digest caps
   * and orders the rest, and exactly those are pinned.
   */
  async function loadScripts(userId: string, storyId: string, content: StoryContent): Promise<LoadedScripts> {
    const numbers = new Set((content.outline?.episodes ?? []).map((episode) => episode.number));
    if (numbers.size === 0) return { scripts: [], pins: [] };
    const episodes = (await deps.episodes.listStoryEpisodes(userId, storyId)).filter(
      (episode): episode is EpisodeRecord & { current_version_id: string } =>
        numbers.has(episode.episode_number) && episode.current_version_id !== null,
    );

    const loaded = await Promise.all(
      episodes.map(async (episode) => {
        const chain = await deps.episodes.listVersionLinks(userId, episode.id);
        const pinned = pinnedGeneratedVersion(episode.current_version_id, chain);
        if (!pinned) {
          logger.warn("visual_bible.script_unresolved", { storyId, episodeId: episode.id, versionId: episode.current_version_id });
          return null;
        }
        const stored = await deps.episodes.findVersionContent(userId, episode.id, pinned.id);
        const parsed = parseStoredEpisodeScript(stored?.content);
        if (!parsed.success) {
          logger.error("visual_bible.script_invalid", { storyId, episodeId: episode.id, versionId: pinned.id });
          return null;
        }
        return { episodeNumber: episode.episode_number, episodeId: episode.id, episodeVersionId: pinned.id, script: parsed.data };
      }),
    );

    const selected = selectDigestScripts(loaded.filter((entry) => entry !== null));
    return {
      scripts: selected.map(({ episodeNumber, script }) => ({ episodeNumber, script })),
      pins: selected.map(({ episodeNumber, episodeId, episodeVersionId }) => ({ episodeNumber, episodeId, episodeVersionId })),
    };
  }

  /** The cast the run drafts and its prompt (nothing is charged yet). */
  function plan(request: DraftLooksRequest, content: StoryContent, scripts: DigestScript[], savedLooks: SavedLook[]): LookPlan {
    const { bible } = content;
    if (request.kind === "cast_looks") {
      const cast = castForRun(bible, null) ?? [];
      return {
        cast,
        prompt: buildCastLooksPrompt({ bible, scripts, savedLooks }),
        schema: PROVIDER_SCHEMAS.draftCastLooks,
        validate: (output) => parseCastLooks(output, cast.length),
      };
    }
    const target = request.characterName === null ? null : castForRun(bible, request.characterName);
    if (!target || request.characterName === null) throw new VisualBibleError("CHARACTER_NOT_IN_STORY");
    return {
      cast: target,
      prompt: buildCharacterLookPrompt({
        bible,
        scripts,
        savedLooks,
        // The bible's own spelling (the request is only matched by name key).
        target: target[0].name,
        direction: request.direction,
      }),
      schema: PROVIDER_SCHEMAS.redraftCharacterLook,
      validate: parseCharacterLook,
    };
  }

  /**
   * Fails and refunds this user's interrupted runs, and retries refunds that
   * didn't go through. Safe to call any time (idempotent).
   */
  async function settleUnfinished(userId: string): Promise<void> {
    const staleBefore = new Date(deps.now().getTime() - VISUAL_BIBLE_STALE_AFTER_MS);
    let rows;
    try {
      rows = await repo.findUnsettled(userId, staleBefore);
    } catch (error) {
      logger.error("visual_bible.settle_lookup_failed", { userId, error });
      return;
    }
    for (const row of rows) {
      if (row.status === "processing") await settleFailure(userId, row.id, "INTERRUPTED", row.created_at);
      else await refund(userId, row.id, row.error_code ?? "unknown", "settle_refund_failed", row.created_at);
    }
  }

  async function generate(request: DraftLooksRequest): Promise<DraftLooksOutcome> {
    const provider = deps.provider();
    if (!provider) throw new VisualBibleError("GENERATOR_UNAVAILABLE");

    await settleUnfinished(request.userId);

    // The same submission again (double click, retry, refresh): no second charge, and never refused.
    const replay = await replayed(request.userId, request.requestId);
    if (replay) return replay;

    // Drafted only where the media section is shown (invite-only): the server enforces what the page hides.
    const gate = await deps.mediaGate(request.userId);
    if (gate) throw new VisualBibleError(gate);

    const story = await deps.stories.findStory(request.userId, request.storyId);
    if (!story) throw new VisualBibleError("STORY_NOT_FOUND");
    // A stale page (another tab generated or restored meanwhile) must not draft from a bible the user didn't see.
    if (story.current_version_id !== request.baseStoryVersionId) throw new VisualBibleError("STORY_CHANGED");
    // The current version (the one the page showed): the bible the run reads, pinned with it.
    const storyVersionId = request.baseStoryVersionId;
    const content = await loadContent(request.userId, story.id, storyVersionId);
    if (!content) throw new VisualBibleError("NOT_READY");

    const [{ scripts, pins }, savedLooks] = await Promise.all([
      loadScripts(request.userId, story.id, content),
      deps.listSavedLooks(request.userId, story.id),
    ]);
    const look = plan(request, content, scripts, savedLooks);
    const { name, config } = OPERATION_CONFIG[request.kind];
    const cost = visualBibleOperationCost(request.kind);
    const targetNameKey = request.kind === "character_look" ? look.cast[0].nameKey : null;

    const refusal = await deps.quota.admit(request.userId);
    if (refusal) {
      // A twin of this submission (another tab, a network retry) may have been
      // claimed since the check above — and counted by admit(): replay it.
      const twin = await replayed(request.userId, request.requestId);
      if (twin) return twin;
      throw new VisualBibleError(refusal);
    }

    const claimed = await repo.claimRun({
      userId: request.userId,
      storyId: story.id,
      requestId: request.requestId,
      kind: request.kind,
      targetNameKey,
      storyVersionId,
      episodeVersions: pins,
      direction: request.kind === "character_look" ? request.direction : null,
      creditsCharged: cost,
      provider: provider.name,
      model: provider.model,
      promptVersion: config.promptVersion,
      schemaVersion: config.schemaVersion,
    });

    if (claimed === VISUAL_BIBLE_BUSY || !claimed) {
      // The same submission claimed concurrently (it may have hit either unique key): replay it.
      const existing = await replayed(request.userId, request.requestId);
      if (existing) return existing;
      throw new VisualBibleError(claimed === VISUAL_BIBLE_BUSY ? "GENERATION_IN_PROGRESS" : "GENERATION_FAILED");
    }

    // The base check ran before the claim; a generation or restore that landed
    // in between would slip past it: check again and undo the (uncharged) claim.
    const latest = await deps.stories.findStory(request.userId, story.id);
    if ((latest?.current_version_id ?? null) !== request.baseStoryVersionId) {
      await deleteUnstarted(claimed.id);
      throw new VisualBibleError("STORY_CHANGED");
    }
    // Concurrent requests may all have passed admit(); counted with this claim, the limit holds.
    const overLimit = await deps.quota.confirm(request.userId);
    if (overLimit) {
      await deleteUnstarted(claimed.id);
      throw new VisualBibleError(overLimit);
    }

    const runId = claimed.id;
    const claimedAt = claimed.created_at;
    try {
      await deps.deductCredits({
        userId: request.userId,
        amount: cost,
        referenceId: creditReference(runId),
        type: "generation",
        description: LEDGER_DESCRIPTION[request.kind],
        metadata: { story_id: story.id, visual_bible_run_id: runId, operation: request.kind },
      });
    } catch (error) {
      if (isCreditError(error) && error.code === "INSUFFICIENT_CREDITS") {
        await deleteUnstarted(runId);
        throw new VisualBibleError("INSUFFICIENT_CREDITS");
      }
      logger.error("visual_bible.charge_failed", { runId, error });
      await settleFailure(request.userId, runId, "CREDITS_FAILED" satisfies VisualBibleFailureCode, claimedAt);
      throw new VisualBibleError("GENERATION_FAILED", { cause: error });
    }

    const startedAt = deps.now().getTime();
    let generated: Awaited<ReturnType<typeof generateValidated<CastLooksAnswer>>>;
    try {
      generated = await generateValidated({
        provider,
        operation: name,
        config,
        system: VISUAL_BIBLE_SYSTEM_PROMPT,
        prompt: look.prompt,
        schema: look.schema,
        validate: look.validate,
        now: deps.now,
        logPrefix: "visual_bible",
        logContext: { runId, userId: request.userId },
      });
    } catch (error) {
      const code: VisualBibleFailureCode = isAIError(error) ? error.code : "INTERNAL";
      if (!isAIError(error)) logger.error("visual_bible.generate_crashed", { runId, error });
      const usage = isAIError(error) ? error.usage : undefined;
      const details = isAIError(error) ? error.details : undefined;
      await settleFailure(request.userId, runId, code, claimedAt, deps.now().getTime() - startedAt, usage, details);
      throw new VisualBibleError(
        code === "RATE_LIMITED" || code === "UNAVAILABLE" ? "GENERATOR_BUSY" : code === "REFUSED" ? "REFUSED" : "GENERATION_FAILED",
        { cause: error },
      );
    }

    const latencyMs = deps.now().getTime() - startedAt;
    const answer = generated.output;
    // No look at all (only characters the story makes minors): the user isn't charged for nothing.
    // A content outcome of this request: one answer, not retried, counted toward the failure budget.
    if (answer.characters.length === 0) {
      logger.warn("visual_bible.nothing_drafted", { runId, kind: request.kind, skipped: answer.skipped.length });
      await settleFailure(request.userId, runId, "REFUSED" satisfies VisualBibleFailureCode, claimedAt, latencyMs, generated.usage);
      throw new VisualBibleError("REFUSED");
    }

    // Numbers back to bible names (the model never wrote one), checked as the page will read it.
    const result = toVisualBibleResult(answer, look.cast);
    if (!parseVisualBibleResult(result, request.kind).success) {
      logger.error("visual_bible.result_invalid", { runId, kind: request.kind });
      await settleFailure(request.userId, runId, "INTERNAL" satisfies VisualBibleFailureCode, claimedAt, latencyMs, generated.usage);
      throw new VisualBibleError("GENERATION_FAILED");
    }

    let saved = false;
    let saveError: unknown = null;
    try {
      saved = await repo.markCompleted(runId, {
        result: result as unknown as Json,
        model: generated.model,
        inputTokens: generated.usage.inputTokens,
        outputTokens: generated.usage.outputTokens,
        latencyMs,
      });
    } catch (error) {
      saveError = error;
      logger.error("visual_bible.save_failed", { runId, error });
    }
    const outcome: DraftLooksOutcome = {
      runId,
      storyId: story.id,
      kind: request.kind,
      status: "completed",
      replayed: false,
      skippedCount: result.skipped.length,
    };
    if (!saved) {
      // The user didn't get a result, so they don't pay for it — unless the
      // save did go through and only its response was lost. Counted toward
      // the failure budget when the database refused the content itself.
      const settled = await settleSaveFailure(request.userId, runId, saveError, claimedAt, latencyMs, generated.usage);
      if (!settled) {
        const row = await repo.findById(request.userId, runId).catch(() => null);
        if (row?.status === "completed") return outcome;
      }
      throw new VisualBibleError("SAVE_FAILED");
    }

    logger.info("visual_bible.completed", {
      runId,
      storyId: story.id,
      userId: request.userId,
      kind: request.kind,
      provider: provider.name,
      model: generated.model,
      credits: cost,
      characters: result.characters.length,
      skipped: result.skipped.length,
      episodes: pins.length,
      inputTokens: generated.usage.inputTokens,
      outputTokens: generated.usage.outputTokens,
      latencyMs,
    });
    return outcome;
  }

  return { generate, settleUnfinished };
}

export type VisualBibleService = ReturnType<typeof createVisualBibleService>;

let defaultService: VisualBibleService | null = null;

/**
 * The production visual bible service: configured AI provider, service-role
 * DB (handed to the visual-bible, story, episode and media repositories),
 * the media gate, credit service and the shared AI quota.
 */
export function getVisualBibleService(): VisualBibleService {
  if (!defaultService) {
    const admin = createAdminClient();
    const media = createMediaRepository(admin);
    defaultService = createVisualBibleService({
      provider: getAIProvider,
      repo: createVisualBibleRepository(admin),
      stories: createStoryRepository(admin),
      episodes: createEpisodeRepository(admin),
      listSavedLooks: async (userId, storyId) =>
        (await media.listCharacters(userId, storyId)).map((row) => ({
          nameKey: row.name_key,
          displayName: row.display_name,
          appearance: row.appearance,
          wardrobe: row.wardrobe,
          consistentTraits: row.consistent_traits,
        })),
      mediaGate: async (userId) => {
        const availability = await getMediaService().getAvailability(userId);
        if (availability.available) return null;
        return availability.reason === "no_access" ? "NO_MEDIA_ACCESS" : "MEDIA_UNAVAILABLE";
      },
      deductCredits,
      refundCredits,
      quota: getAIQuota(),
      now: () => new Date(),
    });
  }
  return defaultService;
}
