import "server-only";

import { requireUser } from "@/lib/auth/session";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { MediaJobStatus } from "@/lib/media/repository";
import { storyIdSchema } from "@/lib/validation/story";

/**
 * The signed-in user's character visual profiles, reference images and
 * reference jobs of one story, read through their own RLS client (users see
 * only their own rows). Only granted columns are selected: media_jobs and
 * media_assets hide their provider, model, cost, request, input, storage
 * bucket, path and checksum columns from users (supabase/migrations/*_media.sql),
 * and a select of a hidden column fails. Every read here may follow a write in
 * the same request (a server action re-renders the page), so none is memoized.
 * All writes go through the media service (lib/media/service.ts).
 */

/** A character's visual layer (identity stays in the story bible). */
export type CharacterMediaProfile = {
  id: string;
  storyId: string;
  /** lower(btrim(displayName)): how the profile is matched to a bible character. */
  nameKey: string;
  displayName: string;
  linkedStoryVersionId: string | null;
  appearance: string;
  wardrobe: string;
  consistentTraits: string;
  approvedAssetId: string | null;
  /** Bumped by every save; the page sends it back so a stale page can't overwrite or generate from it. */
  profileRevision: number;
  createdAt: string;
  updatedAt: string;
};

/** A ready reference image of the character (served by GET /api/media/assets/[id]). */
export type CharacterReferenceImage = {
  id: string;
  characterId: string;
  jobId: string | null;
  mime: string;
  width: number;
  height: number;
  createdAt: string;
};

