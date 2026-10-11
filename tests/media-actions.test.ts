import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The character reference server actions (lib/media/actions.ts): the user
 * comes from the session (never input), inputs are validated before the
 * service is called, media refusals show their own message and anything
 * else a generic one (logged, never leaked), the page is revalidated, a new
 * start kicks the worker after the response (never throwing into it), and
 * analytics skip replays and refusals that started nothing.
 */

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const CHARACTER = "6d4b2c3e-8f9a-4b0c-9d2e-3f4a5b6c7d8e";
const ASSET = "7e5c3d4f-9a0b-4c1d-8e3f-4a5b6c7d8e9f";
const JOB = "8f6d4e5a-0b1c-4d2e-9f4a-5b6c7d8e9fa0";
const REQUEST = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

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
    cancelJob: vi.fn(),
  },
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

import {
  approveReferenceAction,
  cancelMediaJobAction,
  clearReferenceAction,
  saveCharacterProfileAction,
  startCharacterReferenceAction,
  type SaveCharacterProfileState,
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
