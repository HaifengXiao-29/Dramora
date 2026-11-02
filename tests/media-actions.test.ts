import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The media server actions (lib/media/actions.ts) — character references
 * (P1.2) and shots, keyframes, clips and takes (P1.3): the user comes from
 * the session (never input), inputs are validated before the service is
 * called, media refusals show their own message and anything else a generic
 * one (logged, never leaked), the page is revalidated, a new start kicks the
 * worker after the response (never throwing into it), analytics skip replays
 * and refusals that started nothing, and the polling's refresh kicks the
 * worker only for a user with a running job, rate-limited.
 */

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const CHARACTER = "6d4b2c3e-8f9a-4b0c-9d2e-3f4a5b6c7d8e";
const ASSET = "7e5c3d4f-9a0b-4c1d-8e3f-4a5b6c7d8e9f";
const JOB = "8f6d4e5a-0b1c-4d2e-9f4a-5b6c7d8e9fa0";
const REQUEST = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const SHOT = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const VERSION = "4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a";
const EPISODE_PAGES = "/dashboard/stories/[id]/episodes/[number]";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  track: vi.fn(),
  revalidatePath: vi.fn(),
  after: vi.fn(),
  runMediaWorker: vi.fn(),
  getMediaWorkerDeps: vi.fn(),
  service: {
    saveCharacterProfile: vi.fn(),
    startJob: vi.fn(),
    approveReference: vi.fn(),
    clearReference: vi.fn(),
    approveLocationReference: vi.fn(),
    clearLocationReference: vi.fn(),
    cancelJob: vi.fn(),
    createShot: vi.fn(),
    updateShot: vi.fn(),
    removeShot: vi.fn(),
    approveKeyframe: vi.fn(),
    selectTake: vi.fn(),
  },
  hasActiveMediaJob: vi.fn(),
  consumeRateLimit: vi.fn(),
  getMediaConfig: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/media/service", () => ({ getMediaService: () => mocks.service }));
vi.mock("@/lib/media/worker", () => ({ getMediaWorkerDeps: mocks.getMediaWorkerDeps, runMediaWorker: mocks.runMediaWorker }));
vi.mock("@/lib/db/media", () => ({ hasActiveMediaJob: mocks.hasActiveMediaJob }));
vi.mock("@/lib/media/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/media/config")>()),
  getMediaConfig: mocks.getMediaConfig,
}));
vi.mock("@/lib/rate-limit", () => ({ consumeRateLimit: mocks.consumeRateLimit, userSubject: (id: string) => `u:${id}` }));

import {
  approveKeyframeAction,
  approveLocationReferenceAction,
  approveReferenceAction,
  clearLocationReferenceAction,
  startLocationReferenceAction,
  cancelMediaJobAction,
  clearReferenceAction,
  createShotAction,
  refreshMediaAction,
  removeShotAction,
  saveCharacterProfileAction,
  selectTakeAction,
  startCharacterReferenceAction,
  startClipAction,
  startKeyframeAction,
  updateShotAction,
  type CreateShotState,
  type SaveCharacterProfileState,
  type UpdateShotState,
} from "@/lib/media/actions";
import { ERROR_MESSAGES } from "@/lib/errors";
import { MEDIA_TIMINGS } from "@/lib/media/config";
import { MEDIA_ERROR_MESSAGES, MediaError, type MediaErrorCode } from "@/lib/media/errors";

const idle: SaveCharacterProfileState = { status: "idle" };
const RELOAD = "Please reload the page and try again.";

function character(extra: Record<string, unknown> = {}) {
  return {
    id: CHARACTER,
    user_id: USER,
    story_id: STORY,
    name_key: "mara",
    display_name: "Mara",
    linked_story_version_id: null,
    appearance: "Tall, grey eyes",
    wardrobe: "Oilskin coat",
    consistent_traits: "Scar on the left hand",
    approved_asset_id: null,
    profile_revision: 3,
    created_at: "2026-10-10T10:00:00.000Z",
    updated_at: "2026-10-10T10:00:00.000Z",
    ...extra,
  };
}

