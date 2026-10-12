/**
 * Shared set-up for the media integration tests (M11 P1.1–P1.4): throwaway
 * users with credits (and, unless a test says otherwise, a media_access
 * invitation as a video tester), stories and completed script versions
 * written as the text tools would, and a "rig" that wires the REAL media
 * service and worker — service-role repository, credit service, media quota,
 * Supabase Storage, the production video-terms check — to fake providers
 * (tests/support/fake-media.ts), or to the local simulators
 * (lib/media/providers/simulated-image.ts / simulated-video.ts, no network
 * either). No provider is ever called over the network and no key is
 * needed: the suite also blanks every provider setting (GEMINI_API_KEY, the
 * KLING_* settings, MEDIA_DEV_SIMULATED: NO_REAL_PROVIDER_ENV), so
 * getMediaProviders() can't wire anything real — no Gemini or Kling adapter
 * is ever constructed.
 *
 * Isolation: the worker leases due jobs from the whole local database, so a
 * rig only works on the jobs of the users it was told about (`own()`): any
 * other job it leases is handed straight back (lease released, nothing else
 * changed). Each rig has its own provider names, so provider concurrency
 * slots never count another test's clips.
 *
 * Not a test file (vitest collects only *.test.ts).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { deductCredits, grantCredits, initializeCredits, refundCredits } from "@/lib/credits/service";
import { getMediaConfig, type MediaConfig } from "@/lib/media/config";
import { createMediaQuota, getMediaQuota, type MediaQuota } from "@/lib/media/quota";
import {
  createMediaRepository,
  type MediaAssetRow,
  type MediaJobRow,
  type MediaRepository,
  type WorkerJobStatus,
} from "@/lib/media/repository";
import type { ImageProvider, VideoProvider } from "@/lib/media/providers/types";
import { createMediaService, productionVideoTermsConfirmed, type MediaServiceDeps } from "@/lib/media/service";
import { MEDIA_BUCKET, createSupabaseMediaStorage, mediaPath, type MediaStorage } from "@/lib/media/storage";
import { runMediaWorker, type MediaTimings, type MediaWorkerDeps, type MediaWorkerSummary } from "@/lib/media/worker";
import { consumeRateLimitStrict, isRateLimitedStrict, userSubject } from "@/lib/rate-limit";
import { createStoryRepository } from "@/lib/stories/repository";
import type { Database, Json } from "@/types/database";

import { sampleEpisodeScript, sampleStoryBible } from "../support/fake-ai";
import { FakeImageProvider, FakeVideoProvider, fakeMediaProviders, mp4Bytes, pngBytes } from "../support/fake-media";

export const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
export const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const isLocal = (() => {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
})();
/** Local stack only (never a hosted project): these tests write Storage objects and spend rows. */
export const runnable = Boolean(url && anonKey && serviceKey) && isLocal;

export const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } } as const;

/** Credits each test user gets on top of the signup credits (clips cost 75–160). */
export const TOP_UP = 1_000;

/** Spending caps the rig reads from the environment (decimal USD), roomy unless a test says otherwise. */
export const ROOMY_CAP_ENV = {
  MEDIA_ENABLED: "true",
  MEDIA_SPEND_USER_DAILY_USD: "50",
  MEDIA_SPEND_USER_MONTHLY_USD: "500",
  // The global sums count every reservation of the day in the local database (earlier runs too).
  MEDIA_SPEND_GLOBAL_DAILY_USD: "100000",
  MEDIA_SPEND_GLOBAL_MONTHLY_USD: "100000",
} as const;

/**
 * Settings that would wire a real provider (or the simulators) through
 * getMediaProviders(), or confirm Kling's terms, blanked for every test: the
 * rig injects its providers, and nothing in this suite may ever construct the
 * Gemini or Kling adapter.
 */