/** A character-reference job as the user may see it (no provider, cost, input or scheduling). */
export type CharacterMediaJob = {
  id: string;
  characterId: string;
  status: MediaJobStatus;
  creditsCharged: number;
  creditsRefunded: boolean;
  submittedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  errorRetryable: boolean | null;
  outputAssetId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CharacterMedia = {
  profile: CharacterMediaProfile;
  /** Ready reference images, newest first. */
  references: CharacterReferenceImage[];
  /** The newest reference job (an active one, when there is one, is always the newest). */
  latestJob: CharacterMediaJob | null;
  /**
   * Reference jobs that count toward MEDIA_LIMITS.regenerationsPerSubject
   * (active or succeeded — failed and cancelled ones are refunded and don't
   * count), as the server counts them before a start.
   */
  generationsUsed: number;
};

// Granted to authenticated (supabase/migrations/20261010134700_media.sql). Never select "*".
const CHARACTER_COLUMNS =
  "id, story_id, name_key, display_name, linked_story_version_id, appearance, wardrobe, consistent_traits, approved_asset_id, profile_revision, created_at, updated_at" as const;
const ASSET_COLUMNS = "id, character_id, job_id, mime, width, height, created_at" as const;
const JOB_COLUMNS =
  "id, character_id, status, credits_charged, credits_refunded, submitted_at, completed_at, error_code, error_retryable, output_asset_id, created_at, updated_at" as const;

/** Profiles read per story (the media repository's listCharacters bound). */
export const MAX_STORY_PROFILES = 100;
/** Rows per character for counted jobs and ready references (the regeneration limit, plus room for a race). */
const ROWS_PER_CHARACTER = MEDIA_LIMITS.regenerationsPerSubject + 1;
/** Failed and cancelled jobs read in one scan; characters it misses are looked up one by one. */
export const ENDED_JOBS_SCAN = 100;

/** Not finished: holds the character's one active slot (lib/media/repository.ts ACTIVE_JOB_STATUSES). */
const ACTIVE_STATUSES = ["claimed", "queued", "running", "provider_processing", "reconciling"] as const;
/** What the regeneration limit counts (lib/media/repository.ts countSubjectJobs). */
const COUNTED_STATUSES = [...ACTIVE_STATUSES, "succeeded"] as const;
const ENDED_STATUSES = ["failed", "cancelled"] as const;
const IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/jpeg"]);

type CharacterRow = {
  id: string;
  story_id: string;
  name_key: string;
  display_name: string;
  linked_story_version_id: string | null;
  appearance: string;
  wardrobe: string;
  consistent_traits: string;
  approved_asset_id: string | null;
  profile_revision: number;
  created_at: string;
  updated_at: string;
};

type AssetRow = {
  id: string;
  character_id: string | null;
  job_id: string | null;
  mime: string;
  width: number;
  height: number;
  created_at: string;
};

type JobRow = {
  id: string;
  character_id: string | null;
  status: string;
  credits_charged: number;
  credits_refunded: boolean;
  submitted_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_retryable: boolean | null;
  output_asset_id: string | null;
  created_at: string;
  updated_at: string;
};

/** A fresh signal: the read is never served from Next.js request memoization. */
const fresh = () => new AbortController().signal;

function databaseError(operation: string, error: unknown, context: Record<string, unknown>): AppError {
  logger.error(`media.${operation}_failed`, { ...context, error });
  return new AppError("DATABASE", { cause: error });
}

function toProfile(row: CharacterRow): CharacterMediaProfile {
  return {
    id: row.id,
    storyId: row.story_id,
    nameKey: row.name_key,
    displayName: row.display_name,
    linkedStoryVersionId: row.linked_story_version_id,
    appearance: row.appearance,
    wardrobe: row.wardrobe,
    consistentTraits: row.consistent_traits,
    approvedAssetId: row.approved_asset_id,
    profileRevision: row.profile_revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toJob(row: JobRow): CharacterMediaJob | null {
  if (!row.character_id) return null;
  return {
    id: row.id,
    characterId: row.character_id,
    status: row.status as MediaJobStatus,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    submittedAt: row.submitted_at,
    completedAt: row.completed_at,
    errorCode: row.error_code,
    errorRetryable: row.error_retryable,
    outputAssetId: row.output_asset_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Newer first: by creation time, then id (a stable order for equal times). */
function newer(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): boolean {
  const at = Date.parse(a.createdAt);
  const bt = Date.parse(b.createdAt);
  return at !== bt ? at > bt : a.id > b.id;
}

/**
 * The visual profiles of the story's characters (every profile the user
 * saved for it, oldest first — the page decides which are in the current
 * bible), each with its ready reference images, newest reference job and the
 * number of generations the regeneration limit counts. Empty for an invalid id
 * or a story that isn't the user's. Throws AppError("DATABASE") on a failed read.
 */
export async function listStoryCharacterMedia(storyId: string): Promise<CharacterMedia[]> {
  if (!storyIdSchema.safeParse(storyId).success) return [];
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId };

  const characters = await supabase
    .from("media_characters")
    .select(CHARACTER_COLUMNS)
    .eq("story_id", storyId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_STORY_PROFILES)
    .abortSignal(fresh());
  if (characters.error) throw databaseError("list_characters", characters.error, context);
  const profiles = (characters.data as CharacterRow[]).map(toProfile);
  if (profiles.length === 0) return [];
  const ids = profiles.map((profile) => profile.id);

  const jobsOf = () =>
    supabase.from("media_jobs").select(JOB_COLUMNS).eq("user_id", user.id).eq("kind", "character_reference");

  const [assets, counted, ended] = await Promise.all([
    supabase
      .from("media_assets")
      .select(ASSET_COLUMNS)
      .eq("user_id", user.id)
      .eq("story_id", storyId)
      .eq("kind", "character_reference")
      .eq("status", "ready")
      .in("character_id", ids)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ids.length * ROWS_PER_CHARACTER)
      .abortSignal(fresh()),
    jobsOf()
      .in("character_id", ids)
      .in("status", [...COUNTED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ids.length * ROWS_PER_CHARACTER)
      .abortSignal(fresh()),
    jobsOf()
      .in("character_id", ids)
      .in("status", [...ENDED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ENDED_JOBS_SCAN)
      .abortSignal(fresh()),
  ]);
  if (assets.error) throw databaseError("list_references", assets.error, context);
  if (counted.error) throw databaseError("list_jobs", counted.error, context);
  if (ended.error) throw databaseError("list_jobs", ended.error, context);

  const jobs = [...(counted.data as JobRow[]), ...(ended.data as JobRow[])]
    .map(toJob)
    .filter((job): job is CharacterMediaJob => job !== null);

  // The scan of failed/cancelled jobs was cut short: a character it found
  // nothing for may still have an older one newer than its last counted job.
  if ((ended.data as JobRow[]).length >= ENDED_JOBS_SCAN) {
    const found = new Set(jobs.filter((job) => job.status === "failed" || job.status === "cancelled").map((job) => job.characterId));
    const missing = ids.filter((id) => !found.has(id));
    const lookups = await Promise.all(
      missing.map((id) =>
        jobsOf()
          .eq("character_id", id)
          .in("status", [...ENDED_STATUSES])
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .abortSignal(fresh())
          .maybeSingle(),
      ),
    );
    for (const lookup of lookups) {
      if (lookup.error) throw databaseError("list_jobs", lookup.error, context);
      const job = lookup.data ? toJob(lookup.data as JobRow) : null;
      if (job) jobs.push(job);
    }
  }

  const references = new Map<string, CharacterReferenceImage[]>();
  for (const row of assets.data as AssetRow[]) {
    if (!row.character_id || !IMAGE_MIMES.has(row.mime)) continue;
    const list = references.get(row.character_id) ?? [];
    list.push({
      id: row.id,
      characterId: row.character_id,
      jobId: row.job_id,
      mime: row.mime,
      width: row.width,
      height: row.height,
      createdAt: row.created_at,
    });
    references.set(row.character_id, list);
  }

  const latest = new Map<string, CharacterMediaJob>();
  const used = new Map<string, number>();
  for (const job of jobs) {
    const current = latest.get(job.characterId);
    if (!current || newer(job, current)) latest.set(job.characterId, job);
    if ((COUNTED_STATUSES as readonly string[]).includes(job.status)) {
      used.set(job.characterId, (used.get(job.characterId) ?? 0) + 1);
    }
  }

  return profiles.map((profile) => ({
    profile,
    references: references.get(profile.id) ?? [],
    latestJob: latest.get(profile.id) ?? null,
    generationsUsed: used.get(profile.id) ?? 0,
  }));
}
