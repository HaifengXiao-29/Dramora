import "server-only";

import { z } from "zod";

import type { AIQuota } from "@/lib/ai/paid-operation";
import { MEDIA_PROMPT_VERSION, buildCharacterReferencePrompt, buildClipPrompt, buildKeyframePrompt } from "@/lib/ai/prompts/media";
import { parseStoryContent } from "@/lib/ai/schemas/story";
import { mediaJobCost } from "@/lib/config/credits";
import { MEDIA_JOB_KINDS, MEDIA_LIMITS, type MediaJobKind } from "@/lib/config/media";
import { isCreditError } from "@/lib/credits/errors";
import { deductCredits, refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS, getMediaConfig, type MediaConfig } from "@/lib/media/config";
import { MediaError, type MediaFailureCode } from "@/lib/media/errors";
import {
  MEDIA_JOB_INPUT_MAX_BYTES,
  MEDIA_JOB_INPUT_VERSION,
  imageJobInputSchema,
  jobInputBytes,
  videoJobInputSchema,
  type ImageJobInput,
  type MediaJobFileRef,
  type VideoJobInput,
} from "@/lib/media/job-input";
import type { ImageSize } from "@/lib/media/providers/types";
import {
  SUBJECT_BUSY,
  createMediaRepository,
  isMediaRuleError,
  type MediaAssetRow,
  type MediaCharacterRow,
  type MediaJobRow,
  type MediaJobStatus,
  type MediaRepository,
  type MediaShotRow,
} from "@/lib/media/repository";
import { getMediaQuota } from "@/lib/media/quota";
import { mediaCreditReference, mediaSettlement } from "@/lib/media/settlement";
import { createStoryRepository, type StoryRepository } from "@/lib/stories/repository";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  characterProfileSchema,
  createShotSchema,
  type CharacterProfileInput,
  type CreateShotInput,
} from "@/lib/validation/media";
import type { Json } from "@/types/database";

/**
 * The media service (M11 Phase 1): character visual profiles, shots, and
 * starting, cancelling and settling media jobs. Ownership always comes from
 * the `userId` argument — the caller passes the session's user, never input.
 *
 * Starting a job (decision record D-2, D-4, D-5, D-6):
 *
 *   validate → ownership (the subject is the user's) → media available
 *   (enabled, spending caps, a provider for the kind) → replay (same request
 *   id: the same job, nothing charged again) → preconditions (references,
 *   keyframe, regeneration limit) → per-user quota (refused before anything
 *   is written) → claim (status claimed: not runnable, not charged; input,
 *   cost and price frozen; one active job per subject) → quota confirm →
 *   reserve the estimated provider spend under the caps (false or any error:
 *   refused, the claim is undone, nothing charged) → charge with the job's
 *   reference ("media_job:{id}") → queued (runnable). The caller then kicks
 *   the worker (after()).
 *
 * Failures before the charge undo the claim; a failed charge settles the job
 * (CREDITS_FAILED: a charge whose answer was lost is refunded once it shows
 * up). Everything after queued belongs to the worker (lib/media/worker.ts).
 * settleUnfinished() is database-only: it retries pending refunds and
 * settles claims a start request left behind; it never calls a provider.
 */

export type MediaJobOutcome = {
  jobId: string;
  kind: MediaJobKind;
  status: MediaJobStatus;
  creditsCharged: number;
  /** True when this request id had already been submitted (nothing was charged again). */
  replayed: boolean;
};

export type StartMediaJobRequest = { kind: MediaJobKind; subjectId: string; requestId: string };

export type MediaServiceDeps = {
  repo: MediaRepository;
  stories: Pick<StoryRepository, "findStory" | "findVersionContent">;
  /** The media configuration (lib/media/config.ts; tests pass fake providers). */
  config: () => MediaConfig;
  deductCredits: typeof deductCredits;
  refundCredits: typeof refundCredits;
  /** The media quota (lib/media/quota.ts in production). */
  quota: AIQuota;
  now: () => Date;
};

/** The image size every media image is generated at (9:16 "1K" = 768×1376: above the 720p clip it may start). */
export const MEDIA_IMAGE_SIZE: ImageSize = "1K";

