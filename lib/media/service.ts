import "server-only";

import { z } from "zod";

import {
  MEDIA_PROMPT_VERSION,
  buildCharacterReferencePrompt,
  buildClipPrompt,
  buildKeyframePrompt,
  buildLocationReferencePrompt,
  type KeyframeLocation,
} from "@/lib/ai/prompts/media";
import { parseStoryContent } from "@/lib/ai/schemas/story";
import { mediaJobCost } from "@/lib/config/credits";
import { MEDIA_JOB_KINDS, MEDIA_LIMITS, type MediaJobKind } from "@/lib/config/media";
import { isCreditError } from "@/lib/credits/errors";
import { deductCredits, refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import {
  MEDIA_TIMINGS,
  getMediaConfig,
  isKlingTermsConfirmed,
  type MediaConfig,
  type MediaSpendCaps,
  type MediaUnavailableReason,
} from "@/lib/media/config";
import { MediaError, isMediaError, type MediaErrorCode, type MediaFailureCode } from "@/lib/media/errors";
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
import { KLING_PROVIDER_NAME } from "@/lib/media/providers/kling";
import { SIMULATED_IMAGE_PROVIDER_NAME } from "@/lib/media/providers/simulated-image";
import { SIMULATED_VIDEO_PROVIDER_NAME } from "@/lib/media/providers/simulated-video";
import type { ImageSize, VideoProvider } from "@/lib/media/providers/types";
import {
  STORY_BUSY,
  SUBJECT_BUSY,
  createMediaRepository,
  isMediaRuleError,
  type MediaAccess,
  type MediaAssetRow,
  type MediaCharacterRow,
  type MediaJobRow,
  type MediaJobStatus,
  type MediaLocationRow,
  type MediaRepository,
  type MediaShotRow,
  type ShotRemoval,
} from "@/lib/media/repository";
import { getMediaQuota, type MediaQuota } from "@/lib/media/quota";
import { mediaCreditReference, mediaSettlement } from "@/lib/media/settlement";
import { createStoryRepository, type StoryRepository } from "@/lib/stories/repository";
import { createAdminClient } from "@/lib/supabase/admin";
import { bibleMakesMinor, profileSuggestsMinor } from "@/lib/visual-bible/minors";
import {
  characterProfileSchema,
  createShotSchema,
  updateShotSchema,
  type CharacterProfileInput,
  type CreateShotInput,
  type UpdateShotInput,
} from "@/lib/validation/media";
import type { Json } from "@/types/database";

/**
 * The media service (M11 Phase 1): character visual profiles and their
 * approved references, shots, and starting, cancelling and settling media
 * jobs. Ownership always comes from the `userId` argument — the caller
 * passes the session's user, never input.
 *
 * Invite-only (P1.2): every method that creates, changes or starts anything
 * (profiles, approvals, shots, jobs) first requires media to be available
 * (enabled, all four spending caps, a provider for the kind → else
 * MEDIA_UNAVAILABLE) and the user to be invited (a media_access row; a failed
 * lookup counts as no access → NO_MEDIA_ACCESS). The one exception is a
 * start whose request id already has a job: it starts nothing, so it is
 * answered with that job before the gate (replays are never refused — a
 * client retrying a charged start after media was switched off must not be
 * told it wasn't charged). Cancelling, settling and reading one's own assets
 * are never gated here; the story page, though, shows media only while
 * getAvailability() says it is available, so without access (or with media
 * off) the user has no media UI — only refunds (the sweep) and the asset
 * route by direct URL keep working. getAvailability() answers the page's
 * question without throwing.
 *
 * Character profiles carry a revision (profile_revision, bumped by every
 * save). Saving from the page and generating a reference take the revision
 * the page showed and refuse a stale page (PROFILE_CHANGED) — a save never
 * overwrites, and a paid run never uses, a description the user didn't see.
 *
 * Shots (P1.3) carry a revision too (media_shots.revision, bumped by the
 * database whenever the prompt, duration or audio mode changes). Editing a
 * shot and starting its keyframe or clip take the revision the page showed
 * and refuse a stale page (SHOT_CHANGED) — a start before its claim and
 * again right after it — so a clip is never priced or generated from a
 * direction the user didn't see. A shot's characters are fixed at creation;
 * it can be removed only while nothing was ever generated for it. Approving
 * a keyframe and selecting a take are free pointer changes (no-ops report
 * changed: false).
 *
 * Locations (review item R-15, phase 3) get reference images like
 * characters: a location reference is generated from the location's saved
 * text at the revision the page showed (LOCATION_CHANGED otherwise, before
 * the claim and again right after it) and needs a description
 * (DESCRIPTION_REQUIRED); one of its ready images can be approved as the
 * location's reference (free; the revision doesn't change). The location's
 * text and scenes belong to the visual bible (lib/visual-bible/*): media
 * reads them and writes only the approval.
 *
 * A shot may take place in one of its story's locations (phase 4; part of
 * its direction, so changing it moves the revision): its keyframes then
 * include the location's description and the notes for the scene's time of
 * day, and its approved reference image after the characters' (keyframes
 * work without one: text only).
 *
 * Video (decision record D-1, P1.3): clips with any video provider but the
 * local simulator are open only to video testers (media_access.video_tester)
 * until that provider's commercial-use terms are confirmed
 * (`videoTermsConfirmed`; KLING_COMMERCIAL_TERMS_CONFIRMED in production) —
 * else NO_VIDEO_ACCESS, before anything is claimed and again after the claim.
 *
 * Starting a job (decision record D-2, D-4, D-5, D-6):
 *
 *   validate → replay (same request id: the same job, nothing charged
 *   again — before the gate) → media available for the kind and the user
 *   invited (a clip: allowed to use the video provider) → ownership (the
 *   subject is the user's) → replay again (a twin claimed meanwhile) →
 *   preconditions (a character reference: the profile is still at the shown
 *   revision and describes an appearance; a keyframe or clip: the shot is
 *   still at the shown revision; a keyframe: approved references of its
 *   characters; a clip: an approved keyframe; the regeneration limit) →
 *   per-user quota (refused before anything is written; fails closed: a
 *   check that errors refuses as QUOTA_UNAVAILABLE) → claim (status
 *   claimed: not runnable, not charged; input, cost and price frozen; one
 *   active job per subject; at most MEDIA_LIMITS.inFlightPerStory jobs in
 *   progress per story, counted by the database in the same statement →
 *   STORY_BUSY) → the preconditions again (the claim is undone if the
 *   profile or the shot changed meanwhile, what the frozen input starts
 *   from is no longer what is approved, or the user may no longer use the
 *   video provider) → quota confirm (fails closed too) → reserve the
 *   estimated provider spend under the caps (false or any error: refused,
 *   the claim is undone, nothing charged) → charge with the job's reference
 *   ("media_job:{id}") → queued (runnable). The caller then kicks the worker
 *   (after()).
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

export type StartMediaJobRequest = {
  kind: MediaJobKind;
  subjectId: string;
  requestId: string;
  /**
   * character_reference and location_reference only, and required for them:
   * the character's profile_revision (or the location's revision) the page
   * showed. The run is refused (PROFILE_CHANGED / LOCATION_CHANGED, nothing
   * claimed or charged) when it has been saved since.
   */
  shownRevision?: number;
  /**
   * keyframe and video_clip only, and required for them: the shot's revision
   * the page showed. The run is refused (SHOT_CHANGED, nothing claimed or
   * charged) when the shot's direction has been edited since.
   */
  shotRevision?: number;
};

