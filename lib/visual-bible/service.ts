import "server-only";

import type { z } from "zod";

import { getAIProvider } from "@/lib/ai";
import { isAIError } from "@/lib/ai/errors";
import { AI_OPERATIONS, type AIOperationConfig } from "@/lib/ai/operations";
import { createSettlement, generateValidated, type AIQuota } from "@/lib/ai/paid-operation";
import {
  VISUAL_BIBLE_LOCATIONS_SYSTEM_PROMPT,
  VISUAL_BIBLE_SYSTEM_PROMPT,
  buildCastLooksPrompt,
  buildCharacterLookPrompt,
  buildLocationsRequest,
} from "@/lib/ai/prompts/visual-bible";
import type { AIProvider } from "@/lib/ai/provider";
import { getAIQuota } from "@/lib/ai/quota";
import { parseStoredEpisodeScript, type Scene } from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { parseStoryContent, type StoryBible, type StoryContent } from "@/lib/ai/schemas/story";
import {
  lookNameKey,
  parseCastLooks,
  parseCharacterLook,
  parseLocationExtraction,
  parseVisualBibleResult,
  toVisualBibleResult,
  type CastLooksAnswer,
  type LocationExtraction,
} from "@/lib/ai/schemas/visual-bible";
import { visualBibleOperationCost } from "@/lib/config/credits";
import { VISUAL_BIBLE_LOCATION_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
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
  loadLocationInputs,
  loadLocationScripts,
  storedScenes,
  type LocationScript,
  type LocationStateReads,
} from "@/lib/visual-bible/location-state";
import {
  isUnmappedScene,
  locationSceneStatuses,
  normalizeLocation,
  planLocationCarry,
  planLocationExtraction,
} from "@/lib/visual-bible/locations";
import { readLookWords, type LookRunQueries } from "@/lib/visual-bible/look-words";
import { bibleMakesMinor, bibleMinors, lookSuggestsMinor } from "@/lib/visual-bible/minors";
import {
  VISUAL_BIBLE_BUSY,
  createLocationRepository,
  createLookRunQueries,
  createVisualBibleRepository,
  type LocationRepository,
  type LocationRow,
  type PinnedEpisodeVersion,
  type VisualBibleRepository,
} from "@/lib/visual-bible/repository";
import type { EpisodeLocationInput } from "@/lib/visual-bible/locations";
import type { LocationExtractionSummary, LookRunKind, VisualBibleRunKind } from "@/lib/visual-bible/types";
import type { Json } from "@/types/database";

/**
 * Visual bible service (review item R-15; phase 1: character looks, phase 2:
 * locations) — runs one paid text generation safely, step for step like the
 * Story Generator (lib/stories/service.ts), with the shared building blocks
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
 * A redraft of a character whose latest word is a skip read on the current
 * story version (the story makes them a minor) is refused before anything
 * is claimed (CHARACTER_SKIPPED_MINOR; the rule the page shows:
 * lib/visual-bible/look-words.ts).
 *
 * Phase 2 — locations (extractLocations, run kind "locations"): the same
 * flow, reading the scenes of the current scripts that no mapping covers
 * (lib/visual-bible/location-state.ts, the statuses of
 * lib/visual-bible/locations.ts) after the free carry-over has kept what it
 * can, and storing the validated answer — new locations and the scenes'
 * mappings — in one transaction that also completes the run
 * (media_apply_location_extraction): a saved location's text is never
 * changed, and a mapping written meanwhile (by hand or by carry-over) wins.
 * The free location edits (add, save, move a scene, merge, remove) pass the
 * same media gate and compare-and-swap on the revision the page showed.
 *
 * Interrupted runs and pending refunds are settled by settleUnfinished().
 */

