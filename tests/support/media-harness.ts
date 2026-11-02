/**
 * The media service and worker wired to fakes (no network, no database, no
 * keys): the in-memory repository with the database's rules, the credit
 * ledger, fake providers and storage, the real media quota over in-memory
 * counters, and a controllable clock shared by all of them. USER and
 * OTHER_USER are invited (media_access) unless `access` says otherwise, and
 * are video testers (the fake video provider is not the simulator, so clips
 * need a tester or confirmed terms) unless `videoTesters` says otherwise;
 * the video provider's terms are not confirmed unless `videoTermsConfirmed`
 * (or `terms.confirmed` later) says so.
 */
import { randomUUID } from "node:crypto";

import { parseStoryContent, type StoryBible, type StoryContent } from "@/lib/ai/schemas/story";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import type { MediaConfig, MediaSpendCaps } from "@/lib/media/config";
import { createMediaQuota, type MediaQuotaCounters } from "@/lib/media/quota";
import type { MediaAssetRow, MediaCharacterRow, MediaLocationRow, MediaShotRow } from "@/lib/media/repository";
import { createMediaService, type StartMediaJobRequest } from "@/lib/media/service";
import { mediaCreditReference } from "@/lib/media/settlement";
import { runMediaWorker, type MediaTimings, type MediaWorkerDeps } from "@/lib/media/worker";
import type { StoryRecord } from "@/lib/stories/repository";
import { sampleStoryBible } from "@/tests/support/fake-ai";
import {
  FakeClock,
  FakeImageProvider,
  FakeMediaStorage,
  FakeVideoProvider,
  fakeMediaProviders,
  pngBytes,
} from "@/tests/support/fake-media";
import { FakeLedger, FakeMediaRepository } from "@/tests/support/fake-media-repository";

export const USER = "11111111-1111-4111-8111-111111111111";
export const OTHER_USER = "22222222-2222-4222-8222-222222222222";

/** Roomy caps (micro-USD): far above a few test jobs. */
export const ROOMY_CAPS: MediaSpendCaps = {
  userDayMicros: 8_000_000,
  userMonthMicros: 40_000_000,
  globalDayMicros: 20_000_000,
  globalMonthMicros: 200_000_000,
};

/** The media quota's counters in memory (lib/rate-limit semantics, no windows). */
export class FakeMediaCounters implements MediaQuotaCounters {
  readonly limits = { mediaAttempts: RATE_LIMITS.mediaAttempts.limit, mediaFailures: RATE_LIMITS.mediaFailures.limit };
  private counts = new Map<string, number>();

  used(limit: "mediaAttempts" | "mediaFailures", userId: string): number {
    return this.counts.get(`${limit}:${userId}`) ?? 0;
  }

  setUsed(limit: "mediaAttempts" | "mediaFailures", userId: string, count: number): this {
    this.counts.set(`${limit}:${userId}`, count);
    return this;
  }

  async isLimited(limit: "mediaAttempts" | "mediaFailures", userId: string): Promise<boolean> {
    return this.used(limit, userId) >= this.limits[limit];
  }

  async consume(limit: "mediaAttempts" | "mediaFailures", userId: string): Promise<boolean> {
    if (this.used(limit, userId) + 1 > this.limits[limit]) return false;
    this.counts.set(`${limit}:${userId}`, this.used(limit, userId) + 1);
    return true;
  }
}

export type MediaHarness = ReturnType<typeof createMediaHarness>;