function profileForm(fields: Record<string, string> = {}) {
  const data = new FormData();
  const values = {
    storyId: STORY,
    name: "Mara",
    appearance: "Tall, grey eyes",
    wardrobe: "Oilskin coat",
    consistentTraits: "Scar on the left hand",
    shownRevision: "2",
    ...fields,
  };
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const start = (extra: Record<string, unknown> = {}) =>
  startCharacterReferenceAction({ requestId: REQUEST, characterId: CHARACTER, shownRevision: 3, ...extra } as Parameters<
    typeof startCharacterReferenceAction
  >[0]);

const outcome = (extra: Record<string, unknown> = {}) => ({
  jobId: JOB,
  kind: "character_reference",
  status: "queued",
  creditsCharged: 10,
  replayed: false,
  ...extra,
});

function shotRow(extra: Record<string, unknown> = {}) {
  return {
    id: SHOT,
    user_id: USER,
    story_id: STORY,
    episode_id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    episode_version_id: VERSION,
    scene_number: 2,
    position: 0,
    prompt: "Handheld close-up on the ledger",
    duration_seconds: 5,
    audio_mode: "native",
    aspect: "9:16",
    resolution: "720p",
    keyframe_asset_id: null,
    selected_take_asset_id: null,
    revision: 4,
    created_at: "2026-10-11T10:00:00.000Z",
    updated_at: "2026-10-11T10:00:00.000Z",
    ...extra,
  };
}

/** The after() callbacks the actions scheduled. */
const scheduled = () => mocks.after.mock.calls.map(([callback]) => callback as () => Promise<void>);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "writer@example.com" }, supabase: {} });
  mocks.track.mockResolvedValue(undefined);
  mocks.getMediaWorkerDeps.mockReturnValue({ deps: true });
  mocks.runMediaWorker.mockResolvedValue({});
  mocks.service.saveCharacterProfile.mockResolvedValue(character());
  mocks.service.startJob.mockResolvedValue(outcome());
  mocks.service.approveReference.mockResolvedValue({ character: character({ approved_asset_id: ASSET }), changed: true });
  mocks.service.clearReference.mockResolvedValue(character());
  mocks.service.cancelJob.mockResolvedValue(outcome({ status: "cancelled" }));
  mocks.service.createShot.mockResolvedValue(shotRow());
  mocks.service.updateShot.mockResolvedValue(shotRow({ revision: 5, prompt: "Close on the ledger", duration_seconds: 8, audio_mode: "off" }));
  mocks.service.removeShot.mockResolvedValue(undefined);
  mocks.service.approveKeyframe.mockResolvedValue({ shot: shotRow({ keyframe_asset_id: ASSET }), changed: true });
  mocks.service.selectTake.mockResolvedValue({ shot: shotRow({ selected_take_asset_id: ASSET }), changed: true });
  mocks.hasActiveMediaJob.mockResolvedValue(true);
  mocks.consumeRateLimit.mockResolvedValue(true);
  mocks.getMediaConfig.mockReturnValue({ enabled: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("saveCharacterProfileAction", () => {
  it("refuses a signed-out request before anything else", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await saveCharacterProfileAction(idle, profileForm())).toEqual({
      status: "error",
      message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.service.saveCharacterProfile).not.toHaveBeenCalled();
  });

  it("saves the validated profile as the session's user, with the revision the page showed", async () => {
    const form = profileForm({
      storyId: STORY.toUpperCase(),
      name: "  Mara ",
      appearance: "  Tall,\r\ngrey eyes  ",
      userId: OTHER_USER,
    });
    const state = await saveCharacterProfileAction(idle, form);

    expect(mocks.service.saveCharacterProfile).toHaveBeenCalledTimes(1);
    expect(mocks.service.saveCharacterProfile).toHaveBeenCalledWith(USER, {
      storyId: STORY,
      name: "Mara",
      profile: { appearance: "Tall,\ngrey eyes", wardrobe: "Oilskin coat", consistentTraits: "Scar on the left hand" },
      shownRevision: 2,
    });
    expect(state).toEqual({
      status: "success",
      message: "Description saved.",
      saved: {
        characterId: CHARACTER,
        revision: 3,
        appearance: "Tall, grey eyes",
        wardrobe: "Oilskin coat",
        consistentTraits: "Scar on the left hand",
      },
    });
    // Only what the form needs goes back to the browser (no user id or story rows).
    expect(JSON.stringify(state)).not.toContain(USER);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
  });

  it("accepts 0 as the shown revision (no profile yet)", async () => {
    await saveCharacterProfileAction(idle, profileForm({ shownRevision: "0" }));
    expect(mocks.service.saveCharacterProfile.mock.calls[0][1]).toMatchObject({ shownRevision: 0 });
  });

  it("returns field errors for a description over its limit, keeping what was typed, without saving", async () => {
    const long = "x".repeat(601);
    const state = await saveCharacterProfileAction(idle, profileForm({ appearance: long }));
    expect(state.status).toBe("error");
    expect(state.fieldErrors?.appearance?.[0]).toBe("Keep the appearance under 600 characters.");
    expect(state.values?.appearance).toBe(long);
    expect(mocks.service.saveCharacterProfile).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ["shownRevision", "abc"],
    ["shownRevision", "-1"],
    ["shownRevision", ""],
    ["name", ""],
    ["storyId", "not-a-story"],
  ])("lifts a bad hidden field (%s = %j) to the form message", async (field, value) => {
    const state = await saveCharacterProfileAction(idle, profileForm({ [field]: value }));
    expect(state.status).toBe("error");
    expect(state.message).toBe(field === "storyId" ? "Story not found." : RELOAD);
    expect(mocks.service.saveCharacterProfile).not.toHaveBeenCalled();
  });

  it.each<[MediaErrorCode, boolean]>([
    ["PROFILE_CHANGED", false],
    ["NO_MEDIA_ACCESS", false],
    ["CHARACTER_NOT_IN_STORY", false],
    ["SAVE_FAILED", true],
  ])("shows the media message for %s (retryable: %s), keeping the values, without revalidating", async (code, retryable) => {
    mocks.service.saveCharacterProfile.mockRejectedValue(new MediaError(code));
    const state = await saveCharacterProfileAction(idle, profileForm());
    expect(state).toMatchObject({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable });
    expect(state.values?.appearance).toBe("Tall, grey eyes");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it("logs an unexpected error and shows the generic message, never the error's own", async () => {
    mocks.service.saveCharacterProfile.mockRejectedValue(new Error("connection to db-secret-host refused"));
    const state = await saveCharacterProfileAction(idle, profileForm());
    expect(state).toMatchObject({ status: "error", message: MEDIA_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(JSON.stringify(state)).not.toContain("db-secret-host");
    expect(mocks.logger.error).toHaveBeenCalledWith("media.save_profile_action_failed", expect.objectContaining({ userId: USER }));
  });
});

describe("startCharacterReferenceAction", () => {
  it("refuses a signed-out request before anything else", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await start()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED, retryable: false });
    expect(mocks.service.startJob).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each([
    ["a bad request id", { requestId: "nope" }, RELOAD],
    ["a missing request id", { requestId: undefined }, RELOAD],
    ["a bad character id", { characterId: "nope" }, "Character not found."],
    ["revision 0 (no profile)", { shownRevision: 0 }, RELOAD],
    ["a missing revision", { shownRevision: undefined }, RELOAD],
    ["a fractional revision", { shownRevision: 1.5 }, RELOAD],
  ])("refuses %s without calling the service", async (_label, extra, message) => {
    const result = await start(extra);
    expect(result).toEqual({ status: "error", message, retryable: false });
    expect(mocks.service.startJob).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("refuses an input that isn't an object with the generic message (never a validator's own words)", async () => {
    for (const input of [null, "x", 42, []]) {
      const result = await startCharacterReferenceAction(input as unknown as Parameters<typeof startCharacterReferenceAction>[0]);
      expect(result).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE, retryable: false });
    }
    expect(await approveReferenceAction(null as unknown as Parameters<typeof approveReferenceAction>[0])).toMatchObject({
      message: ERROR_MESSAGES.DATABASE,
    });
    expect(mocks.service.startJob).not.toHaveBeenCalled();
    expect(mocks.service.approveReference).not.toHaveBeenCalled();
  });

  it("starts a character reference as the session's user (never an id from input) and records it", async () => {
    const result = await start({ characterId: CHARACTER.toUpperCase(), userId: OTHER_USER, kind: "video_clip", cost: 1 });

    expect(result).toEqual({ status: "ok", message: "Generating the reference image. It appears here when it's ready." });
    expect(mocks.service.startJob).toHaveBeenCalledWith(USER, {
      kind: "character_reference",
      subjectId: CHARACTER,
      requestId: REQUEST,
      shownRevision: 3,
    });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("media_job_started", { userId: USER, properties: { kind: "character_reference" } });
    // The balance changed: the layout (header balance) and the page re-render.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });

  it("kicks the worker after the response with what is left of this request's budget and deadline", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await start();
    now += 4_000; // the response took 4 s

    const [kick] = scheduled();
    await kick();

    expect(mocks.runMediaWorker).toHaveBeenCalledTimes(1);
    const [deps, options] = mocks.runMediaWorker.mock.calls[0];
    expect(deps).toEqual({ deps: true });
    expect(options.workerId).toMatch(/^action-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(options.budgetMs).toBe(MEDIA_TIMINGS.workerBudgetMs - 4_000);
    expect(options.deadlineMs).toBe(MEDIA_TIMINGS.workerDeadlineMs - 4_000);
  });

  it("uses a new worker id per kick", async () => {
    await start();
    await start({ requestId: "2a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" });
    for (const kick of scheduled()) await kick();
    const ids = mocks.runMediaWorker.mock.calls.map(([, options]) => options.workerId);
    expect(new Set(ids).size).toBe(2);
  });

  it("doesn't run the worker when the request's budget is already spent", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await start();
    now += MEDIA_TIMINGS.workerBudgetMs;
    await scheduled()[0]();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
  });

  it("never throws from the kick: a failing worker or missing worker deps is logged", async () => {
    mocks.runMediaWorker.mockRejectedValue(new Error("boom"));
    await start();
    await expect(scheduled()[0]()).resolves.toBeUndefined();
    expect(mocks.logger.error).toHaveBeenCalledWith("media.worker_kick_failed", expect.objectContaining({ jobId: JOB }));

    mocks.logger.error.mockClear();
    mocks.getMediaWorkerDeps.mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });
    await start({ requestId: "2a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" });
    await expect(scheduled()[1]()).resolves.toBeUndefined();
    expect(mocks.logger.error).toHaveBeenCalledWith("media.worker_kick_failed", expect.objectContaining({ jobId: JOB }));
  });

  it("still answers when after() can't be used (outside a request scope)", async () => {
    mocks.after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    expect(await start()).toMatchObject({ status: "ok" });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.worker_kick_failed", expect.objectContaining({ jobId: JOB }));
  });

  it("neither records nor kicks again for a replayed request (it was counted when it first ran)", async () => {
    mocks.service.startJob.mockResolvedValue(outcome({ replayed: true, status: "running" }));
    expect(await start()).toEqual({ status: "ok", message: "This generation was already started. Its status is shown below." });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each<MediaErrorCode>([
    "UNAUTHORIZED",
    "NO_MEDIA_ACCESS",
    "MEDIA_UNAVAILABLE",
    "CHARACTER_NOT_FOUND",
    "STORY_NOT_FOUND",
    "CHARACTER_NOT_IN_STORY",
    "PROFILE_CHANGED",
    "APPEARANCE_REQUIRED",
    "GENERATION_IN_PROGRESS",
    "STORY_BUSY",
    "MINOR_CHARACTER",
    "REGENERATION_LIMIT",
    "RUNNING_LIMIT",
    "FAILURE_LIMIT",
    "ATTEMPT_LIMIT",
    "SPEND_LIMIT",
  ])("records nothing for %s (refused before anything started) and shows its message", async (code) => {
    mocks.service.startJob.mockRejectedValue(new MediaError(code));
    expect(await start()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable: false });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("records nothing for QUOTA_UNAVAILABLE (the quota couldn't be checked: refused before anything started) and calls it retryable", async () => {
    mocks.service.startJob.mockRejectedValue(new MediaError("QUOTA_UNAVAILABLE"));
    expect(await start()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.QUOTA_UNAVAILABLE, retryable: true });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each<[MediaErrorCode, boolean]>([
    ["INSUFFICIENT_CREDITS", false],
    ["START_FAILED", true],
  ])("records %s as a failed start", async (code, retryable) => {
    mocks.service.startJob.mockRejectedValue(new MediaError(code));
    expect(await start()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable });
    expect(mocks.track).toHaveBeenCalledWith("media_job_start_failed", {
      userId: USER,
      properties: { kind: "character_reference", reason: code },
    });
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("records an unexpected error as INTERNAL, logs it and shows the generic message only", async () => {
    mocks.service.startJob.mockRejectedValue(new Error("provider said: secret-token-123"));
    const result = await start();
    expect(result).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.START_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("secret-token");
    expect(mocks.track).toHaveBeenCalledWith("media_job_start_failed", {
      userId: USER,
      properties: { kind: "character_reference", reason: "INTERNAL" },
    });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.start_reference_action_failed", expect.objectContaining({ userId: USER }));
  });
});

describe("approveReferenceAction", () => {
  it("approves as the session's user, records it and revalidates the story page", async () => {
    const result = await approveReferenceAction({ characterId: CHARACTER, assetId: ASSET.toUpperCase(), userId: OTHER_USER } as Parameters<
      typeof approveReferenceAction
    >[0]);
    expect(result).toEqual({ status: "ok", message: "Approved as Mara's reference." });
    expect(mocks.service.approveReference).toHaveBeenCalledWith(USER, CHARACTER, ASSET);
    expect(mocks.track).toHaveBeenCalledWith("media_reference_approved", { userId: USER });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
  });

  it("records nothing when the image already was the approved reference (a second tab, a double submit)", async () => {
    mocks.service.approveReference.mockResolvedValue({ character: character({ approved_asset_id: ASSET }), changed: false });
    expect(await approveReferenceAction({ characterId: CHARACTER, assetId: ASSET })).toEqual({
      status: "ok",
      message: "Approved as Mara's reference.",
    });
    expect(mocks.service.approveReference).toHaveBeenCalledWith(USER, CHARACTER, ASSET);
    expect(mocks.track).not.toHaveBeenCalled();
    // The page still refreshes to show the approval.
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
  });

  it("refuses bad ids and signed-out requests without calling the service", async () => {
    expect(await approveReferenceAction({ characterId: CHARACTER, assetId: "x" })).toEqual({
      status: "error",
      message: "Image not found.",
      retryable: false,
    });
    expect(await approveReferenceAction({ characterId: "x", assetId: ASSET })).toMatchObject({ message: "Character not found." });
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await approveReferenceAction({ characterId: CHARACTER, assetId: ASSET })).toMatchObject({
      message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.service.approveReference).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each<MediaErrorCode>(["REFERENCE_NOT_APPROVABLE", "CHARACTER_NOT_FOUND", "NO_MEDIA_ACCESS", "MEDIA_UNAVAILABLE"])(
    "shows %s, records nothing and doesn't revalidate",
    async (code) => {
      mocks.service.approveReference.mockRejectedValue(new MediaError(code));
      expect(await approveReferenceAction({ characterId: CHARACTER, assetId: ASSET })).toEqual({
        status: "error",
        message: MEDIA_ERROR_MESSAGES[code],
        retryable: false,
      });
      expect(mocks.track).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("logs an unexpected error and shows the generic save message", async () => {
    mocks.service.approveReference.mockRejectedValue(new Error("pg: deadlock"));
    expect(await approveReferenceAction({ characterId: CHARACTER, assetId: ASSET })).toEqual({
      status: "error",
      message: MEDIA_ERROR_MESSAGES.SAVE_FAILED,
      retryable: true,
    });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.approve_reference_action_failed", expect.anything());
  });
});

describe("clearReferenceAction", () => {
  it("clears as the session's user and revalidates the story page", async () => {
    expect(await clearReferenceAction({ characterId: CHARACTER })).toEqual({
      status: "ok",
      message: "Mara has no approved reference now.",
    });
    expect(mocks.service.clearReference).toHaveBeenCalledWith(USER, CHARACTER);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("validates, maps refusals and hides unexpected errors", async () => {
    expect(await clearReferenceAction({ characterId: "x" })).toMatchObject({ status: "error", message: "Character not found." });
    mocks.service.clearReference.mockRejectedValueOnce(new MediaError("NO_MEDIA_ACCESS"));
    expect(await clearReferenceAction({ characterId: CHARACTER })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.NO_MEDIA_ACCESS });
    mocks.service.clearReference.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await clearReferenceAction({ characterId: CHARACTER })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.SAVE_FAILED });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.clear_reference_action_failed", expect.anything());
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await clearReferenceAction({ characterId: CHARACTER })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED });
  });
});

describe("cancelMediaJobAction", () => {
  it("cancels as the session's user and revalidates (the refund changes the balance)", async () => {
    expect(await cancelMediaJobAction({ jobId: JOB.toUpperCase() })).toEqual({
      status: "ok",
      message: "Generation cancelled. Its refund is shown below.",
    });
    expect(mocks.service.cancelJob).toHaveBeenCalledWith(USER, JOB);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("explains a generation that can't be cancelled any more and refreshes what's shown", async () => {
    mocks.service.cancelJob.mockRejectedValue(new MediaError("NOT_CANCELLABLE"));
    expect(await cancelMediaJobAction({ jobId: JOB })).toEqual({
      status: "error",
      message: MEDIA_ERROR_MESSAGES.NOT_CANCELLABLE,
      retryable: false,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("validates, maps unknown jobs and hides unexpected errors", async () => {
    expect(await cancelMediaJobAction({ jobId: "x" })).toMatchObject({ status: "error", message: "Generation not found." });
    expect(mocks.service.cancelJob).not.toHaveBeenCalled();
    mocks.service.cancelJob.mockRejectedValueOnce(new MediaError("JOB_NOT_FOUND"));
    expect(await cancelMediaJobAction({ jobId: JOB })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.JOB_NOT_FOUND });
    mocks.service.cancelJob.mockRejectedValueOnce(new Error("timeout"));
    expect(await cancelMediaJobAction({ jobId: JOB })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.cancel_job_action_failed", expect.anything());
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await cancelMediaJobAction({ jobId: JOB })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED });
  });
});

// ---------------------------------------------------------------- shots (P1.3)

const idleShot: CreateShotState = { status: "idle" };
const idleUpdate: UpdateShotState = { status: "idle" };

function shotForm(fields: Record<string, string | string[]> = {}) {
  const data = new FormData();
  const values: Record<string, string | string[]> = {
    episodeVersionId: VERSION,
    sceneNumber: "2",
    prompt: "Handheld close-up on the ledger",
    durationSeconds: "5",
    audioMode: "native",
    characterIds: [CHARACTER],
    ...fields,
  };
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  }
  return data;
}

function directionForm(fields: Record<string, string> = {}) {
  const data = new FormData();
  const values = {
    shotId: SHOT,
    shotRevision: "4",
    prompt: "Close on the ledger",
    durationSeconds: "8",
    audioMode: "off",
    ...fields,
  };
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("createShotAction", () => {
  it("refuses a signed-out request before anything else", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await createShotAction(idleShot, shotForm())).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED });
    expect(mocks.service.createShot).not.toHaveBeenCalled();
  });

  it("adds the validated shot as the session's user, revalidates the episode pages and records nothing", async () => {
    const form = shotForm({
      episodeVersionId: VERSION.toUpperCase(),
      prompt: "  Handheld close-up\r\non the ledger  ",
      characterIds: [CHARACTER.toUpperCase(), ASSET],
      userId: OTHER_USER,
      cost: "1",
    });
    const state = await createShotAction(idleShot, form);

    expect(mocks.service.createShot).toHaveBeenCalledTimes(1);
    expect(mocks.service.createShot).toHaveBeenCalledWith(USER, {
      episodeVersionId: VERSION,
      sceneNumber: 2,
      prompt: "Handheld close-up\non the ledger",
      durationSeconds: 5,
      audioMode: "native",
      characterIds: [CHARACTER, ASSET],
    });
    expect(state).toEqual({
      status: "success",
      message: "Shot added. Generate its keyframe next.",
      created: { shotId: SHOT, sceneNumber: 2 },
    });
    expect(JSON.stringify(state)).not.toContain(USER);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PAGES, "page");
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("adds a scene-only shot (no characters)", async () => {
    const data = shotForm();
    data.delete("characterIds");
    await createShotAction(idleShot, data);
    expect(mocks.service.createShot.mock.calls[0][1]).toMatchObject({ characterIds: [] });
  });

  it.each([
    ["an empty prompt", { prompt: "   " }, "prompt", "Write the prompt."],
    ["a prompt over its limit", { prompt: "x".repeat(2001) }, "prompt", "Keep the prompt under 2,000 characters."],
    ["a clip length the tool doesn't offer", { durationSeconds: "6" }, "durationSeconds", "Choose a clip length."],
    ["an unknown sound setting", { audioMode: "loud" }, "audioMode", "Choose whether the clip has sound."],
    ["a scene out of range", { sceneNumber: "13" }, "sceneNumber", "Choose a scene."],
    ["four characters", { characterIds: [CHARACTER, ASSET, JOB, REQUEST] }, "characterIds", "Choose at most 3 characters."],
    ["a character twice", { characterIds: [CHARACTER, CHARACTER] }, "characterIds", "Choose each character once."],
    ["a bad character id", { characterIds: ["nope"] }, "characterIds", "Character not found."],
  ])("returns a field error for %s, keeping what was typed, without saving", async (_label, fields, field, message) => {
    const state = await createShotAction(idleShot, shotForm(fields));
    expect(state.status).toBe("error");
    expect(state.fieldErrors?.[field as keyof NonNullable<CreateShotState["fieldErrors"]>]?.[0]).toBe(message);
    expect(state.values?.sceneNumber).toBe("sceneNumber" in fields ? fields.sceneNumber : "2");
    expect(mocks.service.createShot).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("lifts a bad script version id (a hidden field) to the form message", async () => {
    const state = await createShotAction(idleShot, shotForm({ episodeVersionId: "not-a-version" }));
    expect(state).toMatchObject({ status: "error", message: "Script version not found." });
    expect(mocks.service.createShot).not.toHaveBeenCalled();
  });

  it.each<[MediaErrorCode, boolean]>([
    ["EPISODE_VERSION_NOT_FOUND", false],
    ["EPISODE_VERSION_NOT_ELIGIBLE", false],
    ["SCENE_NOT_FOUND", false],
    ["CHARACTER_NOT_FOUND", false],
    ["TOO_MANY_CHARACTERS", false],
    ["SHOT_LIMIT", false],
    ["NO_MEDIA_ACCESS", false],
    ["MEDIA_UNAVAILABLE", false],
    ["SAVE_FAILED", true],
  ])("shows the media message for %s (retryable: %s), keeping the values, without revalidating", async (code, retryable) => {
    mocks.service.createShot.mockRejectedValue(new MediaError(code));
    const state = await createShotAction(idleShot, shotForm());
    expect(state).toMatchObject({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable });
    expect(state.values?.prompt).toBe("Handheld close-up on the ledger");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it("logs an unexpected error and shows the generic message, never the error's own", async () => {
    mocks.service.createShot.mockRejectedValue(new Error("duplicate key value violates media_shots_pkey"));
    const state = await createShotAction(idleShot, shotForm());
    expect(state).toMatchObject({ status: "error", message: MEDIA_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(JSON.stringify(state)).not.toContain("media_shots_pkey");
    expect(mocks.logger.error).toHaveBeenCalledWith("media.create_shot_action_failed", expect.objectContaining({ userId: USER }));
  });
});

describe("updateShotAction", () => {
  it("passes the shot's location only when the form has the field (R-15 phase 4): an id, empty for none, absent for unchanged", async () => {
    const LOCATION = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
    mocks.service.updateShot.mockResolvedValue(shotRow({ revision: 5, prompt: "Close on the ledger", duration_seconds: 8, audio_mode: "off", location_id: LOCATION }));
    const state = await updateShotAction(idleUpdate, directionForm({ locationId: LOCATION.toUpperCase() }));
    expect(mocks.service.updateShot).toHaveBeenLastCalledWith(USER, expect.objectContaining({ locationId: LOCATION }));
    expect(state).toMatchObject({ status: "success", saved: { locationId: LOCATION } });

    await updateShotAction(idleUpdate, directionForm({ locationId: "" }));
    expect(mocks.service.updateShot).toHaveBeenLastCalledWith(USER, expect.objectContaining({ locationId: null }));

    await updateShotAction(idleUpdate, directionForm());
    expect(mocks.service.updateShot.mock.calls.at(-1)?.[1]).not.toHaveProperty("locationId");

    expect((await updateShotAction(idleUpdate, directionForm({ locationId: "not-a-location" }))).status).toBe("error");
  });

  it("refuses a signed-out request before anything else", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await updateShotAction(idleUpdate, directionForm())).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED });
    expect(mocks.service.updateShot).not.toHaveBeenCalled();
  });

  it("saves the direction as the session's user, with the revision the page showed, and returns what was saved", async () => {
    const state = await updateShotAction(idleUpdate, directionForm({ shotId: SHOT.toUpperCase(), prompt: " Close on the ledger\r\n" }));
    expect(mocks.service.updateShot).toHaveBeenCalledWith(USER, {
      shotId: SHOT,
      shotRevision: 4,
      prompt: "Close on the ledger",
      durationSeconds: 8,
      audioMode: "off",
    });
    expect(state).toEqual({
      status: "success",
      message: "Direction saved.",
      saved: { shotId: SHOT, revision: 5, prompt: "Close on the ledger", durationSeconds: 8, audioMode: "off" },
    });
    expect(JSON.stringify(state)).not.toContain(USER);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PAGES, "page");
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each([
    ["shotRevision", "0", RELOAD],
    ["shotRevision", "abc", RELOAD],
    ["shotRevision", "", RELOAD],
    ["shotId", "nope", "Shot not found."],
  ])("lifts a bad hidden field (%s = %j) to the form message", async (field, value, message) => {
    const state = await updateShotAction(idleUpdate, directionForm({ [field]: value }));
    expect(state).toMatchObject({ status: "error", message });
    expect(mocks.service.updateShot).not.toHaveBeenCalled();
  });

  it("returns field errors for the direction without saving", async () => {
    const state = await updateShotAction(idleUpdate, directionForm({ prompt: "", durationSeconds: "10" }));
    expect(state.fieldErrors?.prompt?.[0]).toBe("Write the prompt.");
    expect(state.fieldErrors?.durationSeconds?.[0]).toBe("Choose a clip length.");
    expect(mocks.service.updateShot).not.toHaveBeenCalled();
  });

  it.each<[MediaErrorCode, boolean]>([
    ["SHOT_CHANGED", false],
    ["SHOT_NOT_FOUND", false],
    ["NO_MEDIA_ACCESS", false],
    ["SAVE_FAILED", true],
  ])("shows %s (retryable: %s), keeping the edits, without revalidating", async (code, retryable) => {
    mocks.service.updateShot.mockRejectedValue(new MediaError(code));
    const state = await updateShotAction(idleUpdate, directionForm());
    expect(state).toMatchObject({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable });
    expect(state.values?.prompt).toBe("Close on the ledger");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("logs an unexpected error and shows the generic message", async () => {
    mocks.service.updateShot.mockRejectedValue(new Error("statement timeout on media_shots"));
    const state = await updateShotAction(idleUpdate, directionForm());
    expect(state).toMatchObject({ message: MEDIA_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(JSON.stringify(state)).not.toContain("statement timeout");
    expect(mocks.logger.error).toHaveBeenCalledWith("media.update_shot_action_failed", expect.objectContaining({ userId: USER }));
  });
});

describe("removeShotAction", () => {
  it("removes as the session's user and revalidates the episode pages", async () => {
    expect(await removeShotAction({ shotId: SHOT.toUpperCase(), userId: OTHER_USER } as Parameters<typeof removeShotAction>[0])).toEqual({
      status: "ok",
      message: "Shot removed.",
    });
    expect(mocks.service.removeShot).toHaveBeenCalledWith(USER, SHOT);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PAGES, "page");
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("explains a shot that already has generations, and doesn't revalidate", async () => {
    mocks.service.removeShot.mockRejectedValue(new MediaError("SHOT_IN_USE"));
    expect(await removeShotAction({ shotId: SHOT })).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.SHOT_IN_USE, retryable: false });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("validates, hides unexpected errors and refuses signed-out requests", async () => {
    expect(await removeShotAction({ shotId: "x" })).toMatchObject({ status: "error", message: "Shot not found." });
    expect(mocks.service.removeShot).not.toHaveBeenCalled();
    mocks.service.removeShot.mockRejectedValueOnce(new Error("fk violation"));
    expect(await removeShotAction({ shotId: SHOT })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.remove_shot_action_failed", expect.anything());
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await removeShotAction({ shotId: SHOT })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED });
  });
});

/** Every shot start refusal that started nothing (lib/media/actions.ts MEDIA_START_PRE_CLAIM). */
const SHOT_PRE_CLAIM: MediaErrorCode[] = [
  "UNAUTHORIZED",
  "NO_MEDIA_ACCESS",
  "NO_VIDEO_ACCESS",
  "MEDIA_UNAVAILABLE",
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

describe.each([
  {
    name: "startKeyframeAction",
    action: startKeyframeAction,
    kind: "keyframe" as const,
    log: "media.start_keyframe_action_failed",
    message: "Generating the keyframe. It appears here when it's ready.",
  },
  {
    name: "startClipAction",
    action: startClipAction,
    kind: "video_clip" as const,
    log: "media.start_clip_action_failed",
    message: "The clip is on its way. Clips take several minutes; it appears here when it's ready.",
  },
])("$name", ({ action, kind, log, message }) => {
  const startShot = (extra: Record<string, unknown> = {}) =>
    action({ requestId: REQUEST, shotId: SHOT, shotRevision: 4, ...extra } as Parameters<typeof action>[0]);

  beforeEach(() => {
    mocks.service.startJob.mockResolvedValue(outcome({ kind }));
  });

  it("refuses a signed-out request before anything else", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await startShot()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED, retryable: false });
    expect(mocks.service.startJob).not.toHaveBeenCalled();
  });

  it("starts the shot's job as the session's user, with the revision the page showed (never a kind, cost or user from input)", async () => {
    const result = await startShot({ shotId: SHOT.toUpperCase(), userId: OTHER_USER, kind: "character_reference", cost: 1 });
    expect(result).toEqual({ status: "ok", message });
    expect(mocks.service.startJob).toHaveBeenCalledWith(USER, { kind, subjectId: SHOT, requestId: REQUEST, shotRevision: 4 });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("media_job_started", { userId: USER, properties: { kind } });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await scheduled()[0]();
    expect(mocks.runMediaWorker).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a missing revision", { shotRevision: undefined }, RELOAD],
    ["revision 0", { shotRevision: 0 }, RELOAD],
    ["a fractional revision", { shotRevision: 2.5 }, RELOAD],
    ["a bad request id", { requestId: "nope" }, RELOAD],
    ["a bad shot id", { shotId: "nope" }, "Shot not found."],
  ])("refuses %s without calling the service", async (_label, extra, text) => {
    expect(await startShot(extra)).toEqual({ status: "error", message: text, retryable: false });
    expect(mocks.service.startJob).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each(SHOT_PRE_CLAIM)("records nothing for %s (refused before anything started) and shows its message", async (code) => {
    mocks.service.startJob.mockRejectedValue(new MediaError(code));
    expect(await startShot()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable: false });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("records nothing for QUOTA_UNAVAILABLE of this kind and calls it retryable", async () => {
    mocks.service.startJob.mockRejectedValue(new MediaError("QUOTA_UNAVAILABLE"));
    expect(await startShot()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.QUOTA_UNAVAILABLE, retryable: true });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each<[MediaErrorCode, boolean]>([
    ["INSUFFICIENT_CREDITS", false],
    ["START_FAILED", true],
  ])("records %s as a failed start of this kind", async (code, retryable) => {
    mocks.service.startJob.mockRejectedValue(new MediaError(code));
    expect(await startShot()).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable });
    expect(mocks.track).toHaveBeenCalledWith("media_job_start_failed", { userId: USER, properties: { kind, reason: code } });
  });

  it("records an unexpected error as INTERNAL of this kind, logs it and shows the generic message only", async () => {
    mocks.service.startJob.mockRejectedValue(new Error("kling said: secret-key-123"));
    const result = await startShot();
    expect(result).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.START_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("secret-key");
    expect(mocks.track).toHaveBeenCalledWith("media_job_start_failed", { userId: USER, properties: { kind, reason: "INTERNAL" } });
    expect(mocks.logger.error).toHaveBeenCalledWith(log, expect.objectContaining({ userId: USER }));
  });

  it("neither records nor kicks again for a replayed request", async () => {
    mocks.service.startJob.mockResolvedValue(outcome({ kind, replayed: true, status: "provider_processing" }));
    expect(await startShot()).toEqual({ status: "ok", message: "This generation was already started. Its status is shown below." });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });
});

describe.each([
  {
    name: "approveKeyframeAction",
    action: approveKeyframeAction,
    service: () => mocks.service.approveKeyframe,
    event: "media_keyframe_approved",
    set: "Keyframe approved: this shot's clips start from it.",
    cleared: "This shot has no approved keyframe now.",
    refusal: "KEYFRAME_NOT_APPROVABLE" as MediaErrorCode,
    badAsset: "Image not found.",
    log: "media.approve_keyframe_action_failed",
  },
  {
    name: "selectTakeAction",
    action: selectTakeAction,
    service: () => mocks.service.selectTake,
    event: "media_take_selected",
    set: "Take selected.",
    cleared: "This shot has no selected take now.",
    refusal: "TAKE_NOT_SELECTABLE" as MediaErrorCode,
    badAsset: "Clip not found.",
    log: "media.select_take_action_failed",
  },
])("$name", ({ action, service, event, set, cleared, refusal, badAsset, log }) => {
  it("points the shot at the asset as the session's user, records it once and revalidates the episode pages", async () => {
    const result = await action({ shotId: SHOT, assetId: ASSET.toUpperCase(), userId: OTHER_USER } as Parameters<typeof action>[0]);
    expect(result).toEqual({ status: "ok", message: set });
    expect(service()).toHaveBeenCalledWith(USER, SHOT, ASSET);
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith(event, { userId: USER });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PAGES, "page");
  });

  it("records nothing for a no-op (it already pointed there: another tab, a double submit)", async () => {
    service().mockResolvedValue({ shot: shotRow(), changed: false });
    expect(await action({ shotId: SHOT, assetId: ASSET })).toEqual({ status: "ok", message: set });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PAGES, "page");
  });

  it("clears with null (or an empty field), recording nothing", async () => {
    expect(await action({ shotId: SHOT, assetId: null })).toEqual({ status: "ok", message: cleared });
    expect(await action({ shotId: SHOT, assetId: "" })).toEqual({ status: "ok", message: cleared });
    expect(service().mock.calls).toEqual([
      [USER, SHOT, null],
      [USER, SHOT, null],
    ]);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("never treats a missing asset as a clear, and validates ids", async () => {
    expect(await action({ shotId: SHOT } as Parameters<typeof action>[0])).toEqual({ status: "error", message: badAsset, retryable: false });
    expect(await action({ shotId: SHOT, assetId: "nope" })).toMatchObject({ message: badAsset });
    expect(await action({ shotId: "nope", assetId: ASSET })).toMatchObject({ message: "Shot not found." });
    expect(service()).not.toHaveBeenCalled();
  });

  it.each<MediaErrorCode>([refusal, "SHOT_NOT_FOUND", "NO_MEDIA_ACCESS", "MEDIA_UNAVAILABLE"])(
    "shows %s, records nothing and doesn't revalidate",
    async (code) => {
      service().mockRejectedValue(new MediaError(code));
      expect(await action({ shotId: SHOT, assetId: ASSET })).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES[code], retryable: false });
      expect(mocks.track).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("logs an unexpected error, shows the generic save message and refuses signed-out requests", async () => {
    service().mockRejectedValueOnce(new Error("pg: deadlock"));
    expect(await action({ shotId: SHOT, assetId: ASSET })).toEqual({ status: "error", message: MEDIA_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(mocks.logger.error).toHaveBeenCalledWith(log, expect.anything());
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await action({ shotId: SHOT, assetId: ASSET })).toMatchObject({ message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED });
  });
});

describe("cancelMediaJobAction for a shot's job", () => {
  it("cancels a keyframe or clip job by its id only (the service decides whether it was sent)", async () => {
    mocks.service.cancelJob.mockResolvedValue(outcome({ kind: "video_clip", status: "cancelled" }));
    expect(await cancelMediaJobAction({ jobId: JOB })).toMatchObject({ status: "ok" });
    expect(mocks.service.cancelJob).toHaveBeenCalledWith(USER, JOB);
    mocks.service.cancelJob.mockRejectedValue(new MediaError("NOT_CANCELLABLE"));
    expect(await cancelMediaJobAction({ jobId: JOB })).toEqual({
      status: "error",
      message: MEDIA_ERROR_MESSAGES.NOT_CANCELLABLE,
      retryable: false,
    });
  });
});

describe("refreshMediaAction", () => {
  it("does nothing for a signed-out request: no read, no limiter, no worker", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await refreshMediaAction()).toEqual({ kicked: false });
    expect(mocks.hasActiveMediaJob).not.toHaveBeenCalled();
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("doesn't kick (or read anything) while media is off: like the cron tick, queued jobs wait until it is back on", async () => {
    mocks.getMediaConfig.mockReturnValue({ enabled: false, reason: "disabled" });
    expect(await refreshMediaAction()).toEqual({ kicked: false });
    expect(mocks.hasActiveMediaJob).not.toHaveBeenCalled();
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("doesn't kick (or use up the limit) when the user has nothing the worker works on", async () => {
    mocks.hasActiveMediaJob.mockResolvedValue(false);
    expect(await refreshMediaAction()).toEqual({ kicked: false });
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("kicks one worker run after the response for a user with a running job, counted per user", async () => {
    let now = 2_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    expect(await refreshMediaAction()).toEqual({ kicked: true });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith("mediaRefreshKicks", `u:${USER}`);
    expect(mocks.after).toHaveBeenCalledTimes(1);

    now += 1_000;
    await scheduled()[0]();
    expect(mocks.runMediaWorker).toHaveBeenCalledTimes(1);
    const [deps, options] = mocks.runMediaWorker.mock.calls[0];
    expect(deps).toEqual({ deps: true });
    expect(options.workerId).toMatch(/^action-[0-9a-f-]{36}$/);
    expect(options.budgetMs).toBe(MEDIA_TIMINGS.workerBudgetMs - 1_000);
    expect(options.deadlineMs).toBe(MEDIA_TIMINGS.workerDeadlineMs - 1_000);
    // It changes nothing itself: no service call, no revalidation, no analytics.
    for (const method of Object.values(mocks.service)) expect(method).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("doesn't kick once the user's kicks for the window are used up", async () => {
    mocks.consumeRateLimit.mockResolvedValue(false);
    expect(await refreshMediaAction()).toEqual({ kicked: false });
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("never throws: a failed read is logged and nothing is kicked", async () => {
    mocks.hasActiveMediaJob.mockRejectedValue(new Error("permission denied for table media_jobs"));
    await expect(refreshMediaAction()).resolves.toEqual({ kicked: false });
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.logger.error).toHaveBeenCalledWith("media.refresh_action_failed", expect.objectContaining({ userId: USER }));
  });

  it("never throws from the kick (outside a request scope, or a failing worker)", async () => {
    mocks.after.mockImplementationOnce(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    expect(await refreshMediaAction()).toEqual({ kicked: true });
    expect(mocks.logger.error).toHaveBeenCalledWith("media.worker_kick_failed", expect.objectContaining({ userId: USER, source: "refresh" }));

    mocks.runMediaWorker.mockRejectedValue(new Error("boom"));
    await refreshMediaAction();
    await expect(scheduled()[1]()).resolves.toBeUndefined();
  });
});

describe("location reference actions (R-15 phase 3)", () => {
  const LOCATION = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
  const location = (extra: Record<string, unknown> = {}) => ({ id: LOCATION, user_id: USER, story_id: STORY, name: "Harbor office", approved_asset_id: null, revision: 2, ...extra });

  it("starts a location reference as the session's user with the shown revision; a new start is recorded and kicks the worker", async () => {
    mocks.service.startJob.mockResolvedValue({ jobId: REQUEST, kind: "location_reference", status: "queued", creditsCharged: 10, replayed: false });
    const result = await startLocationReferenceAction({ requestId: REQUEST, locationId: LOCATION.toUpperCase(), shownRevision: 2 });
    expect(result).toEqual({ status: "ok", message: "Generating the reference image. It appears here when it's ready." });
    expect(mocks.service.startJob).toHaveBeenCalledWith(USER, { kind: "location_reference", subjectId: LOCATION, requestId: REQUEST, shownRevision: 2 });
    expect(mocks.track).toHaveBeenCalledWith("media_job_started", { userId: USER, properties: { kind: "location_reference" } });
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });

  it("records no analytics for a refusal that started nothing (a stale page, no description)", async () => {
    for (const code of ["LOCATION_CHANGED", "DESCRIPTION_REQUIRED", "LOCATION_NOT_FOUND"] as const) {
      mocks.service.startJob.mockRejectedValueOnce(new MediaError(code));
      expect(await startLocationReferenceAction({ requestId: REQUEST, locationId: LOCATION, shownRevision: 2 })).toEqual({
        status: "error",
        message: MEDIA_ERROR_MESSAGES[code],
        retryable: false,
      });
    }
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("refuses bad ids and revisions without calling the service", async () => {
    expect((await startLocationReferenceAction({ requestId: REQUEST, locationId: "nope", shownRevision: 2 })).status).toBe("error");
    expect((await startLocationReferenceAction({ requestId: REQUEST, locationId: LOCATION, shownRevision: 0 })).status).toBe("error");
    expect(mocks.service.startJob).not.toHaveBeenCalled();
  });

  it("approves (recorded once, only when it changed) and clears, revalidating the story page", async () => {
    mocks.service.approveLocationReference.mockResolvedValueOnce({ location: location({ approved_asset_id: ASSET }), changed: true });
    expect(await approveLocationReferenceAction({ locationId: LOCATION, assetId: ASSET })).toEqual({
      status: "ok",
      message: "Approved as the reference of Harbor office.",
    });
    expect(mocks.service.approveLocationReference).toHaveBeenCalledWith(USER, LOCATION, ASSET);
    expect(mocks.track).toHaveBeenCalledWith("media_location_reference_approved", { userId: USER });
    mocks.service.approveLocationReference.mockResolvedValueOnce({ location: location({ approved_asset_id: ASSET }), changed: false });
    await approveLocationReferenceAction({ locationId: LOCATION, assetId: ASSET });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);

    mocks.service.clearLocationReference.mockResolvedValueOnce(location());
    expect(await clearLocationReferenceAction({ locationId: LOCATION })).toEqual({ status: "ok", message: "Harbor office has no approved reference now." });
    expect(mocks.service.clearLocationReference).toHaveBeenCalledWith(USER, LOCATION);
  });

  it("refuses signed-out requests", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect(await approveLocationReferenceAction({ locationId: LOCATION, assetId: ASSET })).toEqual({
      status: "error",
      message: MEDIA_ERROR_MESSAGES.UNAUTHORIZED,
      retryable: false,
    });
    expect(mocks.service.approveLocationReference).not.toHaveBeenCalled();
  });
});