export type DraftLooksRequest = {
  userId: string;
  storyId: string;
  requestId: string;
  kind: LookRunKind;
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

/** Extracting the story's locations (paid, run kind "locations"; R-15 phase 2). */
export type ExtractLocationsRequest = {
  userId: string;
  storyId: string;
  requestId: string;
  /**
   * The story version the page showed. If the story's current version is
   * another one now, nothing is extracted or charged (STORY_CHANGED).
   */
  baseStoryVersionId: string;
};

export type ExtractLocationsOutcome = {
  runId: string;
  storyId: string;
  status: "processing" | "completed" | "failed";
  /** True when this request had already been submitted (nothing was charged again). */
  replayed: boolean;
  /** What the completed run did; null when not known (a replay, or a run of another kind under this request id). */
  summary: LocationExtractionSummary | null;
};

/** A location's own text, as the user saves it (validated: lib/validation/visual-bible.ts). */
export type LocationFields = { name: string; description: string; dayNotes: string; nightNotes: string };

export type CreateLocationRequest = { userId: string; storyId: string } & LocationFields;

export type UpdateLocationRequest = {
  userId: string;
  storyId: string;
  locationId: string;
  /** The revision the page showed (compare-and-swap; stale → LOCATION_CHANGED). */
  shownRevision: number;
} & LocationFields;

export type MoveSceneRequest = {
  userId: string;
  storyId: string;
  episodeId: string;
  /** The episode's current generated script version, as the page showed it (else SCRIPT_CHANGED). */
  episodeVersionId: string;
  sceneNumber: number;
  /** The location, or null for "No location". */
  locationId: string | null;
};

export type MergeLocationsRequest = {
  userId: string;
  storyId: string;
  /** The location merged away (removed), at the revision the page showed. */
  sourceId: string;
  sourceRevision: number;
  /** The location kept (its text doesn't change). */
  targetId: string;
};

export type RemoveLocationRequest = { userId: string; storyId: string; locationId: string; shownRevision: number };

/** What a free location edit did: `changed` is false when it changed nothing (the same text saved, a scene already there). */
export type LocationEditOutcome = { changed: boolean };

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
  /** Locations and scene mappings (phase 2; the service-role repository). */
  locations: LocationRepository;
  /** The look rule's queries over one user's runs of one story (lib/visual-bible/look-words.ts): the redraft's minor check. */
  lookRuns: (userId: string, storyId: string) => LookRunQueries;
};

const OPERATION_CONFIG: Record<
  VisualBibleRunKind,
  { name: "draftCastLooks" | "redraftCharacterLook" | "extractLocations"; config: AIOperationConfig }
> = {
  cast_looks: { name: "draftCastLooks", config: AI_OPERATIONS.draftCastLooks },
  character_look: { name: "redraftCharacterLook", config: AI_OPERATIONS.redraftCharacterLook },
  locations: { name: "extractLocations", config: AI_OPERATIONS.extractLocations },
};