/** Ledger descriptions (fixed text, never user input). */
const LEDGER_DESCRIPTION: Record<MediaJobKind, string> = {
  character_reference: "Character reference image",
  keyframe: "Shot keyframe image",
  video_clip: "Video clip",
};

/** The credits_used operation of each kind (lib/analytics/events.ts CREDIT_OPERATIONS). */
const OPERATION: Record<MediaJobKind, "image" | "video"> = {
  character_reference: "image",
  keyframe: "image",
  video_clip: "video",
};

const guid = z.guid().transform((value) => value.toLowerCase());
const startSchema = z.object({ kind: z.enum(MEDIA_JOB_KINDS), subjectId: guid, requestId: guid });
const userIdSchema = guid;

/** Database rule hints (supabase/migrations/*_media.sql) → what the user is told. */
const SHOT_RULE_ERRORS: Record<string, ConstructorParameters<typeof MediaError>[0]> = {
  media_shot_version: "EPISODE_VERSION_NOT_ELIGIBLE",
  media_shot_scene: "SCENE_NOT_FOUND",
  media_shot_limit: "SHOT_LIMIT",
  media_shot_character_limit: "TOO_MANY_CHARACTERS",
  media_shot_character_story: "CHARACTER_NOT_FOUND",
};

const nameKey = (name: string) => name.trim().toLowerCase();

function hasScene(content: unknown, sceneNumber: number): boolean {
  const scenes = (content as { scenes?: unknown } | null)?.scenes;
  return Array.isArray(scenes) && scenes.some((scene) => (scene as { number?: unknown } | null)?.number === sceneNumber);
}

type JobPlan = {
  input: ImageJobInput | VideoJobInput;
  cost: number;
  estimateUsdMicros: number;
  provider: { name: string; model: string; priceVersion: string };
};

function outcome(job: MediaJobRow, replayed: boolean): MediaJobOutcome {
  return { jobId: job.id, kind: job.kind, status: job.status, creditsCharged: job.credits_charged, replayed };
}

