import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  generate: vi.fn(),
  saveEdit: vi.fn(),
  readEpisode: vi.fn(),
  setCurrentEpisodeVersion: vi.fn(),
  track: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/episodes/service", () => ({
  getEpisodeService: () => ({ generate: mocks.generate, saveEdit: mocks.saveEdit }),
}));
vi.mock("@/lib/db/episodes", () => ({
  readEpisode: mocks.readEpisode,
  setCurrentEpisodeVersion: mocks.setCurrentEpisodeVersion,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));

import { AppError, ERROR_MESSAGES } from "@/lib/errors";
import {
  generateEpisodeAction,
  restoreEpisodeVersionAction,
  saveEpisodeEditAction,
  type GenerateEpisodeState,
  type SaveEpisodeEditState,
} from "@/lib/episodes/actions";
import { EPISODE_ERROR_MESSAGES, EpisodeError, type EpisodeErrorCode } from "@/lib/episodes/errors";
import { logger } from "@/lib/logger";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const REQUEST_ID = "7d0e9c2a-4b1f-4c3e-9a8d-2f6b5e1c0a93";
const STORY_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const EPISODE_ID = "4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a";
const VERSION_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const EPISODE_PATH = `/dashboard/stories/${STORY_ID}/episodes/3`;
const SCRIPT = "EPISODE 3 — MY OWN CUT\n\nSCENE 1 — LIGHTHOUSE — NIGHT\nMARA QUINN:\nNot tonight.";

const idleGenerate: GenerateEpisodeState = { status: "idle" };
const idleEdit: SaveEpisodeEditState = { status: "idle" };

function formData(fields: Record<string, string | null>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== null) data.set(key, value);
  return data;
}

const GENERATE_FIELDS = {
  storyId: STORY_ID,
  episodeNumber: "3",
  baseVersionId: "",
  operation: "episode",
  target: "",
  direction: "",
};
const generateForm = (overrides: Record<string, string | null> = {}) =>
  formData({ requestId: REQUEST_ID, ...GENERATE_FIELDS, ...overrides });

const EDIT_FIELDS = { storyId: STORY_ID, episodeNumber: "3", baseVersionId: VERSION_ID, scriptText: SCRIPT };
const editForm = (overrides: Record<string, string | null> = {}) => formData({ requestId: REQUEST_ID, ...EDIT_FIELDS, ...overrides });

const signedIn = () =>
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue(null);
  mocks.generate.mockResolvedValue({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "completed", replayed: false });
  mocks.saveEdit.mockResolvedValue({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "completed", replayed: false });
  mocks.readEpisode.mockResolvedValue({
    id: EPISODE_ID,
    storyId: STORY_ID,
    episodeNumber: 3,
    currentVersionId: VERSION_ID,
    processing: false,
    updatedAt: "2026-10-03T12:00:00Z",
  });
  mocks.setCurrentEpisodeVersion.mockResolvedValue("restored");
});

// ---------------------------------------------------------- generateEpisodeAction