export function createMediaHarness(
  options: {
    balance?: number;
    caps?: MediaSpendCaps | null;
    slots?: number;
    timings?: Partial<MediaTimings>;
    /** The invited users (media_access); default USER and OTHER_USER. */
    access?: string[];
    /** Which of the invited users are video testers (media_access.video_tester); default all of them. */
    videoTesters?: string[];
    /** Whether the video provider's commercial-use terms are confirmed (videoTermsConfirmed); default false. */
    videoTermsConfirmed?: boolean;
    /** The per-user in-flight limit of the quota; default RATE_LIMITS.mediaInFlight (e.g. room for the per-story limit). */
    maxRunning?: number;
  } = {},
) {
  const clock = new FakeClock();
  const repo = new FakeMediaRepository(clock.now);
  const invited = options.access ?? [USER, OTHER_USER];
  repo.grantAccess(...invited);
  repo.grantVideoTester(...(options.videoTesters ?? invited));
  /** The video provider's terms (flip `confirmed` in a test); the providers asked about are recorded. */
  const terms = { confirmed: options.videoTermsConfirmed ?? false, asked: [] as string[] };
  const ledger = new FakeLedger(options.balance ?? 1_000);
  const image = new FakeImageProvider();
  const video = new FakeVideoProvider();
  const storage = new FakeMediaStorage(clock);
  const counters = new FakeMediaCounters();
  const quota = createMediaQuota({ repo, counters, maxRunning: options.maxRunning });
  const providers = fakeMediaProviders({ image, video });
  const config: { current: MediaConfig } = {
    current: {
      enabled: true,
      spendCaps: options.caps === undefined ? ROOMY_CAPS : options.caps,
      providerSlots: { [video.name]: options.slots ?? 3 },
      providers,
    },
  };

  // Stories: the user's story with the sample bible as its current version.
  const stories = new Map<string, StoryRecord>();
  const storyContent = new Map<string, { storyId: string; userId: string; content: StoryContent }>();
  function seedStory(userId = USER, bible: StoryBible = sampleStoryBible()): StoryRecord {
    const versionId = randomUUID();
    const story: StoryRecord = {
      id: randomUUID(),
      user_id: userId,
      title: "The Lighthouse Ledger",
      premise: "A forged deed.",
      genre: null,
      tone: null,
      target_audience: null,
      platform: null,
      episode_count: 10,
      episode_length_seconds: 90,
      source_analysis_id: null,
      current_version_id: versionId,
    };
    stories.set(story.id, story);
    const content = parseStoryContent({ bible, outline: null });
    if (!content.success) throw new Error("sample bible invalid");
    storyContent.set(versionId, { storyId: story.id, userId, content: content.data });
    return story;
  }
  const storyRepo = {
    findStory: async (userId: string, storyId: string) => {
      const story = stories.get(storyId);
      return story && story.user_id === userId ? { ...story } : null;
    },
    findVersionContent: async (userId: string, storyId: string, versionId: string) => {
      const row = storyContent.get(versionId);
      return row && row.userId === userId && row.storyId === storyId ? structuredClone(row.content) : null;
    },
  };

  const service = createMediaService({
    repo,
    stories: storyRepo,
    config: () => config.current,
    deductCredits: ledger.deduct,
    refundCredits: ledger.refund,
    quota,
    now: clock.now,
    videoTermsConfirmed: (provider) => {
      terms.asked.push(provider);
      return terms.confirmed;
    },
  });

  const workerDeps: MediaWorkerDeps = {
    repo,
    storage,
    config: () => config.current,
    refundCredits: ledger.refund,
    quota,
    now: clock.now,
    fetch: video.fetch as typeof fetch,
    random: () => 0.5,
    sleep: async () => undefined,
    timings: { imageCallTimeoutMs: 200, ...options.timings },
  };

  let ticks = 0;
  /** One worker tick with a fresh lease token. */
  const tick = (workerId = `worker-${++ticks}`) => runMediaWorker(workerDeps, { workerId });

  /** Ticks (advancing the clock `stepMs` before each) until `done()` or `max` ticks. */
  async function tickUntil(done: () => boolean, options: { stepMs?: number; max?: number } = {}) {
    for (let i = 0; i < (options.max ?? 50) && !done(); i++) {
      clock.advance(options.stepMs ?? 10 * 60_000);
      await tick();
    }
  }

  /** A location of the user's story (R-15 phase 3; described, so a reference can be generated). */
  function seedLocation(userId = USER, story = seedStory(userId), name = "Harbor office"): MediaLocationRow {
    return repo.seedLocation({ userId, storyId: story.id, name });
  }

  /** A character of the user's story (its profile). */
  function seedCharacter(userId = USER, story = seedStory(userId), name = "Mara Quinn"): MediaCharacterRow {
    return repo.seedCharacter({ userId, storyId: story.id, name, appearance: "Short dark hair, green raincoat." });
  }

  /** A ready reference image (stored file + asset) of a character, not approved. */
  async function referenceImage(character: MediaCharacterRow): Promise<MediaAssetRow> {
    const asset = repo.seedAsset({ userId: character.user_id, storyId: character.story_id, kind: "character_reference", characterId: character.id });
    await storage.upload(asset.path, pngBytes(), "image/png");
    return asset;
  }

  /** An approved reference image (stored file + ready asset) of a character (approved under the database's pointer rule). */
  async function approvedReference(character: MediaCharacterRow): Promise<MediaAssetRow> {
    const asset = await referenceImage(character);
    if (!(await repo.approveReference(character.user_id, character.id, asset.id))) throw new Error("no character");
    return asset;
  }

  /** A shot of the user's story, with an approved keyframe when `keyframe`. */
  async function seedShot(
    options: {
      userId?: string;
      characters?: MediaCharacterRow[];
      keyframe?: boolean;
      durationSeconds?: 5 | 8;
      audioMode?: "native" | "off";
      /** The shot's location (R-15 phase 4): the shot goes in its story. */
      location?: MediaLocationRow;
    } = {},
  ): Promise<MediaShotRow> {
    const userId = options.userId ?? USER;
    const storyId = options.location?.story_id ?? options.characters?.[0]?.story_id ?? seedStory(userId).id;
    const shot = repo.seedShot({
      userId,
      storyId,
      durationSeconds: options.durationSeconds,
      audioMode: options.audioMode,
      characterIds: options.characters?.map((character) => character.id),
      locationId: options.location?.id ?? null,
    });
    if (options.keyframe) {
      const asset = repo.seedAsset({ userId, storyId, kind: "keyframe", shotId: shot.id });
      await storage.upload(asset.path, pngBytes(), "image/png");
      repo.setKeyframe(shot.id, asset.id);
    }
    return shot;
  }

  /**
   * Starts a job with a fresh request id. A character reference passes the
   * character's current profile revision (a location reference, the
   * location's revision) unless `shownRevision` is given,
   * a keyframe or clip the shot's current revision unless `shotRevision` is
   * (the page showed the latest profile or shot).
   */
  const start = (request: Omit<StartMediaJobRequest, "requestId"> & { requestId?: string }, userId = USER) => {
    const character = request.kind === "character_reference" ? repo.characters.get(request.subjectId) : undefined;
    const location = request.kind === "location_reference" ? repo.locations.get(request.subjectId) : undefined;
    const shot = request.kind === "keyframe" || request.kind === "video_clip" ? repo.shots.get(request.subjectId) : undefined;
    return service.startJob(userId, {
      requestId: randomUUID(),
      ...(character ? { shownRevision: character.profile_revision } : {}),
      ...(location ? { shownRevision: location.revision } : {}),
      ...(shot ? { shotRevision: shot.revision } : {}),
      ...request,
    });
  };

  /** Applied refunds of a job (the ledger allows at most one). */
  const refundsOf = (jobId: string) => ledger.refundsOf(mediaCreditReference(jobId));
  /** Refund requests sent for a job (applied or not). */
  const refundCallsOf = (jobId: string) => ledger.refundCalls.filter((call) => call.referenceId === mediaCreditReference(jobId)).length;
  const chargesOf = (jobId: string) => ledger.deductCalls.filter((call) => call.referenceId === mediaCreditReference(jobId)).length;

  return {
    seedLocation,
    clock,
    repo,
    ledger,
    image,
    video,
    storage,
    counters,
    quota,
    config,
    providers,
    terms,
    service,
    workerDeps,
    tick,
    tickUntil,
    seedStory,
    seedCharacter,
    referenceImage,
    approvedReference,
    seedShot,
    start,
    refundsOf,
    refundCallsOf,
    chargesOf,
  };
}