export function createMediaService(deps: MediaServiceDeps) {
  const { repo } = deps;

  const settleFor = (store: Parameters<typeof mediaSettlement>[1]) =>
    mediaSettlement({ refundCredits: deps.refundCredits, quota: deps.quota, now: deps.now }, store);

  function requireUser(userId: string): string {
    const parsed = userIdSchema.safeParse(userId);
    if (!parsed.success) throw new MediaError("UNAUTHORIZED");
    return parsed.data;
  }

  /** The job never reached a provider: its spend reservation stops counting. Best effort (a deleted claim releases it in the database too). */
  async function releaseSpend(jobId: string): Promise<void> {
    await repo.finalizeSpend(jobId, null, true).catch((error: unknown) => {
      logger.error("media.spend_release_failed", { jobId, error });
    });
  }

  /** Undoes a claim refused before any charge (the database releases its spend reservation with it). */
  async function deleteClaim(jobId: string): Promise<void> {
    await repo.deleteClaim(jobId).catch((error: unknown) => {
      logger.error("media.delete_claim_failed", { jobId, error });
    });
  }

  async function replayed(userId: string, requestId: string): Promise<MediaJobOutcome | null> {
    const previous = await repo.findJobByRequest(userId, requestId);
    if (!previous) return null;
    logger.info("media.replayed", { jobId: previous.id, status: previous.status });
    return outcome(previous, true);
  }

  // ---------------------------------------------------------------- characters

  /**
   * The visual profile of a character of the story's current bible (matched
   * by name, case-insensitively), created on first use. Identity stays in
   * the bible (D-8): the profile holds only appearance, wardrobe, traits and
   * the approved reference.
   */
  async function ensureCharacterProfile(userId: string, storyId: string, name: string): Promise<MediaCharacterRow> {
    const user = requireUser(userId);
    const story = guid.safeParse(storyId);
    if (!story.success) throw new MediaError("STORY_NOT_FOUND");
    const record = await deps.stories.findStory(user, story.data);
    if (!record) throw new MediaError("STORY_NOT_FOUND");
    if (!record.current_version_id) throw new MediaError("CHARACTER_NOT_IN_STORY");

    const content = parseStoryContent(await deps.stories.findVersionContent(user, record.id, record.current_version_id));
    if (!content.success) {
      logger.error("media.story_content_invalid", { storyId: record.id, versionId: record.current_version_id });
      throw new MediaError("SAVE_FAILED");
    }
    const key = nameKey(typeof name === "string" ? name : "");
    const character = key ? content.data.bible.characters.find((candidate) => nameKey(candidate.name) === key) : undefined;
    if (!character) throw new MediaError("CHARACTER_NOT_IN_STORY");

    const find = async () =>
      (await repo.listCharacters(user, record.id)).find(
        (row) => row.name_key === nameKey(character.name) || nameKey(row.display_name) === nameKey(character.name),
      ) ?? null;
    const existing = await find();
    if (existing) return existing;
    const inserted = await repo.insertCharacter({
      userId: user,
      storyId: record.id,
      displayName: character.name.trim(),
      linkedStoryVersionId: record.current_version_id,
    });
    if (inserted) return inserted;
    // Created concurrently (another tab): the same profile.
    const created = await find();
    if (created) return created;
    throw new MediaError("SAVE_FAILED");
  }

  /** Saves a character's visual layer (a new profile revision). Running jobs keep the input they were started with. */
  async function updateCharacterProfile(
    userId: string,
    characterId: string,
    profile: CharacterProfileInput,
  ): Promise<MediaCharacterRow> {
    const user = requireUser(userId);
    const id = guid.safeParse(characterId);
    if (!id.success) throw new MediaError("CHARACTER_NOT_FOUND");
    const parsed = characterProfileSchema.safeParse(profile);
    if (!parsed.success) throw new MediaError("SAVE_FAILED");

    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await repo.findCharacter(user, id.data);
      if (!current) throw new MediaError("CHARACTER_NOT_FOUND");
      const updated = await repo.updateCharacterProfile(user, current.id, current.profile_revision, parsed.data);
      if (updated) return updated;
      // Saved concurrently (another tab): try once more on the new revision.
    }
    throw new MediaError("SAVE_FAILED");
  }

  // ---------------------------------------------------------------- shots

  /**
   * A shot of one scene of an exact, completed, generated script version
   * (D-9; the database checks the pin again and never lets it change), with
   * up to three of the story's characters.
   */
  async function createShot(userId: string, input: CreateShotInput): Promise<MediaShotRow> {
    const user = requireUser(userId);
    const parsed = createShotSchema.safeParse(input);
    if (!parsed.success) throw new MediaError("SAVE_FAILED");
    const shot = parsed.data;

    const version = await repo.findEpisodeVersion(user, shot.episodeVersionId);
    if (!version) throw new MediaError("EPISODE_VERSION_NOT_FOUND");
    if (version.status !== "completed" || version.kind === "edit") throw new MediaError("EPISODE_VERSION_NOT_ELIGIBLE");
    if (!hasScene(version.content, shot.sceneNumber)) throw new MediaError("SCENE_NOT_FOUND");

    const characters = await repo.findCharacters(user, shot.characterIds);
    if (
      characters.length !== shot.characterIds.length ||
      characters.some((character) => character.story_id !== version.storyId)
    ) {
      throw new MediaError("CHARACTER_NOT_FOUND");
    }

    const position = await repo.countShots(user, version.id, shot.sceneNumber);
    let created: MediaShotRow;
    try {
      created = await repo.insertShot({
        userId: user,
        storyId: version.storyId,
        episodeId: version.episodeId,
        episodeVersionId: version.id,
        sceneNumber: shot.sceneNumber,
        position,
        prompt: shot.prompt,
        durationSeconds: shot.durationSeconds,
        audioMode: shot.audioMode,
      });
    } catch (error) {
      if (isMediaRuleError(error) && SHOT_RULE_ERRORS[error.hint]) throw new MediaError(SHOT_RULE_ERRORS[error.hint], { cause: error });
      logger.error("media.shot_save_failed", { episodeVersionId: version.id, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    try {
      await repo.addShotCharacters(user, created.id, shot.characterIds);
    } catch (error) {
      await repo.deleteShot(user, created.id).catch((deleteError: unknown) => {
        logger.error("media.shot_delete_failed", { shotId: created.id, error: deleteError });
      });
      if (isMediaRuleError(error) && SHOT_RULE_ERRORS[error.hint]) throw new MediaError(SHOT_RULE_ERRORS[error.hint], { cause: error });
      logger.error("media.shot_characters_save_failed", { shotId: created.id, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    return created;
  }

  // ---------------------------------------------------------------- assets

  /** The user's ready asset (with its storage path, for the server only), or null for anything else. */
  async function getOwnedAsset(userId: string, assetId: string): Promise<MediaAssetRow | null> {
    const user = userIdSchema.safeParse(userId);
    const id = guid.safeParse(assetId);
    if (!user.success || !id.success) return null;
    const asset = await repo.findAsset(user.data, id.data);
    return asset && asset.user_id === user.data && asset.status === "ready" ? asset : null;
  }

  // ---------------------------------------------------------------- jobs

  /** A ready image of `kind` the subject owns, usable as a provider input. */
  function inputFile(asset: MediaAssetRow | null, check: (asset: MediaAssetRow) => boolean): MediaJobFileRef | null {
    if (!asset || asset.status !== "ready" || !check(asset)) return null;
    if (asset.mime !== "image/png" && asset.mime !== "image/jpeg") return null;
    return { assetId: asset.id, path: asset.path, mime: asset.mime };
  }

  async function planCharacterReference(config: MediaConfig, character: MediaCharacterRow): Promise<JobPlan> {
    const image = config.providers.image;
    if (!image) throw new MediaError("MEDIA_UNAVAILABLE");
    const input: ImageJobInput = {
      v: MEDIA_JOB_INPUT_VERSION,
      storyId: character.story_id,
      prompt: buildCharacterReferencePrompt({
        name: character.display_name,
        appearance: character.appearance,
        wardrobe: character.wardrobe,
        consistentTraits: character.consistent_traits,
      }),
      promptVersion: MEDIA_PROMPT_VERSION,
      size: MEDIA_IMAGE_SIZE,
      references: [],
    };
    return {
      input,
      cost: mediaJobCost({ kind: "character_reference" }),
      estimateUsdMicros: image.estimateUsdMicros({ size: MEDIA_IMAGE_SIZE, referenceImageCount: 0 }),
      provider: { name: image.name, model: image.model, priceVersion: image.priceVersion },
    };
  }

  async function planKeyframe(userId: string, config: MediaConfig, shot: MediaShotRow): Promise<JobPlan> {
    const image = config.providers.image;
    if (!image) throw new MediaError("MEDIA_UNAVAILABLE");
    const characterIds = await repo.findShotCharacterIds(userId, shot.id);
    const characters = await repo.findCharacters(userId, characterIds);
    const byId = new Map(characters.map((character) => [character.id, character]));
    const references: MediaJobFileRef[] = [];
    const names: string[] = [];
    for (const id of characterIds) {
      const character = byId.get(id);
      if (!character?.approved_asset_id) throw new MediaError("REFERENCE_REQUIRED");
      const asset = await repo.findAsset(userId, character.approved_asset_id);
      const file = inputFile(asset, (row) => row.kind === "character_reference" && row.character_id === character.id);
      if (!file) throw new MediaError("REFERENCE_REQUIRED");
      references.push(file);
      names.push(character.display_name);
    }
    const input: ImageJobInput = {
      v: MEDIA_JOB_INPUT_VERSION,
      storyId: shot.story_id,
      prompt: buildKeyframePrompt({ shot: shot.prompt, characterNames: names }),
      promptVersion: MEDIA_PROMPT_VERSION,
      size: MEDIA_IMAGE_SIZE,
      references,
    };
    return {
      input,
      cost: mediaJobCost({ kind: "keyframe" }),
      estimateUsdMicros: image.estimateUsdMicros({ size: MEDIA_IMAGE_SIZE, referenceImageCount: references.length }),
      provider: { name: image.name, model: image.model, priceVersion: image.priceVersion },
    };
  }

  async function planClip(userId: string, config: MediaConfig, shot: MediaShotRow): Promise<JobPlan> {
    const video = config.providers.video;
    if (!video) throw new MediaError("MEDIA_UNAVAILABLE");
    const durationSeconds = shot.duration_seconds;
    if (!video.durations.includes(durationSeconds) || (durationSeconds !== 5 && durationSeconds !== 8)) {
      logger.warn("media.duration_unsupported", { shotId: shot.id, durationSeconds });
      throw new MediaError("MEDIA_UNAVAILABLE");
    }
    const keyframe = shot.keyframe_asset_id ? await repo.findAsset(userId, shot.keyframe_asset_id) : null;
    const file = inputFile(
      keyframe,
      (row) => row.kind === "keyframe" && row.shot_id === shot.id && row.byte_size <= MEDIA_LIMITS.maxKeyframeInputBytes,
    );
    if (!file) throw new MediaError("KEYFRAME_REQUIRED");
    const input: VideoJobInput = {
      v: MEDIA_JOB_INPUT_VERSION,
      storyId: shot.story_id,
      prompt: buildClipPrompt({ shot: shot.prompt }),
      promptVersion: MEDIA_PROMPT_VERSION,
      durationSeconds,
      audio: shot.audio_mode,
      keyframe: file,
    };
    return {
      input,
      cost: mediaJobCost({ kind: "video_clip", durationSeconds, audioMode: shot.audio_mode }),
      estimateUsdMicros: video.estimateUsdMicros({ durationSeconds, audio: shot.audio_mode }),
      provider: { name: video.name, model: video.model, priceVersion: video.priceVersion },
    };
  }

  /** The plan's frozen input must be what the worker accepts, fit its column, and the estimate must be reservable. */
  function checkPlan(kind: MediaJobKind, plan: JobPlan): void {
    const schema = kind === "video_clip" ? videoJobInputSchema : imageJobInputSchema;
    const valid =
      schema.safeParse(plan.input).success &&
      // jsonb's text form adds a space after each ":" and ","; leave room for it.
      jobInputBytes(plan.input) + 512 <= MEDIA_JOB_INPUT_MAX_BYTES &&
      Number.isSafeInteger(plan.estimateUsdMicros) &&
      plan.estimateUsdMicros > 0 &&
      Number.isSafeInteger(plan.cost) &&
      plan.cost > 0;
    if (!valid) {
      logger.error("media.plan_invalid", { kind });
      throw new MediaError("START_FAILED");
    }
  }

  /**
   * Starts a paid media job (see the header). Returns the job (queued, or
   * the replayed job's current state); throws MediaError for every refusal,
   * none of which leaves a charge behind.
   */
  async function startJob(userId: string, request: StartMediaJobRequest): Promise<MediaJobOutcome> {
    const user = requireUser(userId);
    const parsed = startSchema.safeParse(request);
    if (!parsed.success) throw new MediaError("START_FAILED");
    const { kind, subjectId, requestId } = parsed.data;

    // Ownership: the subject is the user's (non-owners get "not found").
    const character = kind === "character_reference" ? await repo.findCharacter(user, subjectId) : null;
    const shot = kind === "character_reference" ? null : await repo.findShot(user, subjectId);
    if (kind === "character_reference" && !character) throw new MediaError("CHARACTER_NOT_FOUND");
    if (kind !== "character_reference" && !shot) throw new MediaError("SHOT_NOT_FOUND");

    // Available: enabled, all four spending caps, a provider for the kind (fail closed).
    const config = deps.config();
    const provider = kind === "video_clip" ? config.providers.video : config.providers.image;
    if (!config.enabled || !config.spendCaps || !provider) throw new MediaError("MEDIA_UNAVAILABLE");
    const caps = config.spendCaps;

    // A claim a start request left behind would hold the subject's one active slot.
    await settleUnfinished(user);

    // The same submission again (double click, retry, refresh): the same job, no second charge.
    const replay = await replayed(user, requestId);
    if (replay) return replay;

    const plan =
      kind === "character_reference"
        ? await planCharacterReference(config, character as MediaCharacterRow)
        : kind === "keyframe"
          ? await planKeyframe(user, config, shot as MediaShotRow)
          : await planClip(user, config, shot as MediaShotRow);
    checkPlan(kind, plan);

    const paid = await repo.countSubjectJobs(kind, subjectId, MEDIA_LIMITS.regenerationsPerSubject);
    if (paid >= MEDIA_LIMITS.regenerationsPerSubject) throw new MediaError("REGENERATION_LIMIT");

    // Per-user limits, before anything is written.
    const refusal = await deps.quota.admit(user);
    if (refusal) {
      // A twin of this submission may have been claimed since the check above: replay it.
      const twin = await replayed(user, requestId);
      if (twin) return twin;
      throw new MediaError(refusal);
    }

    const claimed = await repo.claimJob({
      userId: user,
      requestId,
      kind,
      characterId: character?.id ?? null,
      shotId: shot?.id ?? null,
      creditsCharged: plan.cost,
      estimateUsdMicros: plan.estimateUsdMicros,
      provider: plan.provider.name,
      model: plan.provider.model,
      priceVersion: plan.provider.priceVersion,
      input: plan.input as unknown as Json,
    });
    if (claimed === SUBJECT_BUSY || !claimed) {
      // The same submission claimed concurrently: replay it.
      const existing = await replayed(user, requestId);
      if (existing) return existing;
      if (claimed === SUBJECT_BUSY) throw new MediaError("GENERATION_IN_PROGRESS");
      throw new MediaError("START_FAILED");
    }
    const jobId = claimed.id;

    // Concurrent requests may all have passed admit(); counted with this claim, the limit holds.
    const overLimit = await deps.quota.confirm(user);
    if (overLimit) {
      await deleteClaim(jobId);
      throw new MediaError(overLimit);
    }

    // Spending caps: refused on false and on any error (nothing charged, the claim undone).
    let reserved = false;
    try {
      reserved = await repo.reserveSpend(jobId, user, plan.estimateUsdMicros, caps);
    } catch (error) {
      logger.error("media.spend_check_failed", { jobId, error });
    }
    if (!reserved) {
      logger.warn("media.spend_refused", { jobId, userId: user, kind });
      await deleteClaim(jobId);
      throw new MediaError("SPEND_LIMIT");
    }

    try {
      await deps.deductCredits({
        userId: user,
        amount: claimed.credits_charged,
        referenceId: mediaCreditReference(jobId),
        type: "generation",
        description: LEDGER_DESCRIPTION[kind],
        metadata: { media_job_id: jobId, operation: OPERATION[kind] },
      });
    } catch (error) {
      if (isCreditError(error) && error.code === "INSUFFICIENT_CREDITS") {
        await deleteClaim(jobId);
        await releaseSpend(jobId);
        throw new MediaError("INSUFFICIENT_CREDITS");
      }
      // The charge may still have gone through: settled (refunded once it shows up).
      logger.error("media.charge_failed", { jobId, error });
      const settled = await settleFor(repo.unleased(jobId, ["claimed"])).settleFailure(
        user,
        jobId,
        "CREDITS_FAILED" satisfies MediaFailureCode,
        claimed.created_at,
      );
      if (settled) await releaseSpend(jobId);
      throw new MediaError("START_FAILED", { cause: error });
    }

    let queued = false;
    try {
      queued = await repo.markQueued(jobId);
    } catch (error) {
      logger.error("media.queue_failed", { jobId, error });
    }
    if (!queued) {
      // Charged but not runnable: settle it now (unless the write did land and a worker took it).
      const settled = await settleFor(repo.unleased(jobId, ["claimed", "queued"], { unsubmitted: true, uncalled: true })).settleFailure(
        user,
        jobId,
        "INTERRUPTED" satisfies MediaFailureCode,
        claimed.created_at,
      );
      if (settled) {
        await releaseSpend(jobId);
        throw new MediaError("START_FAILED");
      }
      // Still claimed: the sweep settles it (after claimedStaleMs). Queued or later: it is running.
      const row = await repo.findJob(user, jobId).catch(() => null);
      if (row && row.status !== "claimed" && row.status !== "failed" && row.status !== "cancelled") return outcome(row, false);
      throw new MediaError("START_FAILED");
    }

    logger.info("media.started", { jobId, userId: user, kind, credits: claimed.credits_charged, provider: plan.provider.name });
    return { jobId, kind, status: "queued", creditsCharged: claimed.credits_charged, replayed: false };
  }

  /**
   * Cancels a job that was never sent to a provider: cancelled, refunded and
   * its spend released. Queued only, and nothing sent — no video submit with
   * an unknown outcome (submitted_at), and for an image job no provider call
   * at all (attempts = 0: a job queued again after a call may have been
   * generated and billed). Anything else → NOT_CANCELLABLE (the video
   * provider has no cancel; an image call can't be undone). The same
   * conditions guard the write, so a worker starting the job meanwhile wins.
   */
  async function cancelJob(userId: string, jobId: string): Promise<MediaJobOutcome> {
    const user = requireUser(userId);
    const id = guid.safeParse(jobId);
    if (!id.success) throw new MediaError("JOB_NOT_FOUND");
    const job = await repo.findJob(user, id.data);
    if (!job) throw new MediaError("JOB_NOT_FOUND");
    if (job.status === "cancelled") return outcome(job, true);
    const image = job.kind !== "video_clip";
    if (job.status !== "queued" || job.submitted_at !== null || (image && job.attempts > 0)) {
      throw new MediaError("NOT_CANCELLABLE");
    }

    const settled = await settleFor(repo.unleased(job.id, ["queued"], { unsubmitted: true, uncalled: image })).settleFailure(
      user,
      job.id,
      "CANCELLED" satisfies MediaFailureCode,
      job.created_at,
    );
    if (!settled) {
      // A worker started it meanwhile (or another tab cancelled it).
      const now = await repo.findJob(user, job.id);
      if (now?.status === "cancelled") return outcome(now, true);
      throw new MediaError("NOT_CANCELLABLE");
    }
    await releaseSpend(job.id);
    logger.info("media.cancelled", { jobId: job.id, userId: user });
    const after = await repo.findJob(user, job.id).catch(() => null);
    return after ? outcome(after, false) : { ...outcome(job, false), status: "cancelled" };
  }

  /**
   * Database-only recovery (the maintenance sweep, and inline before a
   * start): retries refunds that didn't go through, and settles claims older
   * than MEDIA_TIMINGS.claimedStaleMs (their start request is long gone:
   * failed as INTERRUPTED, the charge refunded if it landed). Never touches a
   * job a worker has (queued or later) and never calls a provider. Never throws.
   */
  async function settleUnfinished(userId: string): Promise<void> {
    const claimedBefore = new Date(deps.now().getTime() - MEDIA_TIMINGS.claimedStaleMs);
    let rows: MediaJobRow[];
    try {
      rows = await repo.findUnsettled(userId, claimedBefore);
    } catch (error) {
      logger.error("media.settle_lookup_failed", { userId, error });
      return;
    }
    for (const row of rows) {
      try {
        if (row.status === "claimed") {
          const settled = await settleFor(repo.unleased(row.id, ["claimed"])).settleFailure(
            row.user_id,
            row.id,
            "INTERRUPTED" satisfies MediaFailureCode,
            row.created_at,
          );
          if (settled) await releaseSpend(row.id);
        } else if ((row.status === "failed" || row.status === "cancelled") && !row.credits_refunded) {
          await settleFor(repo.unleased(row.id, [])).refund(
            row.user_id,
            row.id,
            row.error_code ?? "unknown",
            "settle_refund_failed",
            row.created_at,
          );
        }
      } catch (error) {
        logger.error("media.settle_failed", { jobId: row.id, error });
      }
    }
  }

  return {
    ensureCharacterProfile,
    updateCharacterProfile,
    createShot,
    getOwnedAsset,
    startJob,
    cancelJob,
    settleUnfinished,
  };
}

export type MediaService = ReturnType<typeof createMediaService>;

let defaultService: MediaService | null = null;

/** The production media service: service-role DB, credit service, media quota and configuration (no providers in P1.1). */
export function getMediaService(): MediaService {
  if (!defaultService) {
    const admin = createAdminClient();
    defaultService = createMediaService({
      repo: createMediaRepository(admin),
      stories: createStoryRepository(admin),
      config: () => getMediaConfig(),
      deductCredits,
      refundCredits,
      quota: getMediaQuota(),
      now: () => new Date(),
    });
  }
  return defaultService;
}