export const NO_REAL_PROVIDER_ENV = {
  GEMINI_API_KEY: "",
  KLING_API_KEY: "",
  KLING_RESULT_HOSTS: "",
  KLING_WEBHOOK_SECRET: "",
  KLING_CONCURRENCY: "",
  KLING_COMMERCIAL_TERMS_CONFIRMED: "",
  MEDIA_DEV_SIMULATED: "",
} as const;

/** What createFixtures writes as media_access.granted_by (an operator's note, never an email). */
export const ACCESS_GRANTED_BY = "integration-test";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export type TestUser = { id: string; email: string; password: string };

export type LedgerRow = { type: string; amount: number };

const due = () => new Promise((resolve) => setTimeout(resolve, 15));

/** Users, stories, scripts and stored files of one test file, and their cleanup. */
export function createFixtures(admin: SupabaseClient<Database>) {
  const users: TestUser[] = [];
  /** Storage paths written outside the worker (deleted on cleanup even without an asset row). */
  const extraPaths = new Set<string>();
  const storage = createSupabaseMediaStorage({ client: admin });

  /**
   * A confirmed user with the signup credits plus TOP_UP and — unless
   * `mediaAccess: false` — invited to media (a media_access row, as an
   * operator grants it): media is invite-only since P1.2. The invitation
   * makes a video tester unless `videoTester: false` (P1.3: clips with a
   * video provider whose commercial-use terms aren't confirmed — every fake —
   * are for video testers only).
   */
  async function createUser(label = "media", options: { mediaAccess?: boolean; videoTester?: boolean } = {}): Promise<TestUser> {
    const email = `${label}-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    const user = { id: data.user.id, email, password };
    users.push(user);
    await initializeCredits(user.id);
    await grantCredits({ userId: user.id, amount: TOP_UP, type: "admin_grant", referenceId: `media-itest-${user.id}` });
    if (options.mediaAccess !== false) await grantMediaAccess(user, { videoTester: options.videoTester ?? true });
    return user;
  }

  /** Invites the user to media (service role, as an operator would with SQL); not a video tester unless asked. */
  async function grantMediaAccess(user: TestUser, options: { videoTester?: boolean } = {}): Promise<void> {
    const { error } = await admin
      .from("media_access")
      .insert({ user_id: user.id, granted_by: ACCESS_GRANTED_BY, video_tester: options.videoTester ?? false });
    if (error) throw error;
  }

  /** Sets or clears the user's video-tester flag (media_access.video_tester, as an operator would with SQL). */
  async function setVideoTester(user: TestUser, videoTester: boolean): Promise<void> {
    const { data, error } = await admin.from("media_access").update({ video_tester: videoTester }).eq("user_id", user.id).select("user_id");
    if (error) throw error;
    if (data.length !== 1) throw new Error("setVideoTester: no media_access row");
  }

  /** Withdraws the user's invitation (deletes the media_access row). */
  async function revokeMediaAccess(user: TestUser): Promise<void> {
    const { data, error } = await admin.from("media_access").delete().eq("user_id", user.id).select("user_id");
    if (error) throw error;
    if (data.length !== 1) throw new Error("revokeMediaAccess: no media_access row");
  }

  /** The user's media_access row as the service role sees it, or null. */
  async function mediaAccessRow(userId: string) {
    const { data, error } = await admin.from("media_access").select("*").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function single<T>(query: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> {
    const { data, error } = await query;
    if (error) throw error;
    if (data === null || data === undefined) throw new Error("no row");
    return data;
  }

  /** A story whose current version is a completed story bible (Mara Quinn, Elias Venn, Juno Park). */
  async function seedStory(user: TestUser): Promise<{ storyId: string; storyVersionId: string }> {
    const story = await single(
      admin
        .from("stories")
        .insert({
          user_id: user.id,
          request_id: randomUUID(),
          title: "The Lighthouse Ledger",
          premise: "Mara returns home to find the lighthouse her mother kept sold under a forged deed.",
          episode_count: 5,
          episode_length_seconds: 90,
        })
        .select("id")
        .single(),
    );
    const version = await single(
      admin
        .from("story_versions")
        .insert({
          user_id: user.id,
          story_id: story.id,
          request_id: randomUUID(),
          kind: "story",
          brief: {},
          credits_charged: 0,
          provider: "fake",
          model: "fake-model-1",
          prompt_version: AI_OPERATIONS.generateStoryBible.promptVersion,
          schema_version: AI_OPERATIONS.generateStoryBible.schemaVersion,
        })
        .select("id")
        .single(),
    );
    const content = { bible: sampleStoryBible(), outline: null };
    const { error } = await admin
      .from("story_versions")
      .update({ status: "completed", content: content as unknown as Json })
      .eq("id", version.id);
    if (error) throw error;
    return { storyId: story.id, storyVersionId: version.id };
  }

  /** Episode 1 of the story with a completed, generated script version (3 scenes). */
  async function seedScript(user: TestUser, storyId: string): Promise<{ episodeId: string; versionId: string }> {
    const episode = await single(
      admin.from("episodes").insert({ user_id: user.id, story_id: storyId, episode_number: 1 }).select("id").single(),
    );
    const version = await single(
      admin
        .from("episode_versions")
        .insert({
          user_id: user.id,
          episode_id: episode.id,
          request_id: randomUUID(),
          kind: "episode",
          credits_charged: 0,
          provider: "fake",
          model: "fake-model-1",
          prompt_version: AI_OPERATIONS.generateEpisodeScript.promptVersion,
          schema_version: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
        })
        .select("id")
        .single(),
    );
    const script = sampleEpisodeScript(3);
    const { error } = await admin
      .from("episode_versions")
      .update({
        status: "completed",
        content: script as unknown as Json,
        script_text: renderScreenplay(script, { episodeNumber: 1 }),
      })
      .eq("id", version.id);
    if (error) throw error;
    return { episodeId: episode.id, versionId: version.id };
  }

  /** A character profile of the story with an appearance, at profile_revision 1 (nothing saved through the service yet). */
  async function seedCharacter(user: TestUser, storyId: string, name = "Mara Quinn") {
    return single(
      admin
        .from("media_characters")
        .insert({ user_id: user.id, story_id: storyId, display_name: name, appearance: "Short dark hair, green raincoat." })
        .select("id, story_id")
        .single(),
    );
  }

  /** A shot of scene 1 of a fresh script of the story. */
  async function seedShot(
    user: TestUser,
    storyId: string,
    options: { durationSeconds?: 5 | 8; audioMode?: "native" | "off" } = {},
  ) {
    const { episodeId, versionId } = await seedScript(user, storyId);
    return single(
      admin
        .from("media_shots")
        .insert({
          user_id: user.id,
          story_id: storyId,
          episode_id: episodeId,
          episode_version_id: versionId,
          scene_number: 1,
          prompt: "Mara climbs the lighthouse stairs with the ledger.",
          duration_seconds: options.durationSeconds ?? 5,
          audio_mode: options.audioMode ?? "native",
        })
        .select("id, story_id, duration_seconds, audio_mode, revision")
        .single(),
    );
  }

  /**
   * A ready asset with its file in the bucket, written as an approval flow
   * would find it (no producing job). Returns the row and the stored bytes.
   * `createdAt` backdates the row (retention tests, P1.4: the service role
   * may set it on insert; the guard keeps it fixed afterwards).
   */
  async function seedAsset(
    user: TestUser,
    subject:
      | { kind: "character_reference"; storyId: string; characterId: string }
      | { kind: "keyframe" | "video_clip"; storyId: string; shotId: string },
    options: { createdAt?: Date } = {},
  ): Promise<{ asset: MediaAssetRow; bytes: Uint8Array }> {
    const video = subject.kind === "video_clip";
    const bytes = video ? mp4Bytes({ durationMs: 5_000 }) : pngBytes();
    const id = randomUUID();
    const path = mediaPath(user.id, subject.storyId, randomUUID(), video ? "mp4" : "png");
    await storage.upload(path, bytes, video ? "video/mp4" : "image/png");
    extraPaths.add(path);
    const asset = await single(
      admin
        .from("media_assets")
        .insert({
          id,
          user_id: user.id,
          story_id: subject.storyId,
          kind: subject.kind,
          character_id: subject.kind === "character_reference" ? subject.characterId : null,
          shot_id: subject.kind === "character_reference" ? null : subject.shotId,
          bucket: MEDIA_BUCKET,
          path,
          mime: video ? "video/mp4" : "image/png",
          byte_size: bytes.byteLength,
          width: video ? 720 : 768,
          height: video ? 1280 : 1376,
          duration_ms: video ? 5_000 : null,
          video_codec: video ? "avc1" : null,
          has_audio: video ? true : null,
          sha256: sha256(bytes),
          ...(options.createdAt ? { created_at: options.createdAt.toISOString() } : {}),
        })
        .select("*")
        .single(),
    );
    return { asset: asset as MediaAssetRow, bytes };
  }

  /** A shot whose approved first frame is a stored keyframe: ready for a clip. */
  async function seedClipShot(user: TestUser, options: { durationSeconds?: 5 | 8; audioMode?: "native" | "off" } = {}) {
    const { storyId } = await seedStory(user);
    const shot = await seedShot(user, storyId, options);
    const { asset } = await seedAsset(user, { kind: "keyframe", storyId, shotId: shot.id });
    const { error } = await admin.from("media_shots").update({ keyframe_asset_id: asset.id }).eq("id", shot.id);
    if (error) throw error;
    return { storyId, shot, keyframe: asset };
  }

  /** The shot's row as the service role sees it, or null when it is gone. */
  async function shot(shotId: string) {
    const { data, error } = await admin.from("media_shots").select("*").eq("id", shotId).maybeSingle();
    if (error) throw error;
    return data;
  }

  /** The shot's character links (character ids, in id order). */
  async function shotCharactersOf(shotId: string): Promise<string[]> {
    const { data, error } = await admin.from("media_shot_characters").select("character_id").eq("shot_id", shotId).order("character_id");
    if (error) throw error;
    return data.map((row) => row.character_id);
  }

  /** The user's uses of a rate limit in its windows (service role; bucket = the limit's snake_case name). */
  async function rateLimitUses(bucket: string, userId: string): Promise<number[]> {
    const { data, error } = await admin
      .from("rate_limit_counters")
      .select("count")
      .eq("bucket", bucket)
      .eq("subject", userSubject(userId))
      .order("window_start");
    if (error) throw error;
    return data.map((row) => row.count);
  }

  /** The asset's row as the service role sees it (any status), or null when it is gone. */
  async function asset(assetId: string): Promise<MediaAssetRow | null> {
    const { data, error } = await admin.from("media_assets").select("*").eq("id", assetId).maybeSingle();
    if (error) throw error;
    return data as MediaAssetRow | null;
  }

  /** Which of these paths have a storage tombstone (sorted). */
  async function tombstonedPaths(paths: string[]): Promise<string[]> {
    const { data, error } = await admin.from("media_storage_tombstones").select("path").eq("bucket", MEDIA_BUCKET).in("path", paths);
    if (error) throw error;
    return data.map((row) => row.path).sort();
  }

  /** Every ledger row of the user (all types), oldest first: retention must never add one. */
  async function ledgerOf(userId: string): Promise<LedgerRow[]> {
    const { data, error } = await admin.from("credit_transactions").select("type, amount").eq("user_id", userId).order("seq");
    if (error) throw error;
    return data;
  }

  /** The character's profile row as the service role sees it. */
  async function character(characterId: string) {
    return single(admin.from("media_characters").select("*").eq("id", characterId).single());
  }

  /** Every media_characters row of the user. */
  async function charactersOf(userId: string) {
    const { data, error } = await admin.from("media_characters").select("*").eq("user_id", userId).order("created_at");
    if (error) throw error;
    return data;
  }

  /** Every media credit ledger row of the user (charges and refunds of all their jobs). */
  async function mediaLedgerOf(userId: string): Promise<LedgerRow[]> {
    const { data, error } = await admin
      .from("credit_transactions")
      .select("type, amount")
      .eq("user_id", userId)
      .like("reference_id", "media_job:%")
      .order("seq");
    if (error) throw error;
    return data;
  }

  /** Every spend reservation of the user. */
  async function reservationsOf(userId: string) {
    const { data, error } = await admin.from("media_spend_reservations").select("job_id").eq("user_id", userId);
    if (error) throw error;
    return data;
  }

  async function ledgerFor(userId: string, jobId: string): Promise<LedgerRow[]> {
    const { data, error } = await admin
      .from("credit_transactions")
      .select("type, amount")
      .eq("user_id", userId)
      .eq("reference_id", `media_job:${jobId}`)
      .order("seq");
    if (error) throw error;
    return data;
  }

  async function balanceOf(userId: string): Promise<number> {
    const row = await single(admin.from("credit_balances").select("balance").eq("user_id", userId).single());
    return row.balance;
  }

  async function job(jobId: string): Promise<MediaJobRow> {
    return (await single(admin.from("media_jobs").select("*").eq("id", jobId).single())) as MediaJobRow;
  }

  async function jobsOf(userId: string): Promise<MediaJobRow[]> {
    const { data, error } = await admin.from("media_jobs").select("*").eq("user_id", userId).order("created_at");
    if (error) throw error;
    return data as MediaJobRow[];
  }

  async function assetsOf(userId: string): Promise<MediaAssetRow[]> {
    const { data, error } = await admin.from("media_assets").select("*").eq("user_id", userId).order("created_at");
    if (error) throw error;
    return data as MediaAssetRow[];
  }

  async function reservation(jobId: string) {
    const { data, error } = await admin.from("media_spend_reservations").select("*").eq("job_id", jobId).maybeSingle();
    if (error) throw error;
    return data;
  }

  /** Every object under the user's folder in the bucket (story folders one level down). */
  async function objectsOf(userId: string): Promise<string[]> {
    const bucket = admin.storage.from(MEDIA_BUCKET);
    const top = await bucket.list(userId, { limit: 1000 });
    if (top.error) throw top.error;
    const paths: string[] = [];
    for (const entry of top.data) {
      if (entry.id !== null) {
        paths.push(`${userId}/${entry.name}`);
        continue;
      }
      const inner = await bucket.list(`${userId}/${entry.name}`, { limit: 1000 });
      if (inner.error) throw inner.error;
      for (const file of inner.data) paths.push(`${userId}/${entry.name}/${file.name}`);
    }
    return paths.sort();
  }

  /** The object's bytes (service role), or null when it doesn't exist. */
  async function download(path: string): Promise<Uint8Array | null> {
    const { data, error } = await admin.storage.from(MEDIA_BUCKET).download(path);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  }

  /** Removes everything the users left: files, tombstones, spend rows, rate-limit counters, then the accounts. */
  async function cleanup(): Promise<void> {
    if (users.length === 0) return;
    const ids = users.map((user) => user.id);
    const paths = new Set(extraPaths);
    for (const id of ids) for (const path of await objectsOf(id).catch(() => [])) paths.add(path);
    const assetPaths = await admin.from("media_assets").select("path").in("user_id", ids);
    for (const row of assetPaths.data ?? []) paths.add(row.path);

    for (const user of users) await admin.auth.admin.deleteUser(user.id);
    const list = [...paths];
    for (let i = 0; i < list.length; i += 100) await admin.storage.from(MEDIA_BUCKET).remove(list.slice(i, i + 100));
    if (list.length > 0) await admin.from("media_storage_tombstones").delete().eq("bucket", MEDIA_BUCKET).in("path", list);
    // Spend history has no foreign key (it outlives the account): drop the test's, so the day's global sums stay clean.
    await admin.from("media_spend_reservations").delete().in("user_id", ids);
    await admin.from("rate_limit_counters").delete().in("subject", ids.map(userSubject));
  }

  return {
    users,
    storage,
    extraPaths,
    createUser,
    grantMediaAccess,
    setVideoTester,
    revokeMediaAccess,
    mediaAccessRow,
    single,
    seedStory,
    seedScript,
    seedCharacter,
    seedShot,
    seedAsset,
    seedClipShot,
    shot,
    shotCharactersOf,
    rateLimitUses,
    asset,
    tombstonedPaths,
    ledgerOf,
    character,
    charactersOf,
    mediaLedgerOf,
    reservationsOf,
    ledgerFor,
    balanceOf,
    job,
    jobsOf,
    assetsOf,
    reservation,
    objectsOf,
    download,
    cleanup,
  };
}

export type Fixtures = ReturnType<typeof createFixtures>;

/**
 * Hands back every job the worker leased that isn't one of `owners`' (lease
 * released by the same lease token, nothing else changed), so a test only
 * ever works on its own jobs.
 */
function isolate(repo: MediaRepository, owners: Set<string>): MediaRepository {
  return {
    ...repo,
    async claimJobs(workerId, limit, leaseSeconds, slots) {
      const leased = await repo.claimJobs(workerId, limit, leaseSeconds, slots);
      const own: MediaJobRow[] = [];
      for (const job of leased) {
        if (owners.has(job.user_id)) own.push(job);
        else await repo.updateLeased(job.id, workerId, [job.status as WorkerJobStatus], { lease_owner: null });
      }
      return own;
    },
  };
}

export type RigOptions = {
  /** Overrides of the worker's timings (the rig's defaults poll, retry saves and back off within milliseconds). */
  timings?: Partial<MediaTimings>;
  /** Replaces methods of the real repository (failure injection). */
  repo?: Partial<MediaRepository>;
  /** Replaces methods of the real storage (failure injection). */
  storage?: Partial<MediaStorage>;
  /** The configuration (default: getMediaConfig() over the environment, with this rig's fake providers). */
  config?: (providers: MediaConfig["providers"], slots: Record<string, number>) => MediaConfig;
  slots?: number;
  /** Uses another rig's providers (the same provider account, e.g. a worker restarted after a crash). */
  providersOf?: { image: FakeImageProvider; video: FakeVideoProvider };
  /**
   * Wires this image provider instead of the rig's fake one (the local
   * simulator: no network either). `rig.image` stays the unused fake.
   */
  imageProvider?: ImageProvider;
  /**
   * Wires this video provider instead of the rig's fake one (the local
   * simulator: no network either; it needs no result host). `rig.video`
   * stays the unused fake, and the worker's fetch stays the fake's.
   */
  videoProvider?: VideoProvider;
  /** Options of the rig's fake video provider (e.g. Kling's no-resubmit rule: `supportsSameIdResubmit: false`). */
  fakeVideo?: { supportsSameIdResubmit?: boolean };
  /**
   * The service's video-terms check (MediaServiceDeps.videoTermsConfirmed).
   * Default: the production one (only Kling, only with
   * KLING_COMMERCIAL_TERMS_CONFIRMED exactly "true") — so a fake provider's
   * clips are for video testers only.
   */
  videoTermsConfirmed?: (provider: string) => boolean;
  /**
   * The service's per-user in-flight limit. Default: the production quota
   * (getMediaQuota(), RATE_LIMITS.mediaInFlight). Given: the same quota —
   * jobs counted in media_jobs, budgets in rate_limit_counters through the
   * strict (fail-closed) limiter — with this limit, e.g. room for the
   * per-story limit to be what refuses.
   */
  maxRunning?: number;
  /** Replaces the service's media quota altogether (failure injection). */
  quota?: MediaQuota;
};

/** The production media quota's parts with another per-user in-flight limit. */
function quotaWith(repo: Pick<MediaRepository, "countActiveJobs">, maxRunning: number): MediaQuota {
  return createMediaQuota({
    repo,
    counters: {
      isLimited: (limit, userId) => isRateLimitedStrict(limit, userSubject(userId)),
      consume: (limit, userId) => consumeRateLimitStrict(limit, userSubject(userId)),
    },
    maxRunning,
  });
}

/**
 * The real media service and worker over the local stack, with fresh fake
 * providers. `own(user)` lets the rig's worker work on that user's jobs.
 */
export function createRig(admin: SupabaseClient<Database>, options: RigOptions = {}) {
  const tag = randomBytes(4).toString("hex");
  const image = options.providersOf?.image ?? new FakeImageProvider(`fake-image-${tag}`);
  const video = options.providersOf?.video ?? new FakeVideoProvider(`fake-video-${tag}`, options.fakeVideo);
  const fakes = fakeMediaProviders({ image, video });
  const providers: MediaConfig["providers"] = {
    ...fakes,
    ...(options.imageProvider ? { image: options.imageProvider } : {}),
    ...(options.videoProvider ? { video: options.videoProvider } : {}),
  };
  const slots = { [providers.video?.name ?? video.name]: options.slots ?? 3 };
  const config = () =>
    options.config ? options.config(providers, slots) : getMediaConfig({ providers, providerSlots: slots });

  const base = createMediaRepository(admin);
  const repo: MediaRepository = { ...base, ...options.repo };
  const owners = new Set<string>();
  const storage: MediaStorage = { ...createSupabaseMediaStorage({ client: admin }), ...options.storage };

  const serviceDeps: MediaServiceDeps = {
    repo,
    stories: createStoryRepository(admin),
    config,
    deductCredits,
    refundCredits,
    // The production media quota: active jobs counted in media_jobs, budgets in rate_limit_counters.
    quota: options.quota ?? (options.maxRunning === undefined ? getMediaQuota() : quotaWith(base, options.maxRunning)),
    now: () => new Date(),
    videoTermsConfirmed: options.videoTermsConfirmed ?? productionVideoTermsConfirmed,
  };
  const service = createMediaService(serviceDeps);

  const workerDeps: MediaWorkerDeps = {
    repo: isolate(repo, owners),
    storage,
    config,
    refundCredits,
    quota: getMediaQuota(),
    now: () => new Date(),
    fetch: video.fetch as typeof fetch,
    random: () => 0.5,
    sleep: async () => undefined,
    timings: {
      pollBaseMs: 1,
      pollCapMs: 1,
      saveRetryBaseMs: 1,
      saveRetryCapMs: 1,
      reconcileLookupGapMs: 0,
      imageCallTimeoutMs: 400,
      ...options.timings,
    },
  };

  let ticks = 0;
  const tick = (): Promise<MediaWorkerSummary> => runMediaWorker(workerDeps, { workerId: `itest-${tag}-${++ticks}` });

  /** Ticks until `done(job)` (re-reading the job after each tick), at most `max` ticks. */
  async function tickUntil(jobId: string, done: (job: MediaJobRow) => boolean, max = 25): Promise<MediaJobRow> {
    let row = await base.getJob(jobId);
    for (let i = 0; i < max && !(row && done(row)); i++) {
      await tick();
      row = await base.getJob(jobId);
      if (!(row && done(row))) await due();
    }
    if (!row) throw new Error(`job ${jobId} is gone`);
    return row;
  }

  const settled = (job: MediaJobRow) => ["completed", "failed", "cancelled"].includes(job.status);

  return {
    tag,
    image,
    video,
    providers,
    slots,
    config,
    base,
    repo,
    storage,
    owners,
    own: (user: TestUser) => owners.add(user.id),
    service,
    workerDeps,
    tick,
    tickUntil,
    untilSettled: (jobId: string, max?: number) => tickUntil(jobId, settled, max),
  };
}

export type Rig = ReturnType<typeof createRig>;