/**
 * What approveKeyframe / selectTake did: the shot as it is now, and whether
 * the pointer changed (false: it already pointed there — nothing written).
 */
export type ShotPointerChange = { shot: MediaShotRow; changed: boolean };

/** Saving a character's visual profile from the story page (see saveCharacterProfile). */
export type SaveCharacterProfileRequest = {
  storyId: string;
  /** The story-bible character's name (matched case-insensitively against the current bible). */
  name: string;
  profile: CharacterProfileInput;
  /** The profile_revision the page showed; 0 when it showed no profile yet. */
  shownRevision: number;
};

/**
 * What approveReference did: the character as it is now, and whether its
 * approved reference changed (false: that image already was the approved
 * reference — nothing was written, e.g. a second tab or a double submit).
 */
export type ReferenceApproval = { character: MediaCharacterRow; changed: boolean };

/** What approveLocationReference did (the same rules as ReferenceApproval). */
export type LocationReferenceApproval = { location: MediaLocationRow; changed: boolean };

/**
 * Whether the user can make video clips (P1.3): no video provider is wired
 * in, or the user may not use it (a provider whose commercial-use terms
 * aren't confirmed: video testers only); else which one — the local
 * simulator draws them (the page then shows a banner).
 */
export type MediaVideoAvailability =
  | { available: true; provider: "kling" | "simulated" }
  | { available: false; reason: "no_video_provider" | "no_video_access" };

/**
 * Whether media (character references, shots and keyframes) is available to
 * this user: the page shows the sections only when it is, and every gated
 * method enforces the same checks. `imageProvider` says whether real images
 * are generated or the local-development simulator draws them (the page
 * then shows a banner); `video` whether clips can be made too.
 */
export type MediaAvailability =
  | { available: true; imageProvider: "gemini" | "simulated"; video: MediaVideoAvailability }
  | { available: false; reason: MediaUnavailableReason | "no_image_provider" | "no_access" };

export type MediaServiceDeps = {
  repo: MediaRepository;
  stories: Pick<StoryRepository, "findStory" | "findVersionContent">;
  /** The media configuration (lib/media/config.ts; tests pass fake providers). */
  config: () => MediaConfig;
  deductCredits: typeof deductCredits;
  refundCredits: typeof refundCredits;
  /** The media quota (lib/media/quota.ts in production; fails closed). */
  quota: MediaQuota;
  now: () => Date;
  /**
   * Whether the commercial-use terms of the video provider of this name are
   * confirmed in writing (production: Kling with
   * KLING_COMMERCIAL_TERMS_CONFIRMED exactly "true"). Until then only video
   * testers make clips with it. Not needed for the local simulator. Missing,
   * false or throwing: not confirmed (fail closed).
   */
  videoTermsConfirmed?: (provider: string) => boolean;
};

/** The image size every media image is generated at (9:16 "1K" = 768×1376: above the 720p clip it may start). */
export const MEDIA_IMAGE_SIZE: ImageSize = "1K";

/** Ledger descriptions (fixed text, never user input). */
const LEDGER_DESCRIPTION: Record<MediaJobKind, string> = {
  character_reference: "Character reference image",
  location_reference: "Location reference image",
  keyframe: "Shot keyframe image",
  video_clip: "Video clip",
};

/** The credits_used operation of each kind (lib/analytics/events.ts CREDIT_OPERATIONS). */
const OPERATION: Record<MediaJobKind, "image" | "video"> = {
  character_reference: "image",
  location_reference: "image",
  keyframe: "image",
  video_clip: "video",
};

/** The largest value of an integer column (profile_revision, a shot's revision). */
const MAX_REVISION = 2_147_483_647;

const guid = z.guid().transform((value) => value.toLowerCase());
const revision = z.number().int().min(1).max(MAX_REVISION);
const startSchema = z.object({
  kind: z.enum(MEDIA_JOB_KINDS),
  subjectId: guid,
  requestId: guid,
  shownRevision: revision.optional(),
  shotRevision: revision.optional(),
});
const savedRevisionSchema = z.number().int().min(0).max(MAX_REVISION);
const userIdSchema = guid;

