import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Refused AI submissions can't grow analytics_events: the real actions and the
 * real track() (log + database sinks) over a fake service-role client whose
 * consume_rate_limit behaves like the database's.
 */

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  rpc: vi.fn(),
  analyze: vi.fn(),
  generateStory: vi.fn(),
  generateEpisode: vi.fn(),
  startMediaJob: vi.fn(),
  runMediaWorker: vi.fn(),
  draftLooks: vi.fn(),
}));

vi.mock("server-only", () => ({}));
// Outside a request scope: track() records right away instead of after the response.
vi.mock("next/server", () => ({
  after: () => {
    throw new Error("`after` was called outside a request scope.");
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/session", () => ({
  getAuthContext: async () => ({ user: { id: USER, email: "a@example.com" }, supabase: {} }),
}));
vi.mock("@/lib/db/projects", () => ({ getProject: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({
  isAdminClientConfigured: () => true,
  createAdminClient: () => ({ from: () => ({ insert: mocks.insert }), rpc: mocks.rpc }),
}));
vi.mock("@/lib/analyzer/service", () => ({ getAnalyzerService: () => ({ analyze: mocks.analyze }) }));
vi.mock("@/lib/stories/service", () => ({ getStoryService: () => ({ generate: mocks.generateStory }) }));
vi.mock("@/lib/episodes/service", () => ({ getEpisodeService: () => ({ generate: mocks.generateEpisode }) }));
vi.mock("@/lib/media/service", () => ({ getMediaService: () => ({ startJob: mocks.startMediaJob }) }));
vi.mock("@/lib/media/worker", () => ({ getMediaWorkerDeps: () => ({}), runMediaWorker: mocks.runMediaWorker }));
vi.mock("@/lib/visual-bible/service", () => ({ getVisualBibleService: () => ({ generate: mocks.draftLooks }) }));

import { analyzeDrama } from "@/lib/analyzer/actions";
import { AnalyzerError } from "@/lib/analyzer/errors";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { generateEpisodeAction } from "@/lib/episodes/actions";
import { EpisodeError } from "@/lib/episodes/errors";
import { generateStoryAction } from "@/lib/stories/actions";
import { startCharacterReferenceAction, startClipAction, startKeyframeAction } from "@/lib/media/actions";
import { MediaError, type MediaErrorCode } from "@/lib/media/errors";
import { StoryError } from "@/lib/stories/errors";
import { draftCastLooksAction, redraftCharacterLookAction } from "@/lib/visual-bible/actions";
import { VisualBibleError, type VisualBibleErrorCode } from "@/lib/visual-bible/errors";
import { SAMPLE_SOURCE } from "@/tests/support/drama-source";

function formData(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const analyzeForm = () =>
  formData({
    requestId: crypto.randomUUID(),
    projectId: "",
    title: "Rain",
    sourceKind: "transcript",
    genre: "romance",
    sourceText: SAMPLE_SOURCE,
  });

const storyForm = () =>
  formData({
    requestId: crypto.randomUUID(),
    storyId: crypto.randomUUID(),
    baseVersionId: "",
    operation: "outline",
    target: "",
    direction: "",
  });

const mediaStart = () => ({ requestId: crypto.randomUUID(), characterId: crypto.randomUUID(), shownRevision: 2 });
const shotStart = () => ({ requestId: crypto.randomUUID(), shotId: crypto.randomUUID(), shotRevision: 3 });

/** Media start refusals that start nothing (lib/media/actions.ts MEDIA_START_PRE_CLAIM). */
const MEDIA_PRE_CLAIM: MediaErrorCode[] = [
  "UNAUTHORIZED",
  "NO_MEDIA_ACCESS",
  "NO_VIDEO_ACCESS",
  "MEDIA_UNAVAILABLE",
  "CHARACTER_NOT_FOUND",
  "STORY_NOT_FOUND",
  "CHARACTER_NOT_IN_STORY",
  "PROFILE_CHANGED",
  "APPEARANCE_REQUIRED",
  "SHOT_NOT_FOUND",
  "SHOT_CHANGED",
  "REFERENCE_REQUIRED",
  "KEYFRAME_REQUIRED",
  "GENERATION_IN_PROGRESS",
  "STORY_BUSY",
  "MINOR_CHARACTER",
  "REGENERATION_LIMIT",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
  "SPEND_LIMIT",
];

/** Visual bible refusals that start nothing (lib/visual-bible/actions.ts VISUAL_BIBLE_PRE_CLAIM). */
const VISUAL_BIBLE_PRE_CLAIM: VisualBibleErrorCode[] = [
  "GENERATOR_UNAVAILABLE",
  "MEDIA_UNAVAILABLE",
  "NO_MEDIA_ACCESS",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "NOT_READY",
  "CHARACTER_NOT_IN_STORY",
  "GENERATION_IN_PROGRESS",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
];

const lookDraft = () => ({ requestId: crypto.randomUUID(), storyId: crypto.randomUUID(), baseStoryVersionId: crypto.randomUUID() });

const episodeForm = () =>
  formData({
    requestId: crypto.randomUUID(),
    storyId: crypto.randomUUID(),
    episodeNumber: "3",
    baseVersionId: "",
    operation: "episode",
    target: "",
    direction: "",
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.insert.mockResolvedValue({ error: null });
  // consume_rate_limit as the database runs it: per (bucket, subject), up to p_limit.
  const counts = new Map<string, number>();
  mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "consume_rate_limit") return { data: null, error: { message: `unexpected rpc ${fn}` } };
    const key = `${String(args.p_bucket)}|${String(args.p_subject)}`;
    const used = counts.get(key) ?? 0;
    if (used + Number(args.p_cost) > Number(args.p_limit)) return { data: false, error: null };
    counts.set(key, used + Number(args.p_cost));
    return { data: true, error: null };
  });
});

describe("refused AI submissions and analytics_events", () => {
  it("a flood of refusals that started nothing writes no rows (analyzer, story and episode tools)", async () => {
    mocks.analyze.mockRejectedValue(new AnalyzerError("ATTEMPT_LIMIT"));
    mocks.generateStory.mockRejectedValue(new StoryError("STORY_NOT_FOUND"));
    mocks.generateEpisode.mockRejectedValue(new EpisodeError("EPISODE_CHANGED"));

    for (let i = 0; i < 20; i += 1) {
      expect(await analyzeDrama({ status: "idle" }, analyzeForm())).toMatchObject({ status: "error", retryable: false });
      expect(await generateStoryAction({ status: "idle" }, storyForm())).toMatchObject({ status: "error", retryable: false });
      expect(await generateEpisodeAction({ status: "idle" }, episodeForm())).toMatchObject({
        status: "error",
        retryable: false,
      });
    }

    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("a flood of media start refusals that started nothing writes no rows", async () => {
    for (const code of MEDIA_PRE_CLAIM) {
      mocks.startMediaJob.mockRejectedValue(new MediaError(code));
      for (let i = 0; i < 5; i += 1) {
        expect(await startCharacterReferenceAction(mediaStart())).toMatchObject({ status: "error", retryable: false });
      }
    }

    expect(mocks.startMediaJob).toHaveBeenCalledTimes(MEDIA_PRE_CLAIM.length * 5);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
  });

  it("a flood of visual bible refusals that started nothing writes no rows", async () => {
    for (const code of VISUAL_BIBLE_PRE_CLAIM) {
      mocks.draftLooks.mockRejectedValue(new VisualBibleError(code));
      for (let i = 0; i < 3; i += 1) {
        expect(await draftCastLooksAction(lookDraft())).toMatchObject({ status: "error", code });
        expect(await redraftCharacterLookAction({ ...lookDraft(), characterName: "Mara Quinn" })).toMatchObject({ status: "error", code });
      }
    }

    expect(mocks.draftLooks).toHaveBeenCalledTimes(VISUAL_BIBLE_PRE_CLAIM.length * 6);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("visual bible failures that are recorded (insufficient credits) carry their operation and stop at the daily backstop", async () => {
    mocks.draftLooks.mockRejectedValue(new VisualBibleError("INSUFFICIENT_CREDITS"));
    const { limit } = RATE_LIMITS.analyticsEvents;

    for (let i = 0; i < limit + 5; i += 1) await draftCastLooksAction(lookDraft());

    expect(mocks.insert).toHaveBeenCalledTimes(limit);
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      event: "visual_bible_generation_failed",
      properties: { operation: "cast_looks", reason: "INSUFFICIENT_CREDITS" },
    });
  });

  it("a flood of keyframe and clip start refusals that started nothing writes no rows", async () => {
    for (const code of MEDIA_PRE_CLAIM) {
      mocks.startMediaJob.mockRejectedValue(new MediaError(code));
      for (let i = 0; i < 3; i += 1) {
        expect(await startKeyframeAction(shotStart())).toMatchObject({ status: "error", retryable: false });
        expect(await startClipAction(shotStart())).toMatchObject({ status: "error", retryable: false });
      }
    }

    expect(mocks.startMediaJob).toHaveBeenCalledTimes(MEDIA_PRE_CLAIM.length * 6);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
  });

  it("a flood of starts refused because the media quota couldn't be checked (QUOTA_UNAVAILABLE, fail closed) writes no rows", async () => {
    mocks.startMediaJob.mockRejectedValue(new MediaError("QUOTA_UNAVAILABLE"));
    for (let i = 0; i < 5; i += 1) {
      // A fresh request may get past it: retryable.
      expect(await startCharacterReferenceAction(mediaStart())).toMatchObject({ status: "error", retryable: true });
      expect(await startKeyframeAction(shotStart())).toMatchObject({ status: "error", retryable: true });
      expect(await startClipAction(shotStart())).toMatchObject({ status: "error", retryable: true });
    }
    expect(mocks.startMediaJob).toHaveBeenCalledTimes(15);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
  });

  it("clip start failures that are recorded (insufficient credits) carry their kind and stop at the daily backstop", async () => {
    mocks.startMediaJob.mockRejectedValue(new MediaError("INSUFFICIENT_CREDITS"));
    const { limit } = RATE_LIMITS.analyticsEvents;

    for (let i = 0; i < limit + 5; i += 1) await startClipAction(shotStart());

    expect(mocks.insert).toHaveBeenCalledTimes(limit);
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      event: "media_job_start_failed",
      properties: { kind: "video_clip", reason: "INSUFFICIENT_CREDITS" },
    });
  });

  it("media start failures that are recorded (insufficient credits) stop at the per-user daily backstop", async () => {
    mocks.startMediaJob.mockRejectedValue(new MediaError("INSUFFICIENT_CREDITS"));
    const { limit } = RATE_LIMITS.analyticsEvents;

    for (let i = 0; i < limit + 20; i += 1) await startCharacterReferenceAction(mediaStart());

    expect(mocks.insert).toHaveBeenCalledTimes(limit);
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      event: "media_job_start_failed",
      properties: { kind: "character_reference", reason: "INSUFFICIENT_CREDITS" },
    });
  });

  it("refusals that are still recorded (insufficient credits) stop at the per-user daily backstop", async () => {
    mocks.analyze.mockRejectedValue(new AnalyzerError("INSUFFICIENT_CREDITS"));
    const { limit } = RATE_LIMITS.analyticsEvents;

    // Each recorded refusal writes two events (started + failed).
    for (let i = 0; i < limit / 2 + 50; i += 1) await analyzeDrama({ status: "idle" }, analyzeForm());

    expect(mocks.insert).toHaveBeenCalledTimes(limit);
    expect(mocks.insert.mock.calls.map(([row]) => (row as { event: string }).event).slice(0, 2)).toEqual([
      "analyzer_started",
      "analyzer_failed",
    ]);
  });
});