/** The ledger's description of each kind's charge (the credit history shows it; components/credits/entry-labels.ts labels it). */
const LEDGER_DESCRIPTION: Record<VisualBibleRunKind, string> = {
  cast_looks: "Cast looks draft",
  character_look: "Character look redraft",
  locations: "Location extraction",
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

/**
 * The minors backstop on an answer (lib/visual-bible/minors.ts; content rule
 * D-22): a character the bible makes a minor is skipped whatever the model
 * drafted, and a look that reads as a minor redrawn as an adult (an age
 * range under 20, teen words, school clothes) is dropped — no suggestion, no
 * skip (a false positive must not block a redraft). Logged as counts only.
 */
export function guardMinors(
  answer: CastLooksAnswer,
  cast: readonly CastMember[],
  bible: StoryBible,
  context: Record<string, unknown>,
): CastLooksAnswer {
  const byNumber = new Map(cast.map((member) => [member.number, member]));
  const skipped = new Set(answer.skipped);
  const characters: CastLooksAnswer["characters"] = [];
  let forced = 0;
  let dropped = 0;
  for (const look of answer.characters) {
    const member = byNumber.get(look.number);
    if (member && bibleMakesMinor(bible, member.character)) {
      skipped.add(look.number);
      forced += 1;
    } else if (lookSuggestsMinor(look)) {
      dropped += 1;
    } else {
      characters.push(look);
    }
  }
  if (forced > 0 || dropped > 0) logger.warn("visual_bible.minor_guard", { ...context, forced, dropped });
  return { characters, skipped: [...skipped] };
}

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

  /**
   * A redraft of a character whose latest word is a skip read on the current
   * story version — the story makes them a minor — is refused before
   * anything is claimed (decision S-9, review item V-4): the rule the story
   * page shows (lib/visual-bible/look-words.ts), so a redraft completed after
   * the skip clears it and a skip read on an earlier story version doesn't
   * refuse (the story may have changed).
   */
  async function refuseSkippedMinor(userId: string, storyId: string, storyVersionId: string, target: CastMember, bible: StoryBible): Promise<void> {
    // The bible itself says so (lib/visual-bible/minors.ts): refused whatever the runs say.
    const reason = bibleMakesMinor(bible, target.character);
    if (reason) {
      logger.info("visual_bible.redraft_refused_minor", { userId, storyId, reason });
      throw new VisualBibleError("CHARACTER_SKIPPED_MINOR");
    }
    const nameKey = target.nameKey;
    const words = await readLookWords(deps.lookRuns(userId, storyId), storyVersionId, { userId, storyId }, bibleMinors(bible, lookNameKey));
    const skip = Object.hasOwn(words.skipped, nameKey) ? words.skipped[nameKey] : null;
    if (skip?.fromCurrentStoryVersion) {
      logger.info("visual_bible.redraft_refused_minor", { userId, storyId, runId: skip.runId });
      throw new VisualBibleError("CHARACTER_SKIPPED_MINOR");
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
    if (request.kind === "character_look") await refuseSkippedMinor(request.userId, story.id, storyVersionId, look.cast[0], content.bible);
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
    // The minors backstop: what the bible makes a minor is skipped, a minor redrawn as an adult dropped.
    const answer = guardMinors(generated.output, look.cast, content.bible, { runId, kind: request.kind });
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

  // ---------------------------------------------------------------- locations (phase 2)

  /** The location reads (lib/visual-bible/location-state.ts) over the service-role repositories, for one user's story. */
  function locationReads(userId: string, storyId: string): LocationStateReads {
    return {
      listEpisodes: async () =>
        (await deps.episodes.listStoryEpisodes(userId, storyId)).map((episode) => ({
          id: episode.id,
          episodeNumber: episode.episode_number,
          currentVersionId: episode.current_version_id,
        })),
      listVersionLinks: (episodeId) => deps.episodes.listVersionLinks(userId, episodeId),
      findVersionContent: async (episodeId, versionId) => (await deps.episodes.findVersionContent(userId, episodeId, versionId))?.content ?? null,
      listSceneRows: (versionIds) => deps.locations.listSceneRows(userId, versionIds),
    };
  }

  /** The episodes of the story version's outline. */
  const outlineNumbers = (content: StoryContent) => (content.outline?.episodes ?? []).map((episode) => episode.number);

  /**
   * Carry-over (PO decision V-2, S-10/S-11): inserts the mappings the
   * episodes' current scripts keep from their previous mapped script (same
   * scene number, location text once normalized and time of day), ignoring
   * any scene mapped meanwhile. Free, no AI. Returns how many it planned (the
   * statuses changed when > 0) and inserted; throws when the insert fails.
   */
  async function carryOver(userId: string, storyId: string, inputs: readonly EpisodeLocationInput[]) {
    const rows = inputs.flatMap((input) =>
      planLocationCarry(input.earlier, input.current).map((row) => ({ ...row, episodeId: input.episodeId })),
    );
    if (rows.length === 0) return { planned: 0, inserted: 0 };
    const inserted = await deps.locations.insertCarriedScenes({ userId, storyId, rows });
    if (inserted > 0) logger.info("visual_bible.locations_carried", { userId, storyId, count: inserted });
    return { planned: rows.length, inserted };
  }

  /**
   * The free carry-over for the story page (S-10): run where the media
   * section is shown, next to the settle steps, before the page reads the
   * locations. Idempotent; never throws (logged visual_bible.carry_failed);
   * returns the number of mappings carried (0 when nothing could be).
   */
  async function carryLocationScenes(userId: string, storyId: string): Promise<number> {
    try {
      if (await deps.mediaGate(userId)) return 0;
      const story = await deps.stories.findStory(userId, storyId);
      if (!story?.current_version_id) return 0;
      const content = await loadContent(userId, story.id, story.current_version_id);
      if (!content) return 0;
      const reads = locationReads(userId, story.id);
      const scripts = await loadLocationScripts(reads, outlineNumbers(content), { userId, storyId });
      if (scripts.length === 0) return 0;
      return (await carryOver(userId, story.id, await loadLocationInputs(reads, scripts))).inserted;
    } catch (error) {
      logger.error("visual_bible.carry_failed", { userId, storyId, error });
      return 0;
    }
  }

  /** The outcome of an earlier submission of this request, answered as an extraction's (nothing is charged again). */
  async function replayedExtraction(userId: string, requestId: string): Promise<ExtractLocationsOutcome | null> {
    const previous = await replayed(userId, requestId);
    if (!previous) return null;
    return { runId: previous.runId, storyId: previous.storyId, status: previous.status, replayed: true, summary: null };
  }

  /**
   * What an extraction reads and asks: the unmapped scenes of the current
   * scripts (after the carry-over), the saved locations with the script
   * spellings mapped to them, and the request built from them (nothing is
   * charged yet). Refuses NOTHING_TO_EXTRACT / LOCATION_LIMIT.
   */
  async function planExtraction(userId: string, storyId: string, content: StoryContent, scripts: readonly LocationScript[]) {
    const reads = locationReads(userId, storyId);
    let inputs = await loadLocationInputs(reads, scripts);
    // The free carry-over first: a scene it keeps isn't sent (or charged for). If it fails, the
    // extraction maps those scenes itself — correct, just not free.
    try {
      if ((await carryOver(userId, storyId, inputs)).planned > 0) inputs = await loadLocationInputs(reads, scripts);
    } catch (error) {
      logger.error("visual_bible.carry_failed", { userId, storyId, error });
    }

    const unmapped = locationSceneStatuses(inputs).filter(isUnmappedScene);
    if (unmapped.length === 0) throw new VisualBibleError("NOTHING_TO_EXTRACT");
    const saved = await deps.locations.listLocations(userId, storyId);
    if (saved.length >= VISUAL_BIBLE_LOCATION_LIMITS.perStory) throw new VisualBibleError("LOCATION_LIMIT");

    // Each unmapped scene as its validated script has it (the digest's snippets and spellings).
    const scriptOf = new Map(scripts.map((script) => [script.episodeVersionId, script]));
    const scenes = unmapped.flatMap((scene) => {
      const parsed: Scene | undefined = scriptOf.get(scene.episodeVersionId)?.script.scenes.find((entry) => entry.number === scene.sceneNumber);
      return parsed
        ? [{ episodeNumber: scene.episodeNumber, scene: parsed, episodeId: scene.episodeId, episodeVersionId: scene.episodeVersionId }]
        : [];
    });
    if (scenes.length === 0) throw new VisualBibleError("NOTHING_TO_EXTRACT");

    // A saved location's aliases: the script spellings of the current scripts' scenes mapped to it.
    const aliases = new Map<string, string[]>();
    for (const input of inputs) {
      for (const row of input.current.rows) {
        if (row.locationId !== null) aliases.set(row.locationId, [...(aliases.get(row.locationId) ?? []), row.sourceLocation]);
      }
    }
    const request = buildLocationsRequest({
      bible: content.bible,
      scenes,
      existing: saved.map((location) => ({
        id: location.id,
        name: location.name,
        description: location.description,
        aliases: aliases.get(location.id) ?? [],
      })),
    });
    return { request, unmapped: scenes.length };
  }

  /**
   * Extracts the story's locations (paid; decision S-5…S-7): the scenes of
   * the current scripts no mapping covers are grouped by their location
   * text, merged into the saved locations or new ones, and mapped. Refused
   * before anything is claimed or charged when there's nothing to map
   * (NOTHING_TO_EXTRACT), no script to read (NO_SCRIPTS) or no room for a new
   * location (LOCATION_LIMIT). The cost is fixed.
   */
  async function extractLocations(request: ExtractLocationsRequest): Promise<ExtractLocationsOutcome> {
    const provider = deps.provider();
    if (!provider) throw new VisualBibleError("GENERATOR_UNAVAILABLE");

    await settleUnfinished(request.userId);

    // The same submission again (double click, retry, refresh): no second charge, and never refused.
    const replay = await replayedExtraction(request.userId, request.requestId);
    if (replay) return replay;

    // Extracted only where the media section is shown (invite-only): the server enforces what the page hides.
    const gate = await deps.mediaGate(request.userId);
    if (gate) throw new VisualBibleError(gate);

    const story = await deps.stories.findStory(request.userId, request.storyId);
    if (!story) throw new VisualBibleError("STORY_NOT_FOUND");
    // A stale page (another tab generated or restored meanwhile) must not extract from an outline the user didn't see.
    if (story.current_version_id !== request.baseStoryVersionId) throw new VisualBibleError("STORY_CHANGED");
    const storyVersionId = request.baseStoryVersionId;
    const content = await loadContent(request.userId, story.id, storyVersionId);
    if (!content) throw new VisualBibleError("NOT_READY");

    // The episodes of the current outline with a script: each one's current generated version (S-7).
    const context = { userId: request.userId, storyId: story.id };
    const scripts = await loadLocationScripts(locationReads(request.userId, story.id), outlineNumbers(content), context);
    if (scripts.length === 0) throw new VisualBibleError("NO_SCRIPTS");

    const { request: ask, unmapped } = await planExtraction(request.userId, story.id, content, scripts);
    // The run pins the script versions it read (a newer script after the claim shows as based on an earlier one).
    const pins: PinnedEpisodeVersion[] = scripts.map(({ episodeNumber, episodeId, episodeVersionId }) => ({
      episodeNumber,
      episodeId,
      episodeVersionId,
    }));
    const { name, config } = OPERATION_CONFIG.locations;
    const cost = visualBibleOperationCost("locations");

    const refusal = await deps.quota.admit(request.userId);
    if (refusal) {
      // A twin of this submission may have been claimed since the check above — and counted by admit(): replay it.
      const twin = await replayedExtraction(request.userId, request.requestId);
      if (twin) return twin;
      throw new VisualBibleError(refusal);
    }

    const claimed = await repo.claimRun({
      userId: request.userId,
      storyId: story.id,
      requestId: request.requestId,
      kind: "locations",
      targetNameKey: null,
      storyVersionId,
      episodeVersions: pins,
      direction: null,
      creditsCharged: cost,
      provider: provider.name,
      model: provider.model,
      promptVersion: config.promptVersion,
      schemaVersion: config.schemaVersion,
    });

    if (claimed === VISUAL_BIBLE_BUSY || !claimed) {
      // The same submission claimed concurrently (it may have hit either unique key): replay it.
      const existing = await replayedExtraction(request.userId, request.requestId);
      if (existing) return existing;
      throw new VisualBibleError(claimed === VISUAL_BIBLE_BUSY ? "GENERATION_IN_PROGRESS" : "GENERATION_FAILED");
    }

    // A generation or restore that landed between the base check and the claim: undo the (uncharged) claim.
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
        description: LEDGER_DESCRIPTION.locations,
        metadata: { story_id: story.id, visual_bible_run_id: runId, operation: "locations" },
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
    let generated: Awaited<ReturnType<typeof generateValidated<LocationExtraction>>>;
    try {
      generated = await generateValidated({
        provider,
        operation: name,
        config,
        system: VISUAL_BIBLE_LOCATIONS_SYSTEM_PROMPT,
        prompt: ask.prompt,
        schema: PROVIDER_SCHEMAS.extractLocations,
        validate: (output) => parseLocationExtraction(output, ask.options),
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
    // Numbers back to the server's scenes and location ids (the model never named one).
    const plan = planLocationExtraction(generated.output, ask.groups, ask.existing);

    let applied: Awaited<ReturnType<LocationRepository["applyExtraction"]>> | null = null;
    let saveError: unknown = null;
    try {
      applied = await deps.locations.applyExtraction({
        userId: request.userId,
        runId,
        newLocations: plan.newLocations,
        scenes: plan.assignments.map(({ scene, target }) => ({
          episodeVersionId: scene.episodeVersionId,
          sceneNumber: scene.scene.number,
          ...(target.kind === "existing" ? { locationId: target.locationId } : { newLocationIndex: target.index }),
        })),
        unplacedScenes: plan.unplaced.length,
        model: generated.model,
        inputTokens: generated.usage.inputTokens,
        outputTokens: generated.usage.outputTokens,
        latencyMs,
      });
    } catch (error) {
      saveError = error;
      logger.error("visual_bible.save_failed", { runId, error });
    }
    const outcome: ExtractLocationsOutcome = { runId, storyId: story.id, status: "completed", replayed: false, summary: null };
    if (applied === null || applied === "settled") {
      // The user didn't get a result, so they don't pay for it — unless the
      // apply did go through and only its response was lost. Counted toward
      // the failure budget only when the database refused the content itself.
      const settled = await settleSaveFailure(request.userId, runId, saveError, claimedAt, latencyMs, generated.usage);
      if (!settled) {
        const row = await repo.findById(request.userId, runId).catch(() => null);
        if (row?.status === "completed") return outcome;
      }
      throw new VisualBibleError("SAVE_FAILED");
    }

    // The stored result, checked as the page will read it (the database built it).
    const result = parseVisualBibleResult(applied.result, "locations");
    if (!result.success) logger.error("visual_bible.result_invalid", { runId, kind: "locations" });
    const summary: LocationExtractionSummary | null = result.success
      ? {
          newLocations: result.data.newLocations.length,
          mappedScenes: result.data.mappedScenes,
          unplacedScenes: result.data.unplacedScenes,
          keptScenes: result.data.keptScenes,
        }
      : null;

    logger.info("visual_bible.completed", {
      runId,
      storyId: story.id,
      userId: request.userId,
      kind: "locations",
      provider: provider.name,
      model: generated.model,
      credits: cost,
      scenes: unmapped,
      groups: ask.groups.length,
      existingLocations: ask.existing.length,
      ...(summary ?? {}),
      episodes: pins.length,
      inputTokens: generated.usage.inputTokens,
      outputTokens: generated.usage.outputTokens,
      latencyMs,
    });
    return { ...outcome, summary };
  }

  // ---------------------------------------------------------------- free location edits

  /** The media gate of every free location edit (the page hides the section otherwise). */
  async function gateEdit(userId: string): Promise<void> {
    const gate = await deps.mediaGate(userId);
    if (gate) throw new VisualBibleError(gate);
  }

  /** The user's location of this story, or LOCATION_NOT_FOUND. */
  async function ownedLocation(userId: string, storyId: string, locationId: string): Promise<LocationRow> {
    const location = await deps.locations.findLocation(userId, locationId);
    if (!location || location.story_id !== storyId) throw new VisualBibleError("LOCATION_NOT_FOUND");
    return location;
  }

  /**
   * LOCATION_NAME_TAKEN when another of `locations` has this name once
   * normalized (normalizeLocation, the one normalization: an extraction
   * treats such names as one place). The database's unique name key is the
   * backstop.
   */
  function assertNameFree(locations: readonly LocationRow[], name: string, exceptId: string | null): void {
    const key = normalizeLocation(name);
    if (locations.some((location) => location.id !== exceptId && normalizeLocation(location.name) === key)) {
      throw new VisualBibleError("LOCATION_NAME_TAKEN");
    }
  }

  /**
   * Whether a location may be merged away or removed. Its mappings follow a
   * merge and go with a removal; its reference images (phase 3) and shots
   * (phase 4) don't: once a job of one exists (any status — its file, charge
   * and refund keep pointing at it) or a shot takes place there, the
   * location stays (LOCATION_IN_USE), and only its text can change. The
   * database's deferred keys decide a race with a start or a shot edit.
   */
  async function assertLocationRemovable(location: LocationRow): Promise<void> {
    if (await deps.locations.locationInUse(location.user_id, location.id)) throw new VisualBibleError("LOCATION_IN_USE");
  }

  /** Adds a location by hand (free; at most VISUAL_BIBLE_LOCATION_LIMITS.perStory; a name the story has → LOCATION_NAME_TAKEN). */
  async function createLocation(request: CreateLocationRequest): Promise<LocationEditOutcome> {
    await gateEdit(request.userId);
    const story = await deps.stories.findStory(request.userId, request.storyId);
    if (!story) throw new VisualBibleError("STORY_NOT_FOUND");
    const locations = await deps.locations.listLocations(request.userId, story.id);
    if (locations.length >= VISUAL_BIBLE_LOCATION_LIMITS.perStory) throw new VisualBibleError("LOCATION_LIMIT");
    assertNameFree(locations, request.name, null);

    const created = await deps.locations.insertLocation({
      userId: request.userId,
      storyId: story.id,
      name: request.name,
      description: request.description,
      dayNotes: request.dayNotes,
      nightNotes: request.nightNotes,
    });
    if (created === "name_taken") throw new VisualBibleError("LOCATION_NAME_TAKEN");
    if (created === "limit") throw new VisualBibleError("LOCATION_LIMIT");
    if (created === "story_missing") throw new VisualBibleError("STORY_NOT_FOUND");
    logger.info("visual_bible.location_created", { userId: request.userId, storyId: story.id, locationId: created.id });
    return { changed: true };
  }

  /** Saves a location's text if it is still at the revision the page showed (free; LOCATION_CHANGED otherwise). */
  async function updateLocation(request: UpdateLocationRequest): Promise<LocationEditOutcome> {
    await gateEdit(request.userId);
    const location = await ownedLocation(request.userId, request.storyId, request.locationId);
    if (location.revision !== request.shownRevision) throw new VisualBibleError("LOCATION_CHANGED");
    const unchanged =
      location.name === request.name &&
      location.description === request.description &&
      location.day_notes === request.dayNotes &&
      location.night_notes === request.nightNotes;
    if (unchanged) return { changed: false };
    if (location.name !== request.name) {
      assertNameFree(await deps.locations.listLocations(request.userId, location.story_id), request.name, location.id);
    }

    const saved = await deps.locations.updateLocation({
      userId: request.userId,
      id: location.id,
      shownRevision: request.shownRevision,
      name: request.name,
      description: request.description,
      dayNotes: request.dayNotes,
      nightNotes: request.nightNotes,
    });
    if (saved === "name_taken") throw new VisualBibleError("LOCATION_NAME_TAKEN");
    if (saved === null) {
      // Changed or removed since the read above (another tab, a merge).
      const again = await deps.locations.findLocation(request.userId, location.id);
      throw new VisualBibleError(again ? "LOCATION_CHANGED" : "LOCATION_NOT_FOUND");
    }
    return { changed: saved.revision !== request.shownRevision };
  }

  /**
   * Moves one scene of an episode's current generated script to a location,
   * or to "No location" (free; S-3): the version must be the episode's
   * current generated one (SCRIPT_CHANGED otherwise), and the mapping takes
   * the scene's location text and time of day exactly as stored. Inserts the
   * user's mapping or sets an existing one's location (then the user's);
   * mappings of earlier scripts are never moved.
   */
  async function moveScene(request: MoveSceneRequest): Promise<LocationEditOutcome> {
    await gateEdit(request.userId);
    const story = await deps.stories.findStory(request.userId, request.storyId);
    if (!story) throw new VisualBibleError("STORY_NOT_FOUND");
    if (request.locationId !== null) await ownedLocation(request.userId, story.id, request.locationId);

    const episode = (await deps.episodes.listStoryEpisodes(request.userId, story.id)).find((entry) => entry.id === request.episodeId);
    if (!episode) throw new VisualBibleError("SCENE_NOT_FOUND");
    if (episode.current_version_id === null) throw new VisualBibleError("SCRIPT_CHANGED");
    const pinned = pinnedGeneratedVersion(episode.current_version_id, await deps.episodes.listVersionLinks(request.userId, episode.id));
    if (!pinned || pinned.id !== request.episodeVersionId) throw new VisualBibleError("SCRIPT_CHANGED");
    const stored = await deps.episodes.findVersionContent(request.userId, episode.id, pinned.id);
    const scene = storedScenes(stored?.content).get(request.sceneNumber);
    if (!scene) throw new VisualBibleError("SCENE_NOT_FOUND");

    const [current] = (await deps.locations.listSceneRows(request.userId, [pinned.id])).filter(
      (row) => row.sceneNumber === request.sceneNumber,
    );
    if (current && current.assignedBy === "user" && current.locationId === request.locationId) return { changed: false };

    const saved = await deps.locations.setSceneLocation({
      userId: request.userId,
      storyId: story.id,
      episodeId: episode.id,
      episodeVersionId: pinned.id,
      sceneNumber: request.sceneNumber,
      sourceLocation: scene.location,
      sourceTimeOfDay: scene.timeOfDay,
      locationId: request.locationId,
    });
    // The location was removed (or merged away) since the check above.
    if (saved === "location_missing") throw new VisualBibleError("LOCATION_NOT_FOUND");
    return { changed: true };
  }

  /**
   * Merges one location into another of the story (free; S-4): every
   * mapping of the source, in every script version, moves to the target
   * (who assigned it stays as it was), then the source is removed; the
   * target's text doesn't change. Compare-and-swap on the source's revision.
   */
  async function mergeLocations(request: MergeLocationsRequest): Promise<LocationEditOutcome> {
    await gateEdit(request.userId);
    if (request.sourceId === request.targetId) throw new VisualBibleError("INVALID_INPUT");
    const [source] = await Promise.all([
      ownedLocation(request.userId, request.storyId, request.sourceId),
      ownedLocation(request.userId, request.storyId, request.targetId),
    ]);
    if (source.revision !== request.sourceRevision) throw new VisualBibleError("LOCATION_CHANGED");
    await assertLocationRemovable(source);

    const merged = await deps.locations.mergeLocations({
      userId: request.userId,
      sourceId: source.id,
      targetId: request.targetId,
      sourceRevision: request.sourceRevision,
    });
    if (merged === "changed") throw new VisualBibleError("LOCATION_CHANGED");
    if (merged === "in_use") throw new VisualBibleError("LOCATION_IN_USE");
    if (merged === "not_found") throw new VisualBibleError("LOCATION_NOT_FOUND");
    logger.info("visual_bible.locations_merged", {
      userId: request.userId,
      storyId: request.storyId,
      sourceId: source.id,
      targetId: request.targetId,
      movedScenes: merged.movedScenes,
    });
    return { changed: true };
  }

  /** Removes a location if it is still at the revision the page showed (free; S-4): its mappings go with it. */
  async function removeLocation(request: RemoveLocationRequest): Promise<LocationEditOutcome> {
    await gateEdit(request.userId);
    const location = await ownedLocation(request.userId, request.storyId, request.locationId);
    if (location.revision !== request.shownRevision) throw new VisualBibleError("LOCATION_CHANGED");
    await assertLocationRemovable(location);

    const deleted = await deps.locations.deleteLocation(request.userId, location.id, request.shownRevision);
    if (deleted === "in_use") throw new VisualBibleError("LOCATION_IN_USE");
    if (!deleted) {
      const again = await deps.locations.findLocation(request.userId, location.id);
      throw new VisualBibleError(again ? "LOCATION_CHANGED" : "LOCATION_NOT_FOUND");
    }
    logger.info("visual_bible.location_removed", { userId: request.userId, storyId: request.storyId, locationId: location.id });
    return { changed: true };
  }

  return {
    generate,
    settleUnfinished,
    extractLocations,
    carryLocationScenes,
    createLocation,
    updateLocation,
    moveScene,
    mergeLocations,
    removeLocation,
  };
}

export type VisualBibleService = ReturnType<typeof createVisualBibleService>;

let defaultService: VisualBibleService | null = null;

/**
 * The production visual bible service: configured AI provider, service-role
 * DB (handed to the visual-bible, location, story, episode and media
 * repositories), the media gate, credit service and the shared AI quota.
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
      locations: createLocationRepository(admin),
      lookRuns: (userId, storyId) => createLookRunQueries(admin, userId, storyId),
    });
  }
  return defaultService;
}