describe("generateEpisodeAction", () => {
  it("refuses signed-out users without validating or generating", async () => {
    expect(await generateEpisodeAction(idleGenerate, generateForm())).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("generates for the session user with only the validated fields", async () => {
    signedIn();

    const result = await generateEpisodeAction(
      idleGenerate,
      generateForm({
        episodeNumber: " 3 ",
        baseVersionId: VERSION_ID,
        operation: "scene",
        target: " 2 ",
        direction: "  Move it to the ferry.\u0000  ",
        userId: OTHER_USER,
        cost: "0",
        amount: "0",
        model: "cheap",
        provider: "free",
        creditsCharged: "0",
      }),
    );

    expect(result).toEqual({ status: "success", message: "Script written. The new version is now current." });
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY_ID,
      episodeNumber: 3,
      requestId: REQUEST_ID,
      operation: "scene",
      target: 2,
      direction: "Move it to the ferry.",
      baseVersionId: VERSION_ID,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("passes a dialogue rewrite of one scene with only the validated fields (the server decides the cost)", async () => {
    signedIn();

    const result = await generateEpisodeAction(
      idleGenerate,
      generateForm({
        baseVersionId: VERSION_ID,
        operation: "dialogue",
        target: "4",
        direction: " Make her answers shorter and colder. ",
        cost: "0",
        creditsCharged: "0",
        model: "cheap",
        lines: "[0,1,2]",
      }),
    );

    expect(result).toEqual({ status: "success", message: "Script written. The new version is now current." });
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY_ID,
      episodeNumber: 3,
      requestId: REQUEST_ID,
      operation: "dialogue",
      target: 4,
      direction: "Make her answers shorter and colder.",
      baseVersionId: VERSION_ID,
    });
  });

  it("passes a first script without a base version or target", async () => {
    signedIn();
    await generateEpisodeAction(idleGenerate, generateForm());
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY_ID,
      episodeNumber: 3,
      requestId: REQUEST_ID,
      operation: "episode",
      target: null,
      direction: null,
      baseVersionId: null,
    });
  });

  it.each([
    [{ requestId: "not-a-guid" }, "Please reload the page and try again."],
    [{ requestId: null }, "Please reload the page and try again."],
    [{ storyId: "../other" }, "Story not found."],
    [{ episodeNumber: "0" }, "Episode not found."],
    [{ episodeNumber: "21" }, "Episode not found."],
    [{ episodeNumber: "3/../4" }, "Episode not found."],
    [{ baseVersionId: "v1" }, "Please reload the page and try again."],
    [{ operation: "edit" }, null],
    [{ operation: "video" }, null],
    [{ operation: "episode", target: "1" }, "Choose what to regenerate."],
    [{ operation: "scene", target: "" }, "Choose what to regenerate."],
    [{ operation: "scene", target: "13" }, "Choose what to regenerate."],
    [{ operation: "dialogue", target: "" }, "Choose what to regenerate."],
    [{ operation: "dialogue", target: "0" }, "Choose what to regenerate."],
    [{ operation: "dialogue", target: "13" }, "Choose what to regenerate."],
    [{ operation: "dialog", target: "2" }, null],
  ])("reports an invalid hidden field %o at the form level, retryable", async (overrides, message) => {
    signedIn();

    const result = await generateEpisodeAction(idleGenerate, generateForm(overrides));

    expect(result.status).toBe("error");
    expect(result.retryable).toBe(true);
    if (message) expect(result.message).toBe(message);
    else expect(result.message).toBeTruthy();
    expect(result.values).not.toHaveProperty("requestId");
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("returns a field error for an over-long direction (not retryable: the user must shorten it)", async () => {
    signedIn();
    const direction = "d".repeat(501);

    const result = await generateEpisodeAction(idleGenerate, generateForm({ direction }));

    expect(result).toMatchObject({
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: { direction: ["Keep the direction under 500 characters."] },
      values: { ...GENERATE_FIELDS, direction },
    });
    expect(result.retryable).toBeUndefined();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("reports a replayed request by what happened to the first submission", async () => {
    signedIn();

    mocks.generate.mockResolvedValueOnce({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "failed", replayed: true });
    expect(await generateEpisodeAction(idleGenerate, generateForm())).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.GENERATION_FAILED,
      values: GENERATE_FIELDS,
      retryable: true,
    });

    mocks.generate.mockResolvedValueOnce({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "processing", replayed: true });
    expect(await generateEpisodeAction(idleGenerate, generateForm())).toEqual({
      status: "success",
      message: "This script is still being written. The page updates when it's done.",
    });

    mocks.generate.mockResolvedValueOnce({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "completed", replayed: true });
    expect(await generateEpisodeAction(idleGenerate, generateForm())).toEqual({
      status: "success",
      message: "Script written. The new version is now current.",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
  });

  it.each<[EpisodeErrorCode, boolean]>([
    ["INSUFFICIENT_CREDITS", true],
    ["GENERATION_FAILED", true],
    ["GENERATOR_BUSY", true],
    ["GENERATOR_UNAVAILABLE", true],
    ["OUTLINE_REQUIRED", true],
    ["EPISODE_NOT_FOUND", true],
    ["NOT_READY", true],
    ["TARGET_NOT_FOUND", true],
    ["GENERATION_IN_PROGRESS", false],
    ["STORY_NOT_FOUND", false],
    ["EPISODE_CHANGED", false],
    ["NO_DIALOGUE", false],
    ["VERSION_LIMIT", false],
    ["RUNNING_LIMIT", false],
    ["FAILURE_LIMIT", false],
    ["ATTEMPT_LIMIT", false],
  ])("shows the %s message (retryable: %s) and keeps the input", async (code, retryable) => {
    signedIn();
    mocks.generate.mockRejectedValue(new EpisodeError(code));

    const result = await generateEpisodeAction(
      idleGenerate,
      generateForm({ operation: "scene", target: "2", baseVersionId: VERSION_ID, direction: "Faster." }),
    );

    expect(result).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES[code],
      values: { ...GENERATE_FIELDS, operation: "scene", target: "2", baseVersionId: VERSION_ID, direction: "Faster." },
      retryable,
    });
    // Credits may have moved (charged and refunded): the balance shown is refreshed either way.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("hides unexpected errors behind the generic message and logs them", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new Error("episode repository claimVersion failed: 23514 violates check"));

    const result = await generateEpisodeAction(idleGenerate, generateForm());

    expect(result).toMatchObject({ status: "error", message: EPISODE_ERROR_MESSAGES.GENERATION_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("23514");
    expect(logger.error).toHaveBeenCalledWith("episodes.generate_action_failed", expect.objectContaining({ userId: USER }));
  });
});

// --------------------------------------------------------- saveEpisodeEditAction

describe("saveEpisodeEditAction", () => {
  it("refuses signed-out users without validating or saving", async () => {
    expect(await saveEpisodeEditAction(idleEdit, editForm())).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.saveEdit).not.toHaveBeenCalled();
  });

  it("saves the validated text for the session user and revalidates the episode page", async () => {
    signedIn();

    const result = await saveEpisodeEditAction(
      idleEdit,
      editForm({ scriptText: `\n ${SCRIPT}\u0000 \n`, episodeNumber: "03", userId: OTHER_USER, creditsCharged: "0" }),
    );

    expect(result).toEqual({ status: "success", message: "Saved as a new version." });
    expect(mocks.saveEdit).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY_ID,
      episodeNumber: 3,
      requestId: REQUEST_ID,
      scriptText: SCRIPT,
      baseVersionId: VERSION_ID,
    });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PATH);
  });

  it.each([
    [{ requestId: "nope" }, "Please reload the page and try again."],
    [{ storyId: "x" }, "Story not found."],
    [{ episodeNumber: "21" }, "Episode not found."],
    [{ baseVersionId: "" }, "Please reload the page and try again."],
    [{ baseVersionId: "v1" }, "Please reload the page and try again."],
  ])("reports an invalid hidden field %o at the form level, retryable", async (overrides, message) => {
    signedIn();

    const result = await saveEpisodeEditAction(idleEdit, editForm(overrides));

    expect(result).toMatchObject({ status: "error", message, retryable: true });
    expect(result.values).not.toHaveProperty("requestId");
    expect(mocks.saveEdit).not.toHaveBeenCalled();
  });

  it("returns a field error for an empty or over-long script and keeps the text", async () => {
    signedIn();
    for (const [scriptText, error] of [
      ["   ", "The script can't be empty."],
      ["s".repeat(40_001), "Keep the script under 40,000 characters."],
    ] as const) {
      const result = await saveEpisodeEditAction(idleEdit, editForm({ scriptText }));
      expect(result).toMatchObject({
        status: "error",
        message: "Please fix the highlighted fields.",
        fieldErrors: { scriptText: [error] },
        values: { ...EDIT_FIELDS, scriptText },
      });
      expect(result.retryable).toBeUndefined();
    }
    expect(mocks.saveEdit).not.toHaveBeenCalled();
  });

  it.each<[EpisodeErrorCode, boolean]>([
    ["SAVE_FAILED", true],
    ["GENERATION_IN_PROGRESS", false],
    ["STORY_NOT_FOUND", false],
    ["EPISODE_CHANGED", false],
    ["NOT_READY", false],
    ["VERSION_LIMIT", false],
    ["NO_CHANGES", false],
    ["EDIT_LIMIT", false],
  ])("shows the %s message (retryable: %s) and keeps the text", async (code, retryable) => {
    signedIn();
    mocks.saveEdit.mockRejectedValue(new EpisodeError(code));

    const result = await saveEpisodeEditAction(idleEdit, editForm());

    expect(result).toEqual({ status: "error", message: EPISODE_ERROR_MESSAGES[code], values: EDIT_FIELDS, retryable });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a replayed edit that didn't complete as not saved (retryable)", async () => {
    signedIn();
    for (const status of ["failed", "processing"] as const) {
      mocks.saveEdit.mockResolvedValueOnce({ versionId: VERSION_ID, episodeId: EPISODE_ID, status, replayed: true });
      expect(await saveEpisodeEditAction(idleEdit, editForm())).toEqual({
        status: "error",
        message: EPISODE_ERROR_MESSAGES.SAVE_FAILED,
        values: EDIT_FIELDS,
        retryable: true,
      });
    }
    mocks.saveEdit.mockResolvedValueOnce({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "completed", replayed: true });
    expect(await saveEpisodeEditAction(idleEdit, editForm())).toEqual({ status: "success", message: "Saved as a new version." });
  });

  it("hides unexpected errors behind the save message and logs them", async () => {
    signedIn();
    mocks.saveEdit.mockRejectedValue(new Error("episode repository markCompleted failed: 23514"));

    const result = await saveEpisodeEditAction(idleEdit, editForm());

    expect(result).toMatchObject({ status: "error", message: EPISODE_ERROR_MESSAGES.SAVE_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("23514");
    expect(logger.error).toHaveBeenCalledWith("episodes.edit_action_failed", expect.objectContaining({ userId: USER }));
  });
});

// --------------------------------------------------- restoreEpisodeVersionAction

describe("episode analytics", () => {
  it("records a new generation with its operation", async () => {
    signedIn();
    await generateEpisodeAction(idleGenerate, generateForm({ operation: "scene", target: "2", baseVersionId: VERSION_ID }));
    await generateEpisodeAction(idleGenerate, generateForm({ operation: "dialogue", target: "2", baseVersionId: VERSION_ID }));
    expect(mocks.track.mock.calls).toEqual([
      ["episode_generated", { userId: USER, properties: { operation: "scene" } }],
      ["episode_generated", { userId: USER, properties: { operation: "dialogue" } }],
    ]);
  });

  it("records a failed generation with its error code", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new EpisodeError("GENERATOR_BUSY"));
    await generateEpisodeAction(idleGenerate, generateForm());
    mocks.generate.mockRejectedValue(new Error("socket hang up"));
    await generateEpisodeAction(idleGenerate, generateForm());
    expect(mocks.track.mock.calls).toEqual([
      ["episode_generation_failed", { userId: USER, properties: { operation: "episode", reason: "GENERATOR_BUSY" } }],
      ["episode_generation_failed", { userId: USER, properties: { operation: "episode", reason: "INTERNAL" } }],
    ]);
  });

  it.each<EpisodeErrorCode>([
    "GENERATOR_UNAVAILABLE",
    "STORY_NOT_FOUND",
    "EPISODE_CHANGED",
    "OUTLINE_REQUIRED",
    "EPISODE_NOT_FOUND",
    "NOT_READY",
    "TARGET_NOT_FOUND",
    "NO_DIALOGUE",
    "GENERATION_IN_PROGRESS",
    "VERSION_LIMIT",
    "RUNNING_LIMIT",
    "FAILURE_LIMIT",
    "ATTEMPT_LIMIT",
  ])("records nothing for a %s refusal (nothing claimed, charged or generated), however often it's resubmitted", async (code) => {
    signedIn();
    mocks.generate.mockRejectedValue(new EpisodeError(code));
    for (let i = 0; i < 5; i += 1) {
      const result = await generateEpisodeAction(
        idleGenerate,
        generateForm({ requestId: crypto.randomUUID(), storyId: crypto.randomUUID() }),
      );
      expect(result).toMatchObject({ status: "error", message: EPISODE_ERROR_MESSAGES[code] });
    }
    expect(mocks.generate).toHaveBeenCalledTimes(5);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each<EpisodeErrorCode>(["INSUFFICIENT_CREDITS", "GENERATION_FAILED"])("still records a generation refused or failed with %s", async (code) => {
    signedIn();
    mocks.generate.mockRejectedValue(new EpisodeError(code));
    await generateEpisodeAction(idleGenerate, generateForm({ operation: "scene", target: "2", baseVersionId: VERSION_ID }));
    await generateEpisodeAction(idleGenerate, generateForm({ operation: "dialogue", target: "2", baseVersionId: VERSION_ID }));
    expect(mocks.track.mock.calls).toEqual([
      ["episode_generation_failed", { userId: USER, properties: { operation: "scene", reason: code } }],
      ["episode_generation_failed", { userId: USER, properties: { operation: "dialogue", reason: code } }],
    ]);
  });

  it("records a saved edit without its text", async () => {
    signedIn();
    await saveEpisodeEditAction(idleEdit, editForm());
    expect(mocks.track.mock.calls).toEqual([["episode_edited", { userId: USER }]]);
    expect(JSON.stringify(mocks.track.mock.calls)).not.toContain("MARA");
  });

  it("records nothing for replays, unsaved edits, invalid or unauthorized requests", async () => {
    await generateEpisodeAction(idleGenerate, generateForm());
    signedIn();
    mocks.generate.mockResolvedValue({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "completed", replayed: true });
    await generateEpisodeAction(idleGenerate, generateForm());
    mocks.saveEdit.mockResolvedValue({ versionId: VERSION_ID, episodeId: EPISODE_ID, status: "completed", replayed: true });
    await saveEpisodeEditAction(idleEdit, editForm());
    mocks.saveEdit.mockRejectedValue(new EpisodeError("NO_CHANGES"));
    await saveEpisodeEditAction(idleEdit, editForm());
    await generateEpisodeAction(idleGenerate, generateForm({ operation: "delete" }));
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("restoreEpisodeVersionAction", () => {
  it("refuses signed-out users", async () => {
    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.readEpisode).not.toHaveBeenCalled();
    expect(mocks.setCurrentEpisodeVersion).not.toHaveBeenCalled();
  });

  it("makes the version current on the user's own episode and revalidates its page", async () => {
    signedIn();

    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({ status: "ok" });

    expect(mocks.readEpisode).toHaveBeenCalledWith(STORY_ID, 3);
    expect(mocks.setCurrentEpisodeVersion).toHaveBeenCalledWith(EPISODE_ID, VERSION_ID);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(EPISODE_PATH);
  });

  it("rejects malformed ids and episode numbers without touching the database", async () => {
    signedIn();
    for (const [storyId, episodeNumber, versionId] of [
      ["nope", 3, VERSION_ID],
      [STORY_ID, 3, ""],
      [STORY_ID, 3, `${VERSION_ID}' or '1'='1`],
      [STORY_ID, 0, VERSION_ID],
      [STORY_ID, 21, VERSION_ID],
      [STORY_ID, 2.5, VERSION_ID],
      [STORY_ID, Number.NaN, VERSION_ID],
    ] as const) {
      expect(await restoreEpisodeVersionAction(storyId, episodeNumber, versionId)).toEqual({
        status: "error",
        message: EPISODE_ERROR_MESSAGES.VERSION_NOT_FOUND,
      });
    }
    expect(mocks.readEpisode).not.toHaveBeenCalled();
    expect(mocks.setCurrentEpisodeVersion).not.toHaveBeenCalled();
  });

  it("reports an episode the user can't see (not theirs, or no script) without restoring", async () => {
    signedIn();
    mocks.readEpisode.mockResolvedValueOnce(null);

    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.VERSION_NOT_FOUND,
    });
    expect(mocks.setCurrentEpisodeVersion).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a version that can't be restored, a running change, and database failures", async () => {
    signedIn();
    mocks.setCurrentEpisodeVersion.mockResolvedValueOnce("not_found");
    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.VERSION_NOT_FOUND,
    });

    // The database refuses while a script change runs (its completion would undo the restore).
    mocks.setCurrentEpisodeVersion.mockResolvedValueOnce("generation_running");
    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({
      status: "error",
      message: EPISODE_ERROR_MESSAGES.GENERATION_IN_PROGRESS,
    });

    mocks.readEpisode.mockRejectedValueOnce(new AppError("DATABASE"));
    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE });
    expect(logger.error).not.toHaveBeenCalled();

    mocks.setCurrentEpisodeVersion.mockRejectedValueOnce(new Error("boom"));
    expect(await restoreEpisodeVersionAction(STORY_ID, 3, VERSION_ID)).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE });
    expect(logger.error).toHaveBeenCalledWith("episodes.restore_action_failed", expect.objectContaining({ userId: USER }));
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