/** The provider a job of each kind needs. */
type MediaNeed = "image" | "video";

/** Why a character reference can't be generated from this profile now (null: it can). */
function profileProblem(
  character: MediaCharacterRow | null,
  shownRevision: number,
): "CHARACTER_NOT_FOUND" | "PROFILE_CHANGED" | "APPEARANCE_REQUIRED" | null {
  if (!character) return "CHARACTER_NOT_FOUND";
  if (character.profile_revision !== shownRevision) return "PROFILE_CHANGED";
  if (character.appearance.trim() === "") return "APPEARANCE_REQUIRED";
  return null;
}

/** Why a location reference can't be generated from this location now (null: it can). */
function locationProblem(
  location: MediaLocationRow | null,
  shownRevision: number,
): "LOCATION_NOT_FOUND" | "LOCATION_CHANGED" | "DESCRIPTION_REQUIRED" | null {
  if (!location) return "LOCATION_NOT_FOUND";
  if (location.revision !== shownRevision) return "LOCATION_CHANGED";
  if (location.description.trim() === "") return "DESCRIPTION_REQUIRED";
  return null;
}

/** The two pointers a shot has: its approved keyframe (first frame) and its selected take. */
type ShotPointer = "keyframe" | "take";

const SHOT_POINTERS = {
  keyframe: {
    kind: "keyframe",
    mimes: ["image/png", "image/jpeg"],
    refusal: "KEYFRAME_NOT_APPROVABLE",
    set: "media.keyframe_approved",
    cleared: "media.keyframe_cleared",
  },
  take: {
    kind: "video_clip",
    mimes: ["video/mp4"],
    refusal: "TAKE_NOT_SELECTABLE",
    set: "media.take_selected",
    cleared: "media.take_cleared",
  },
} as const satisfies Record<
  ShotPointer,
  { kind: MediaJobKind; mimes: readonly string[]; refusal: MediaErrorCode; set: string; cleared: string }
>;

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

const TIMES_OF_DAY: ReadonlySet<string> = new Set(["day", "night", "dawn", "dusk", "continuous"]);

/** The scene's time of day as the stored script has it, or null (the keyframe then names none). */
function sceneTimeOfDay(content: unknown, sceneNumber: number): string | null {
  const scenes = (content as { scenes?: unknown } | null)?.scenes;
  if (!Array.isArray(scenes)) return null;
  const scene = scenes.find((candidate) => (candidate as { number?: unknown } | null)?.number === sceneNumber) as
    | { timeOfDay?: unknown }
    | undefined;
  return typeof scene?.timeOfDay === "string" && TIMES_OF_DAY.has(scene.timeOfDay) ? scene.timeOfDay : null;
}

/** The location's notes for a time of day: its day notes by day (dawn and dusk too), its night notes at night. */
function notesFor(location: Pick<MediaLocationRow, "day_notes" | "night_notes">, timeOfDay: string | null): string {
  if (timeOfDay === "night") return location.night_notes;
  if (timeOfDay === "day" || timeOfDay === "dawn" || timeOfDay === "dusk") return location.day_notes;
  return "";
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

  /** The user's invitation (media_access), or null without one. A failed lookup is no access (fail closed). */
  async function accessOf(user: string): Promise<MediaAccess | null> {
    try {
      const access = await repo.getMediaAccess(user);
      return access ? { videoTester: access.videoTester === true } : null;
    } catch (error) {
      logger.error("media.access_check_failed", { userId: user, error });
      return null;
    }
  }

  /** Whether the provider's commercial-use terms are confirmed. Unknown or failing: no (fail closed). */
  function termsConfirmed(provider: string): boolean {
    try {
      return deps.videoTermsConfirmed?.(provider) === true;
    } catch (error) {
      logger.error("media.video_terms_check_failed", { provider, error });
      return false;
    }
  }

  /**
   * Whether the invited user may make clips with this video provider: the
   * local simulator (no provider is called) always; any other only for a
   * video tester or once its commercial-use terms are confirmed (D-1).
   */
  function mayUseVideo(video: VideoProvider, access: MediaAccess): boolean {
    return video.name === SIMULATED_VIDEO_PROVIDER_NAME || access.videoTester || termsConfirmed(video.name);
  }

  /**
   * The gate of every method that creates, changes or starts anything: media
   * is enabled with all four spending caps and a provider for `need`
   * (else MEDIA_UNAVAILABLE), the user is invited (else NO_MEDIA_ACCESS)
   * and, for video, may use the video provider (else NO_VIDEO_ACCESS).
   */
  async function requireMedia(user: string, need: MediaNeed): Promise<{ config: MediaConfig; caps: MediaSpendCaps }> {
    const config = deps.config();
    const provider = need === "video" ? config.providers.video : config.providers.image;
    if (!config.enabled || !config.spendCaps || !provider) throw new MediaError("MEDIA_UNAVAILABLE");
    const access = await accessOf(user);
    if (!access) throw new MediaError("NO_MEDIA_ACCESS");
    if (need === "video" && !mayUseVideo(provider as VideoProvider, access)) throw new MediaError("NO_VIDEO_ACCESS");
    return { config, caps: config.spendCaps };
  }

  /** Whether the invited user can make clips, and with which provider (part of getAvailability). */
  function videoAvailability(config: MediaConfig, access: MediaAccess): MediaVideoAvailability {
    const video = config.providers.video;
    if (!video) return { available: false, reason: "no_video_provider" };
    if (!mayUseVideo(video, access)) return { available: false, reason: "no_video_access" };
    return { available: true, provider: video.name === SIMULATED_VIDEO_PROVIDER_NAME ? "simulated" : "kling" };
  }

  /**
   * Whether media is available to the user (the page's question; the gated
   * methods enforce the same), and whether clips are too. Checks the
   * configuration first, so a page of a deployment with media off reads
   * nothing. Never throws: anything unexpected is "unavailable".
   */
  async function getAvailability(userId: string): Promise<MediaAvailability> {
    try {
      const config = deps.config();
      if (!config.enabled) return { available: false, reason: config.reason ?? "disabled" };
      if (!config.spendCaps) return { available: false, reason: "no_spend_caps" };
      const image = config.providers.image;
      if (!image) return { available: false, reason: "no_image_provider" };
      const user = userIdSchema.safeParse(userId);
      const access = user.success ? await accessOf(user.data) : null;
      if (!access) return { available: false, reason: "no_access" };
      return {
        available: true,
        imageProvider: image.name === SIMULATED_IMAGE_PROVIDER_NAME ? "simulated" : "gemini",
        video: videoAvailability(config, access),
      };
    } catch (error) {
      logger.error("media.availability_failed", { error });
      return { available: false, reason: "disabled" };
    }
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
    await requireMedia(user, "image");
    return ensureProfile(user, storyId, name);
  }

  /**
   * The minors backstop (content rule D-21; lib/visual-bible/minors.ts):
   * never an image or clip of a character the story's current bible makes a
   * minor, or whose saved description describes one (an age under 18, teen
   * words, school clothes) — whatever the prompt says. Refused before
   * anything is claimed or charged (MINOR_CHARACTER). A bible that can't be
   * read leaves the description check.
   */
  async function refuseMinors(user: string, kind: MediaJobKind, storyId: string, characters: readonly MediaCharacterRow[]): Promise<void> {
    if (characters.length === 0) return;
    const record = await deps.stories.findStory(user, storyId);
    const parsed = record?.current_version_id
      ? parseStoryContent(await deps.stories.findVersionContent(user, record.id, record.current_version_id))
      : null;
    const bible = parsed?.success ? parsed.data.bible : null;
    for (const character of characters) {
      const inBible = bible?.characters.find((candidate) => nameKey(candidate.name) === character.name_key) ?? null;
      const reason =
        (bible && inBible ? bibleMakesMinor(bible, inBible) : null) ??
        profileSuggestsMinor({ appearance: character.appearance, wardrobe: character.wardrobe, consistentTraits: character.consistent_traits });
      if (reason) {
        logger.warn("media.minor_refused", { userId: user, kind, characterId: character.id, reason });
        throw new MediaError("MINOR_CHARACTER");
      }
    }
  }

  /** ensureCharacterProfile without the gate (the caller passed it). */
  async function ensureProfile(user: string, storyId: string, name: string): Promise<MediaCharacterRow> {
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
    await requireMedia(user, "image");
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

  /**
   * Saves a character's visual profile from the story page: the profile of
   * the current bible's character `name` (created on first save), saved only
   * while it is still what the page showed — a compare-and-swap on
   * profile_revision. `shownRevision` 0 (the page showed no profile) accepts
   * only an untouched profile (revision 1, nothing saved yet). Anything else
   * → PROFILE_CHANGED: another tab saved meanwhile, and the user reloads
   * rather than overwrite what they haven't seen. Saving doesn't clear the
   * approved reference.
   */
  async function saveCharacterProfile(userId: string, request: SaveCharacterProfileRequest): Promise<MediaCharacterRow> {
    const user = requireUser(userId);
    const profile = characterProfileSchema.safeParse(request?.profile);
    const shown = savedRevisionSchema.safeParse(request?.shownRevision);
    if (!profile.success || !shown.success) throw new MediaError("SAVE_FAILED");
    await requireMedia(user, "image");

    const character = await ensureProfile(user, request.storyId, request.name);
    // The revision the page's profile had: a profile nobody saved yet is revision 1.
    const expected = shown.data === 0 ? 1 : shown.data;
    const untouched = character.appearance === "" && character.wardrobe === "" && character.consistent_traits === "";
    if (character.profile_revision !== expected || (shown.data === 0 && !untouched)) throw new MediaError("PROFILE_CHANGED");

    // Compare-and-swap on the shown revision: a save that lands meanwhile wins, and this one is refused.
    const saved = await repo.updateCharacterProfile(user, character.id, expected, profile.data);
    if (saved) return saved;
    // Saved concurrently (another tab) between the read and the write — or gone with its story.
    const now = await repo.findCharacter(user, character.id);
    throw new MediaError(now ? "PROFILE_CHANGED" : "CHARACTER_NOT_FOUND");
  }

  /**
   * Makes one of the character's reference images its approved reference
   * (keyframes use it, P1.3): only a ready character_reference image the
   * user owns that was generated for this character (else
   * REFERENCE_NOT_APPROVABLE; the database enforces the same). Replaces an
   * earlier approval; the profile revision doesn't change. Approving the
   * image that already is the approved reference writes nothing and reports
   * `changed: false` (the caller records an approval only when it changed).
   */
  async function approveReference(userId: string, characterId: string, assetId: string): Promise<ReferenceApproval> {
    const user = requireUser(userId);
    const id = guid.safeParse(characterId);
    const asset = guid.safeParse(assetId);
    await requireMedia(user, "image");
    if (!id.success) throw new MediaError("CHARACTER_NOT_FOUND");
    if (!asset.success) throw new MediaError("REFERENCE_NOT_APPROVABLE");

    const character = await repo.findCharacter(user, id.data);
    if (!character) throw new MediaError("CHARACTER_NOT_FOUND");
    const image = await repo.findAsset(user, asset.data);
    if (
      !image ||
      image.user_id !== user ||
      image.status !== "ready" ||
      image.kind !== "character_reference" ||
      image.character_id !== character.id ||
      (image.mime !== "image/png" && image.mime !== "image/jpeg")
    ) {
      throw new MediaError("REFERENCE_NOT_APPROVABLE");
    }
    // Already the approved reference (another tab, a double submit): nothing to change.
    if (character.approved_asset_id === image.id) return { character, changed: false };
    return { character: await setReference(user, character.id, image.id), changed: true };
  }

  /** Clears the character's approved reference (nothing to clear: returns it as it is). */
  async function clearReference(userId: string, characterId: string): Promise<MediaCharacterRow> {
    const user = requireUser(userId);
    const id = guid.safeParse(characterId);
    await requireMedia(user, "image");
    if (!id.success) throw new MediaError("CHARACTER_NOT_FOUND");
    const character = await repo.findCharacter(user, id.data);
    if (!character) throw new MediaError("CHARACTER_NOT_FOUND");
    if (character.approved_asset_id === null) return character;
    return setReference(user, character.id, null);
  }

  async function setReference(user: string, characterId: string, assetId: string | null): Promise<MediaCharacterRow> {
    let updated: MediaCharacterRow | null;
    try {
      updated = await repo.approveReference(user, characterId, assetId);
    } catch (error) {
      // The image stopped being approvable between the check and the write (e.g. it was deleted).
      if (isMediaRuleError(error) && error.hint === "media_asset_pointer") {
        throw new MediaError("REFERENCE_NOT_APPROVABLE", { cause: error });
      }
      logger.error("media.reference_save_failed", { characterId, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    if (!updated) throw new MediaError("CHARACTER_NOT_FOUND");
    logger.info(assetId ? "media.reference_approved" : "media.reference_cleared", { characterId, userId: user });
    return updated;
  }

  // ---------------------------------------------------------------- locations (R-15 phase 3)

  /**
   * Makes one of the location's reference images its approved reference
   * (keyframes use it, phase 4): only a ready location_reference image the
   * user owns that was generated for this location (else
   * LOCATION_REFERENCE_NOT_APPROVABLE; the database enforces the same).
   * Replaces an earlier approval; the location's revision doesn't change.
   * Approving the image that already is the approved reference writes
   * nothing and reports `changed: false`.
   */
  async function approveLocationReference(userId: string, locationId: string, assetId: string): Promise<LocationReferenceApproval> {
    const user = requireUser(userId);
    const id = guid.safeParse(locationId);
    const asset = guid.safeParse(assetId);
    await requireMedia(user, "image");
    if (!id.success) throw new MediaError("LOCATION_NOT_FOUND");
    if (!asset.success) throw new MediaError("LOCATION_REFERENCE_NOT_APPROVABLE");

    const location = await repo.findLocation(user, id.data);
    if (!location) throw new MediaError("LOCATION_NOT_FOUND");
    const image = await repo.findAsset(user, asset.data);
    if (
      !image ||
      image.user_id !== user ||
      image.status !== "ready" ||
      image.kind !== "location_reference" ||
      image.location_id !== location.id ||
      (image.mime !== "image/png" && image.mime !== "image/jpeg")
    ) {
      throw new MediaError("LOCATION_REFERENCE_NOT_APPROVABLE");
    }
    // Already the approved reference (another tab, a double submit): nothing to change.
    if (location.approved_asset_id === image.id) return { location, changed: false };
    return { location: await setLocationReference(user, location.id, image.id), changed: true };
  }

  /** Clears the location's approved reference (nothing to clear: returns it as it is). */
  async function clearLocationReference(userId: string, locationId: string): Promise<MediaLocationRow> {
    const user = requireUser(userId);
    const id = guid.safeParse(locationId);
    await requireMedia(user, "image");
    if (!id.success) throw new MediaError("LOCATION_NOT_FOUND");
    const location = await repo.findLocation(user, id.data);
    if (!location) throw new MediaError("LOCATION_NOT_FOUND");
    if (location.approved_asset_id === null) return location;
    return setLocationReference(user, location.id, null);
  }

  async function setLocationReference(user: string, locationId: string, assetId: string | null): Promise<MediaLocationRow> {
    let updated: MediaLocationRow | null;
    try {
      updated = await repo.approveLocationReference(user, locationId, assetId);
    } catch (error) {
      // The image stopped being approvable between the check and the write (e.g. it was deleted).
      if (isMediaRuleError(error) && error.hint === "media_asset_pointer") {
        throw new MediaError("LOCATION_REFERENCE_NOT_APPROVABLE", { cause: error });
      }
      logger.error("media.location_reference_save_failed", { locationId, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    // Removed (or merged away) since the read.
    if (!updated) throw new MediaError("LOCATION_NOT_FOUND");
    logger.info(assetId ? "media.location_reference_approved" : "media.location_reference_cleared", { locationId, userId: user });
    return updated;
  }

  // ---------------------------------------------------------------- shots

  /**
   * A shot of one scene of an exact, completed, generated script version
   * (D-9; the database checks the pin again and never lets it change), with
   * up to three of the story's characters (fixed from now on). Gated like
   * every other create (media available with an image provider — a shot's
   * first job is its keyframe — and the user invited), before anything is
   * read. It goes after the scene's other shots (positions stay unique even
   * after a shot was removed).
   */
  async function createShot(userId: string, input: CreateShotInput): Promise<MediaShotRow> {
    const user = requireUser(userId);
    await requireMedia(user, "image");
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
    await requireStoryLocation(user, shot.locationId ?? null, version.storyId);

    const shots = await repo.listShots(user, version.id);
    if (shots.length >= MEDIA_LIMITS.shotsPerVersion) throw new MediaError("SHOT_LIMIT");
    const position = shots
      .filter((existing) => existing.scene_number === shot.sceneNumber)
      .reduce((next, existing) => Math.max(next, existing.position + 1), 0);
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
        locationId: shot.locationId ?? null,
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

  /** A shot's location must be one of its story's (else LOCATION_NOT_FOUND); null is none. */
  async function requireStoryLocation(user: string, locationId: string | null, storyId: string): Promise<void> {
    if (locationId === null) return;
    const location = await repo.findLocation(user, locationId);
    if (!location || location.story_id !== storyId) throw new MediaError("LOCATION_NOT_FOUND");
  }

  /**
   * Edits a shot's direction (prompt, clip length, sound, location) from the page: a
   * compare-and-swap on the revision the page showed (`shotRevision`) — a
   * stale page is refused (SHOT_CHANGED) instead of overwriting another
   * tab's edit, and the database moves the revision on. Jobs already started
   * keep the input they were started with; the approved keyframe and the
   * selected take stay. Saving the direction it already has writes nothing.
   */
  async function updateShot(userId: string, input: UpdateShotInput): Promise<MediaShotRow> {
    const user = requireUser(userId);
    await requireMedia(user, "image");
    const parsed = updateShotSchema.safeParse(input);
    if (!parsed.success) throw new MediaError("SAVE_FAILED");
    const { shotId, shotRevision, locationId, ...rest } = parsed.data;

    const shot = await repo.findShot(user, shotId);
    if (!shot) throw new MediaError("SHOT_NOT_FOUND");
    if (shot.revision !== shotRevision) throw new MediaError("SHOT_CHANGED");
    // A form without the location field (the page couldn't read the locations) keeps the shot's: never cleared by omission.
    const direction = { ...rest, locationId: locationId === undefined ? shot.location_id : locationId };
    if (
      shot.prompt === direction.prompt &&
      shot.duration_seconds === direction.durationSeconds &&
      shot.audio_mode === direction.audioMode &&
      shot.location_id === direction.locationId
    ) {
      return shot;
    }
    if (direction.locationId !== shot.location_id) await requireStoryLocation(user, direction.locationId, shot.story_id);

    let saved: MediaShotRow | null;
    try {
      saved = await repo.updateShot(user, shot.id, shotRevision, direction);
    } catch (error) {
      logger.error("media.shot_update_failed", { shotId: shot.id, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    if (saved) {
      logger.info("media.shot_updated", { shotId: shot.id, userId: user, revision: saved.revision });
      return saved;
    }
    // Edited concurrently (another tab) between the read and the write — or gone.
    const now = await repo.findShot(user, shot.id);
    throw new MediaError(now ? "SHOT_CHANGED" : "SHOT_NOT_FOUND");
  }

  /**
   * Removes a shot nothing was ever generated for (no jobs in any state —
   * else SHOT_IN_USE: its jobs, files and charges keep pointing at it; add
   * a new shot instead). The database decides a race with a start.
   */
  async function removeShot(userId: string, shotId: string): Promise<void> {
    const user = requireUser(userId);
    await requireMedia(user, "image");
    const id = guid.safeParse(shotId);
    if (!id.success) throw new MediaError("SHOT_NOT_FOUND");

    let removal: ShotRemoval;
    try {
      removal = await repo.removeShot(user, id.data);
    } catch (error) {
      logger.error("media.shot_remove_failed", { shotId: id.data, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    if (removal === "not_found") throw new MediaError("SHOT_NOT_FOUND");
    if (removal === "in_use") throw new MediaError("SHOT_IN_USE");
    logger.info("media.shot_removed", { shotId: id.data, userId: user });
  }

  /**
   * Makes one of the shot's keyframes its approved first frame (clips start
   * from it), or clears it with null: only a ready keyframe image the user
   * owns that was generated for this shot (else KEYFRAME_NOT_APPROVABLE; the
   * database enforces the same). Free; the revision doesn't change. The
   * keyframe that already is the approved one (or clearing nothing) writes
   * nothing and reports `changed: false`.
   */
  function approveKeyframe(userId: string, shotId: string, assetId: string | null): Promise<ShotPointerChange> {
    return setShotPointer(userId, shotId, assetId, "keyframe");
  }

  /**
   * Makes one of the shot's clips its selected take, or clears it with null:
   * only a ready clip the user owns that was generated for this shot (else
   * TAKE_NOT_SELECTABLE). Free; same rules as approveKeyframe.
   */
  function selectTake(userId: string, shotId: string, assetId: string | null): Promise<ShotPointerChange> {
    return setShotPointer(userId, shotId, assetId, "take");
  }

  async function setShotPointer(
    userId: string,
    shotId: string,
    assetId: string | null,
    pointer: ShotPointer,
  ): Promise<ShotPointerChange> {
    const rule = SHOT_POINTERS[pointer];
    const user = requireUser(userId);
    const id = guid.safeParse(shotId);
    // Only an explicit null clears: anything else must be an asset id.
    const asset = assetId === null ? null : guid.safeParse(assetId);
    await requireMedia(user, "image");
    if (!id.success) throw new MediaError("SHOT_NOT_FOUND");
    if (asset && !asset.success) throw new MediaError(rule.refusal);

    const shot = await repo.findShot(user, id.data);
    if (!shot) throw new MediaError("SHOT_NOT_FOUND");
    let target: string | null = null;
    if (asset) {
      const row = await repo.findAsset(user, asset.data);
      if (
        !row ||
        row.user_id !== user ||
        row.status !== "ready" ||
        row.kind !== rule.kind ||
        row.shot_id !== shot.id ||
        !(rule.mimes as readonly string[]).includes(row.mime)
      ) {
        throw new MediaError(rule.refusal);
      }
      target = row.id;
    }
    const current = pointer === "keyframe" ? shot.keyframe_asset_id : shot.selected_take_asset_id;
    // Already so (another tab, a double submit): nothing to change.
    if (current === target) return { shot, changed: false };

    let updated: MediaShotRow | null;
    try {
      updated =
        pointer === "keyframe" ? await repo.approveKeyframe(user, shot.id, target) : await repo.selectTake(user, shot.id, target);
    } catch (error) {
      // The asset stopped being usable between the check and the write (e.g. it was deleted).
      if (isMediaRuleError(error) && error.hint === "media_asset_pointer") throw new MediaError(rule.refusal, { cause: error });
      logger.error("media.shot_pointer_save_failed", { shotId: shot.id, pointer, error });
      throw new MediaError("SAVE_FAILED", { cause: error });
    }
    if (!updated) throw new MediaError("SHOT_NOT_FOUND");
    logger.info(target ? rule.set : rule.cleared, { shotId: shot.id, userId: user });
    return { shot: updated, changed: true };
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

  async function planLocationReference(config: MediaConfig, location: MediaLocationRow): Promise<JobPlan> {
    const image = config.providers.image;
    if (!image) throw new MediaError("MEDIA_UNAVAILABLE");
    const input: ImageJobInput = {
      v: MEDIA_JOB_INPUT_VERSION,
      storyId: location.story_id,
      prompt: buildLocationReferencePrompt({ name: location.name, description: location.description, dayNotes: location.day_notes }),
      promptVersion: MEDIA_PROMPT_VERSION,
      size: MEDIA_IMAGE_SIZE,
      references: [],
    };
    return {
      input,
      cost: mediaJobCost({ kind: "location_reference" }),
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
    // The shot's location (phase 4): its text, the notes for the scene's time of day, and its approved image (optional).
    let location: KeyframeLocation | null = null;
    if (shot.location_id) {
      const row = await repo.findLocation(userId, shot.location_id);
      if (!row || row.story_id !== shot.story_id) throw new MediaError("LOCATION_NOT_FOUND");
      const version = await repo.findEpisodeVersion(userId, shot.episode_version_id);
      const timeOfDay = version ? sceneTimeOfDay(version.content, shot.scene_number) : null;
      const plate = row.approved_asset_id
        ? inputFile(await repo.findAsset(userId, row.approved_asset_id), (asset) => asset.kind === "location_reference" && asset.location_id === row.id)
        : null;
      if (plate) references.push(plate);
      location = { name: row.name, description: row.description, timeOfDay, notes: notesFor(row, timeOfDay), withReference: plate !== null };
    }
    const input: ImageJobInput = {
      v: MEDIA_JOB_INPUT_VERSION,
      storyId: shot.story_id,
      prompt: buildKeyframePrompt({ shot: shot.prompt, characterNames: names, location }),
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

  /**
   * Right after a keyframe or clip was claimed (its input frozen from the
   * reads before): the shot is still at the revision the page showed (else
   * SHOT_CHANGED), it still starts from what the input froze — the same
   * approved references or keyframe, so planning again gives the same input
   * and cost (else the planning error, e.g. REFERENCE_REQUIRED /
   * KEYFRAME_REQUIRED, or SHOT_CHANGED for an approval changed in another
   * tab) — and, for a clip, the user may still use the video provider (else
   * NO_VIDEO_ACCESS or the gate's other refusals). Any refusal undoes the
   * (uncharged) claim; edits after this point don't change the job.
   */
  async function recheckShotClaim(
    user: string,
    kind: MediaJobKind,
    shot: MediaShotRow,
    shotRevision: number,
    config: MediaConfig,
    plan: JobPlan,
    jobId: string,
  ): Promise<void> {
    let refusal: MediaError | null = null;
    try {
      if (kind === "video_clip") await requireMedia(user, "video");
      const latest = await repo.findShot(user, shot.id);
      if (!latest) {
        refusal = new MediaError("SHOT_NOT_FOUND");
      } else if (latest.revision !== shotRevision) {
        refusal = new MediaError("SHOT_CHANGED");
      } else {
        const again = kind === "keyframe" ? await planKeyframe(user, config, latest) : await planClip(user, config, latest);
        if (JSON.stringify(again.input) !== JSON.stringify(plan.input) || again.cost !== plan.cost) {
          refusal = new MediaError("SHOT_CHANGED");
        }
      }
    } catch (error) {
      if (isMediaError(error)) {
        refusal = error;
      } else {
        logger.error("media.shot_recheck_failed", { jobId, error });
        refusal = new MediaError("START_FAILED", { cause: error });
      }
    }
    if (refusal) {
      await deleteClaim(jobId);
      throw refusal;
    }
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
    // A reference is generated from the profile (or the location) the page showed, a keyframe or clip from
    // the shot's direction the page showed: the revision is required.
    const ofShot = kind === "keyframe" || kind === "video_clip";
    if (!ofShot && parsed.data.shownRevision === undefined) throw new MediaError("START_FAILED");
    if (ofShot && parsed.data.shotRevision === undefined) throw new MediaError("START_FAILED");
    const shownRevision = parsed.data.shownRevision ?? 0;
    const shotRevision = parsed.data.shotRevision ?? 0;

    // The same submission again (double click, retry, a dropped answer): the same job, no second charge.
    // Answered before the gate — it starts nothing, and a retry of a start that was charged must get its
    // job back even after media was switched off or the user's access withdrawn (never MEDIA_UNAVAILABLE's
    // "you haven't been charged"). The lookup is scoped to the user.
    const early = await replayed(user, requestId);
    if (early) return early;

    // Available for the kind (enabled, all four spending caps, a provider), the user invited and, for a clip,
    // allowed to use the video provider — fail closed, before anything else is read or written.
    const { config, caps } = await requireMedia(user, kind === "video_clip" ? "video" : "image");

    // Ownership: the subject is the user's (non-owners get "not found").
    const character = kind === "character_reference" ? await repo.findCharacter(user, subjectId) : null;
    const location = kind === "location_reference" ? await repo.findLocation(user, subjectId) : null;
    const shot = ofShot ? await repo.findShot(user, subjectId) : null;
    if (kind === "character_reference" && !character) throw new MediaError("CHARACTER_NOT_FOUND");
    if (kind === "location_reference" && !location) throw new MediaError("LOCATION_NOT_FOUND");
    if (ofShot && !shot) throw new MediaError("SHOT_NOT_FOUND");

    // A claim a start request left behind would hold the subject's one active slot.
    await settleUnfinished(user);

    // A twin of this submission claimed since the first lookup (concurrent duplicates): replay it.
    const replay = await replayed(user, requestId);
    if (replay) return replay;

    // A reference of the description the page showed (not one saved in another tab since), and never of a name alone.
    if (character) {
      const problem = profileProblem(character, shownRevision);
      if (problem) throw new MediaError(problem);
    }
    // A location's reference of the text the page showed, and never of a name alone.
    if (location) {
      const problem = locationProblem(location, shownRevision);
      if (problem) throw new MediaError(problem);
    }
    // A keyframe or clip of the direction the page showed (not one edited in another tab since).
    if (shot && shot.revision !== shotRevision) throw new MediaError("SHOT_CHANGED");
    // Never an image or clip of a character the story or their description makes a minor.
    if (character) await refuseMinors(user, kind, character.story_id, [character]);
    if (shot) await refuseMinors(user, kind, shot.story_id, await repo.findCharacters(user, await repo.findShotCharacterIds(user, shot.id)));

    const plan =
      kind === "character_reference"
        ? await planCharacterReference(config, character as MediaCharacterRow)
        : kind === "location_reference"
          ? await planLocationReference(config, location as MediaLocationRow)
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
      locationId: location?.id ?? null,
      creditsCharged: plan.cost,
      estimateUsdMicros: plan.estimateUsdMicros,
      provider: plan.provider.name,
      model: plan.provider.model,
      priceVersion: plan.provider.priceVersion,
      input: plan.input as unknown as Json,
    });
    if (claimed === SUBJECT_BUSY || claimed === STORY_BUSY || !claimed) {
      // The same submission claimed concurrently: replay it (a retried request id is never refused by a limit).
      const existing = await replayed(user, requestId);
      if (existing) return existing;
      if (claimed === SUBJECT_BUSY) throw new MediaError("GENERATION_IN_PROGRESS");
      if (claimed === STORY_BUSY) {
        // The story already has MEDIA_LIMITS.inFlightPerStory jobs in progress: nothing was claimed or charged.
        logger.warn("media.story_busy", { userId: user, kind, storyId: character?.story_id ?? shot?.story_id ?? location?.story_id });
        throw new MediaError("STORY_BUSY");
      }
      throw new MediaError("START_FAILED");
    }
    const jobId = claimed.id;

    // The profile check ran before the claim, whose input froze the profile as read then: check again
    // and undo the (uncharged) claim if it was saved meanwhile. Saves after this point don't change
    // this job (its input is frozen).
    if (character) {
      let latest: MediaCharacterRow | null;
      try {
        latest = await repo.findCharacter(user, character.id);
      } catch (error) {
        logger.error("media.profile_recheck_failed", { jobId, error });
        await deleteClaim(jobId);
        throw new MediaError("START_FAILED", { cause: error });
      }
      const problem = profileProblem(latest, shownRevision);
      if (problem) {
        await deleteClaim(jobId);
        throw new MediaError(problem);
      }
    }
    // The same for a location: its text, saved meanwhile in another tab, undoes the claim.
    if (location) {
      let latest: MediaLocationRow | null;
      try {
        latest = await repo.findLocation(user, location.id);
      } catch (error) {
        logger.error("media.location_recheck_failed", { jobId, error });
        await deleteClaim(jobId);
        throw new MediaError("START_FAILED", { cause: error });
      }
      const problem = locationProblem(latest, shownRevision);
      if (problem) {
        await deleteClaim(jobId);
        throw new MediaError(problem);
      }
    }
    // The same for a shot: its direction, what the frozen input starts from, and (a clip) the video gate.
    if (shot) await recheckShotClaim(user, kind, shot, shotRevision, config, plan, jobId);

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
    getAvailability,
    ensureCharacterProfile,
    updateCharacterProfile,
    saveCharacterProfile,
    approveReference,
    clearReference,
    approveLocationReference,
    clearLocationReference,
    createShot,
    updateShot,
    removeShot,
    approveKeyframe,
    selectTake,
    getOwnedAsset,
    startJob,
    cancelJob,
    settleUnfinished,
  };
}

export type MediaService = ReturnType<typeof createMediaService>;

/**
 * The production terms check (MediaServiceDeps.videoTermsConfirmed): only
 * Kling has a terms flag (KLING_COMMERCIAL_TERMS_CONFIRMED, parsed strictly
 * by lib/media/config.ts). Any other provider name — a future adapter
 * included — has none, so its clips stay with video testers until it gets
 * its own.
 */
export function productionVideoTermsConfirmed(provider: string): boolean {
  return provider === KLING_PROVIDER_NAME && isKlingTermsConfirmed();
}

let defaultService: MediaService | null = null;

/**
 * The production media service: service-role DB, credit service, media quota,
 * configuration (its providers included) and the Kling terms flag.
 */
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
      videoTermsConfirmed: productionVideoTermsConfirmed,
    });
  }
  return defaultService;
}
