import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/visual-bible/actions.ts: session → Zod → (free location edits: the
 * daily edit limit) → the visual-bible service → analytics (paid runs only;
 * never for a replay or a refusal that started nothing) → revalidatePath of
 * the story page. The browser sends only ids, its request id, the story
 * version (or script version, or location revision) the page showed, a
 * bible name, a direction and a location's own text.
 */

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  generate: vi.fn(),
  extractLocations: vi.fn(),
  createLocation: vi.fn(),
  updateLocation: vi.fn(),
  moveScene: vi.fn(),
  mergeLocations: vi.fn(),
  removeLocation: vi.fn(),
  consumeRateLimit: vi.fn(),
  track: vi.fn(),
  revalidatePath: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/visual-bible/service", () => ({
  getVisualBibleService: () => ({
    generate: mocks.generate,
    extractLocations: mocks.extractLocations,
    createLocation: mocks.createLocation,
    updateLocation: mocks.updateLocation,
    moveScene: mocks.moveScene,
    mergeLocations: mocks.mergeLocations,
    removeLocation: mocks.removeLocation,
  }),
}));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  userSubject: (userId: string) => `user:${userId}`,
}));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { VISUAL_BIBLE_LIMITS, VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import {
  createLocationAction,
  draftCastLooksAction,
  extractLocationsAction,
  mergeLocationsAction,
  moveSceneAction,
  redraftCharacterLookAction,
  removeLocationAction,
  updateLocationAction,
} from "@/lib/visual-bible/actions";
import {
  VISUAL_BIBLE_ERROR_MESSAGES,
  VisualBibleError,
  locationErrorMessage,
  type VisualBibleErrorCode,
} from "@/lib/visual-bible/errors";
import type { DraftLooksOutcome, ExtractLocationsOutcome } from "@/lib/visual-bible/service";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const VERSION = "6d4b2c3e-8f9a-4b0c-9d2e-3f4a5b6c7d8e";
const REQUEST = "7e5c3d4f-9a0b-4c1d-8e3f-4a5b6c7d8e9f";
const RUN = "8f6d4e5a-0b1c-4d2e-9f4a-5b6c7d8e9f0a";

const castInput = (overrides: Record<string, unknown> = {}) =>
  ({ requestId: REQUEST, storyId: STORY, baseStoryVersionId: VERSION, ...overrides }) as Parameters<typeof draftCastLooksAction>[0];
const lookInput = (overrides: Record<string, unknown> = {}) =>
  ({ ...castInput(), characterName: "Mara Quinn", direction: "", ...overrides }) as Parameters<typeof redraftCharacterLookAction>[0];

const completed = (overrides: Partial<DraftLooksOutcome> = {}): DraftLooksOutcome => ({
  runId: RUN,
  storyId: STORY,
  kind: "cast_looks",
  status: "completed",
  replayed: false,
  skippedCount: 0,
  ...overrides,
});

/** Codes the service refuses with before anything is claimed or charged (no analytics row). */
const PRE_CLAIM: VisualBibleErrorCode[] = [
  "GENERATOR_UNAVAILABLE",
  "MEDIA_UNAVAILABLE",
  "NO_MEDIA_ACCESS",
  "STORY_NOT_FOUND",
  "STORY_CHANGED",
  "NOT_READY",
  "CHARACTER_NOT_IN_STORY",
  "CHARACTER_SKIPPED_MINOR",
  "GENERATION_IN_PROGRESS",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
  "NO_SCRIPTS",
  "NOTHING_TO_EXTRACT",
  "LOCATION_LIMIT",
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });
  mocks.generate.mockResolvedValue(completed());
  mocks.track.mockResolvedValue(undefined);
  mocks.extractLocations.mockResolvedValue(extracted());
  for (const edit of [mocks.createLocation, mocks.updateLocation, mocks.moveScene, mocks.mergeLocations, mocks.removeLocation]) {
    edit.mockResolvedValue({ changed: true });
  }
  mocks.consumeRateLimit.mockResolvedValue(true);
});

const extracted = (overrides: Partial<ExtractLocationsOutcome> = {}): ExtractLocationsOutcome => ({
  runId: RUN,
  storyId: STORY,
  status: "completed",
  replayed: false,
  summary: { newLocations: 2, mappedScenes: 6, unplacedScenes: 0, keptScenes: 1 },
  ...overrides,
});

describe("draftCastLooksAction", () => {
  it("runs a whole-cast draft for the session's user, records it and refreshes the story page", async () => {
    const result = await draftCastLooksAction(castInput());

    expect(result).toEqual({ status: "ok", outcome: "drafted", replayed: false });
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY,
      requestId: REQUEST,
      kind: "cast_looks",
      characterName: null,
      direction: null,
      baseStoryVersionId: VERSION,
    });
    expect(mocks.track).toHaveBeenCalledWith("visual_bible_generated", { userId: USER, properties: { operation: "cast_looks" } });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
  });

  it("says when the draft left characters out (the story makes them minors)", async () => {
    mocks.generate.mockResolvedValueOnce(completed({ skippedCount: 2 }));
    await expect(draftCastLooksAction(castInput())).resolves.toEqual({ status: "ok", outcome: "skipped", replayed: false });
  });

  it("refuses without a session, before validating or calling the service", async () => {
    mocks.getAuthContext.mockResolvedValueOnce(null);

    await expect(draftCastLooksAction(castInput())).resolves.toEqual({
      status: "error",
      code: "UNAUTHORIZED",
      message: VISUAL_BIBLE_ERROR_MESSAGES.UNAUTHORIZED,
      retryable: false,
    });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each([
    ["requestId", "not-a-uuid"],
    ["storyId", "story"],
    ["baseStoryVersionId", ""],
    ["baseStoryVersionId", undefined],
  ])("refuses an invalid %s (%s) with the schema's message, never reaching the service", async (field, value) => {
    const result = await draftCastLooksAction(castInput({ [field]: value }));

    expect(result).toMatchObject({ status: "error", code: "INVALID_INPUT", retryable: false });
    expect(result.status === "error" && result.message).toBeTruthy();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("lower-cases ids and ignores anything else the browser sends (a cost, a model, a user id)", async () => {
    await draftCastLooksAction(
      castInput({ storyId: STORY.toUpperCase(), amount: 1, model: "cheap", userId: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" }),
    );
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ storyId: STORY, userId: USER }));
    const [request] = mocks.generate.mock.calls[0];
    expect(Object.keys(request).sort()).toEqual(
      ["baseStoryVersionId", "characterName", "direction", "kind", "requestId", "storyId", "userId"].sort(),
    );
  });
});

describe("redraftCharacterLookAction", () => {
  it("redrafts one character with the trimmed direction (line endings normalized) and records it", async () => {
    mocks.generate.mockResolvedValueOnce(completed({ kind: "character_look" }));

    const result = await redraftCharacterLookAction(lookInput({ characterName: "  Mara Quinn ", direction: "  Older.\r\nMore weathered.  " }));

    expect(result).toEqual({ status: "ok", outcome: "drafted", replayed: false });
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY,
      requestId: REQUEST,
      kind: "character_look",
      characterName: "Mara Quinn",
      direction: "Older.\nMore weathered.",
      baseStoryVersionId: VERSION,
    });
    expect(mocks.track).toHaveBeenCalledWith("visual_bible_generated", { userId: USER, properties: { operation: "character_look" } });
  });

  it("treats an empty or missing direction as none", async () => {
    await redraftCharacterLookAction(lookInput({ direction: "   " }));
    await redraftCharacterLookAction(lookInput({ direction: undefined }));
    expect(mocks.generate.mock.calls.map(([request]) => request.direction)).toEqual([null, null]);
  });

  it("refuses a direction over the limit, and a name that is empty or too long", async () => {
    const tooLong = await redraftCharacterLookAction(lookInput({ direction: "x".repeat(VISUAL_BIBLE_LIMITS.directionMax + 1) }));
    expect(tooLong).toMatchObject({ status: "error", code: "INVALID_INPUT", message: expect.stringContaining("direction") });
    await expect(redraftCharacterLookAction(lookInput({ characterName: " " }))).resolves.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      redraftCharacterLookAction(lookInput({ characterName: "M".repeat(VISUAL_BIBLE_LIMITS.nameMax + 1) })),
    ).resolves.toMatchObject({ code: "INVALID_INPUT" });
    await expect(redraftCharacterLookAction(lookInput({ characterName: "\ud800" }))).resolves.toMatchObject({ code: "INVALID_INPUT" });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("accepts a direction of exactly the limit", async () => {
    await redraftCharacterLookAction(lookInput({ direction: "x".repeat(VISUAL_BIBLE_LIMITS.directionMax) }));
    expect(mocks.generate).toHaveBeenCalledTimes(1);
  });
});

describe("replays", () => {
  it("never records a replayed request again, and reports what happened to the first submission", async () => {
    mocks.generate.mockResolvedValueOnce(completed({ replayed: true, skippedCount: null }));
    await expect(draftCastLooksAction(castInput())).resolves.toEqual({ status: "ok", outcome: "drafted", replayed: true });

    mocks.generate.mockResolvedValueOnce(completed({ replayed: true, status: "processing", skippedCount: null }));
    await expect(draftCastLooksAction(castInput())).resolves.toEqual({
      status: "error",
      code: "GENERATION_IN_PROGRESS",
      message: VISUAL_BIBLE_ERROR_MESSAGES.GENERATION_IN_PROGRESS,
      retryable: false,
    });

    mocks.generate.mockResolvedValueOnce(completed({ replayed: true, status: "failed", skippedCount: null }));
    await expect(draftCastLooksAction(castInput())).resolves.toEqual({
      status: "error",
      code: "GENERATION_FAILED",
      message: VISUAL_BIBLE_ERROR_MESSAGES.GENERATION_FAILED,
      retryable: true,
    });

    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
  });
});

describe("refusals and failures", () => {
  it.each(PRE_CLAIM)("%s started nothing: no analytics row, the module's message", async (code) => {
    mocks.generate.mockRejectedValueOnce(new VisualBibleError(code));

    const result = await redraftCharacterLookAction(lookInput());

    expect(result).toMatchObject({ status: "error", code, message: VISUAL_BIBLE_ERROR_MESSAGES[code] });
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
  });

  it("offers a fresh retry only where one may help", async () => {
    const retryable = async (code: VisualBibleErrorCode) => {
      mocks.generate.mockRejectedValueOnce(new VisualBibleError(code));
      const result = await draftCastLooksAction(castInput());
      return result.status === "error" ? result.retryable : null;
    };
    for (const code of ["STORY_CHANGED", "STORY_NOT_FOUND", "NO_MEDIA_ACCESS", "MEDIA_UNAVAILABLE", "GENERATION_IN_PROGRESS", "RUNNING_LIMIT", "REFUSED"] as const) {
      expect(await retryable(code), code).toBe(false);
    }
    for (const code of ["GENERATOR_BUSY", "GENERATION_FAILED", "SAVE_FAILED", "GENERATOR_UNAVAILABLE", "INSUFFICIENT_CREDITS"] as const) {
      expect(await retryable(code), code).toBe(true);
    }
  });

  it.each(["INSUFFICIENT_CREDITS", "GENERATOR_BUSY", "GENERATION_FAILED", "REFUSED", "SAVE_FAILED"] as const)(
    "records %s as a failed draft with its code as the reason",
    async (code) => {
      mocks.generate.mockRejectedValueOnce(new VisualBibleError(code));

      await draftCastLooksAction(castInput());

      expect(mocks.track).toHaveBeenCalledWith("visual_bible_generation_failed", {
        userId: USER,
        properties: { operation: "cast_looks", reason: code },
      });
    },
  );

  it("maps an unexpected error to INTERNAL (logged, recorded), never its message", async () => {
    mocks.generate.mockRejectedValueOnce(new Error("database password in a message"));

    const result = await redraftCharacterLookAction(lookInput());

    expect(result).toEqual({
      status: "error",
      code: "INTERNAL",
      message: VISUAL_BIBLE_ERROR_MESSAGES.INTERNAL,
      retryable: true,
    });
    expect(JSON.stringify(result)).not.toContain("password");
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.action_failed", expect.objectContaining({ userId: USER }));
    expect(mocks.track).toHaveBeenCalledWith("visual_bible_generation_failed", {
      userId: USER,
      properties: { operation: "character_look", reason: "INTERNAL" },
    });
  });
});

// ------------------------------------------------------------- locations (phase 2)

const LOCATION = "9a7e5f6b-1c2d-4e3f-8a5b-6c7d8e9f0a1b";
const TARGET = "0b8f6a7c-2d3e-4f4a-9b6c-7d8e9f0a1b2c";
const EPISODE = "1c9a7b8d-3e4f-4a5b-8c7d-8e9f0a1b2c3d";
const SCRIPT = "2d0b8c9e-4f5a-4b6c-9d8e-9f0a1b2c3d4e";

describe("extractLocationsAction", () => {
  it("extracts for the session's user, records it with operation locations and refreshes the story page", async () => {
    const result = await extractLocationsAction(castInput());

    expect(result).toEqual({
      status: "ok",
      outcome: "extracted",
      replayed: false,
      summary: { newLocations: 2, mappedScenes: 6, unplacedScenes: 0, keptScenes: 1 },
    });
    expect(mocks.extractLocations).toHaveBeenCalledWith({ userId: USER, storyId: STORY, requestId: REQUEST, baseStoryVersionId: VERSION });
    expect(mocks.track).toHaveBeenCalledWith("visual_bible_generated", { userId: USER, properties: { operation: "locations" } });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
  });

  it("sends the service nothing but ids and the shown version (a cost, model or user id is ignored)", async () => {
    await extractLocationsAction(castInput({ storyId: STORY.toUpperCase(), amount: 1, model: "cheap", userId: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" }));
    const [request] = mocks.extractLocations.mock.calls[0];
    expect(request).toEqual({ userId: USER, storyId: STORY, requestId: REQUEST, baseStoryVersionId: VERSION });
  });

  it("refuses without a session or with an invalid id, never reaching the service", async () => {
    mocks.getAuthContext.mockResolvedValueOnce(null);
    await expect(extractLocationsAction(castInput())).resolves.toMatchObject({ code: "UNAUTHORIZED", retryable: false });
    await expect(extractLocationsAction(castInput({ baseStoryVersionId: undefined }))).resolves.toMatchObject({ code: "INVALID_INPUT" });
    expect(mocks.extractLocations).not.toHaveBeenCalled();
  });

  it("never records a replay, and reports what happened to the first submission in the locations' words", async () => {
    mocks.extractLocations.mockResolvedValueOnce(extracted({ replayed: true, summary: null }));
    await expect(extractLocationsAction(castInput())).resolves.toEqual({ status: "ok", outcome: "extracted", replayed: true, summary: null });

    mocks.extractLocations.mockResolvedValueOnce(extracted({ replayed: true, status: "failed", summary: null }));
    await expect(extractLocationsAction(castInput())).resolves.toEqual({
      status: "error",
      code: "GENERATION_FAILED",
      message: locationErrorMessage("GENERATION_FAILED"),
      retryable: true,
    });
    expect(locationErrorMessage("GENERATION_FAILED")).toContain("locations");
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each(PRE_CLAIM)("%s started nothing: no analytics row", async (code) => {
    mocks.extractLocations.mockRejectedValueOnce(new VisualBibleError(code));

    const result = await extractLocationsAction(castInput());

    expect(result).toMatchObject({ status: "error", code, message: locationErrorMessage(code) });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each(["INSUFFICIENT_CREDITS", "GENERATOR_BUSY", "GENERATION_FAILED", "REFUSED", "SAVE_FAILED"] as const)(
    "records %s as a failed extraction (operation locations)",
    async (code) => {
      mocks.extractLocations.mockRejectedValueOnce(new VisualBibleError(code));

      const result = await extractLocationsAction(castInput());

      expect(result).toMatchObject({ code, message: locationErrorMessage(code) });
      expect(mocks.track).toHaveBeenCalledWith("visual_bible_generation_failed", {
        userId: USER,
        properties: { operation: "locations", reason: code },
      });
    },
  );

  it("words the refusals that speak of looks for locations, and keeps the rest", () => {
    for (const code of ["GENERATOR_UNAVAILABLE", "NOT_READY", "GENERATION_FAILED", "REFUSED", "SAVE_FAILED", "INTERRUPTED", "INTERNAL"] as const) {
      expect(locationErrorMessage(code), code).not.toMatch(/look/i);
      expect(locationErrorMessage(code), code).toMatch(/location/i);
    }
    expect(locationErrorMessage("NOTHING_TO_EXTRACT")).toBe(VISUAL_BIBLE_ERROR_MESSAGES.NOTHING_TO_EXTRACT);
    expect(locationErrorMessage("GENERATION_IN_PROGRESS")).not.toMatch(/looks are/i);
  });

  it("offers no fresh retry for refusals a retry can't fix", async () => {
    for (const code of ["NO_SCRIPTS", "NOTHING_TO_EXTRACT", "LOCATION_LIMIT", "CHARACTER_SKIPPED_MINOR"] as const) {
      mocks.extractLocations.mockRejectedValueOnce(new VisualBibleError(code));
      const result = await extractLocationsAction(castInput());
      expect(result.status === "error" && result.retryable, code).toBe(false);
    }
  });
});

describe("free location edits", () => {
  const text = { name: "Harbor wall", description: "Wet granite.", dayNotes: "", nightNotes: "Sodium lamps." };

  it("adds a location for the session's user (trimmed, one line), rate-limited, no analytics", async () => {
    const result = await createLocationAction({ storyId: STORY, name: "  Harbor\n  wall ", description: " Wet granite.\r\nGulls. ", dayNotes: undefined, nightNotes: "" });

    expect(result).toEqual({ status: "ok", outcome: "location_created", changed: true });
    expect(mocks.createLocation).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY,
      name: "Harbor wall",
      description: "Wet granite.\nGulls.",
      dayNotes: "",
      nightNotes: "",
    });
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith("locationEdits", `user:${USER}`);
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
  });

  it("saves, moves, merges and removes with the session's user and the revision the page showed", async () => {
    await expect(updateLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: "3", ...text })).resolves.toEqual({
      status: "ok",
      outcome: "location_saved",
      changed: true,
    });
    expect(mocks.updateLocation).toHaveBeenCalledWith({ userId: USER, storyId: STORY, locationId: LOCATION, shownRevision: 3, ...text });

    await expect(
      moveSceneAction({ storyId: STORY, episodeId: EPISODE, episodeVersionId: SCRIPT, sceneNumber: 2, locationId: null }),
    ).resolves.toEqual({ status: "ok", outcome: "scene_moved", changed: true });
    expect(mocks.moveScene).toHaveBeenCalledWith({ userId: USER, storyId: STORY, episodeId: EPISODE, episodeVersionId: SCRIPT, sceneNumber: 2, locationId: null });

    await expect(mergeLocationsAction({ storyId: STORY, sourceId: LOCATION, sourceRevision: 1, targetId: TARGET })).resolves.toEqual({
      status: "ok",
      outcome: "locations_merged",
      changed: true,
    });
    expect(mocks.mergeLocations).toHaveBeenCalledWith({ userId: USER, storyId: STORY, sourceId: LOCATION, sourceRevision: 1, targetId: TARGET });

    await expect(removeLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: 2 })).resolves.toEqual({
      status: "ok",
      outcome: "location_removed",
      changed: true,
    });
    expect(mocks.removeLocation).toHaveBeenCalledWith({ userId: USER, storyId: STORY, locationId: LOCATION, shownRevision: 2 });
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(4);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("doesn't refresh the page for an edit that changed nothing", async () => {
    mocks.updateLocation.mockResolvedValueOnce({ changed: false });
    await expect(updateLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: 1, ...text })).resolves.toEqual({
      status: "ok",
      outcome: "location_saved",
      changed: false,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses at the daily edit limit before reaching the service", async () => {
    mocks.consumeRateLimit.mockResolvedValueOnce(false);

    const result = await createLocationAction({ storyId: STORY, ...text });

    expect(result).toEqual({ status: "error", code: "EDIT_LIMIT", message: VISUAL_BIBLE_ERROR_MESSAGES.EDIT_LIMIT, retryable: false });
    expect(mocks.createLocation).not.toHaveBeenCalled();
  });

  it("refuses without a session and invalid input before the limit or the service", async () => {
    mocks.getAuthContext.mockResolvedValueOnce(null);
    await expect(removeLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: 1 })).resolves.toMatchObject({ code: "UNAUTHORIZED" });

    const invalid = [
      createLocationAction({ storyId: STORY, ...text, name: "   " }),
      createLocationAction({ storyId: STORY, ...text, name: "\u200b" }),
      createLocationAction({ storyId: STORY, ...text, name: "N".repeat(VISUAL_BIBLE_LOCATION_LIMITS.nameMax + 1) }),
      createLocationAction({ storyId: STORY, ...text, description: "d".repeat(VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax + 1) }),
      createLocationAction({ storyId: STORY, ...text, nightNotes: "n".repeat(VISUAL_BIBLE_LOCATION_LIMITS.notesMax + 1) }),
      createLocationAction({ storyId: STORY, ...text, description: "\ud800" }),
      updateLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: 0, ...text }),
      updateLocationAction({ storyId: STORY, locationId: "nope", shownRevision: 1, ...text }),
      moveSceneAction({ storyId: STORY, episodeId: EPISODE, episodeVersionId: SCRIPT, sceneNumber: EPISODE_LIMITS.scenesMax + 1, locationId: null }),
      moveSceneAction({ storyId: STORY, episodeId: EPISODE, episodeVersionId: SCRIPT, sceneNumber: 1.5, locationId: LOCATION }),
      mergeLocationsAction({ storyId: STORY, sourceId: LOCATION, sourceRevision: 1, targetId: LOCATION.toUpperCase() }),
      removeLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: -1 }),
    ];
    for (const result of await Promise.all(invalid)) expect(result).toMatchObject({ status: "error", code: "INVALID_INPUT" });
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    for (const edit of [mocks.createLocation, mocks.updateLocation, mocks.moveScene, mocks.mergeLocations, mocks.removeLocation]) {
      expect(edit).not.toHaveBeenCalled();
    }
  });

  it("accepts text at its limits and drops NUL", async () => {
    await createLocationAction({
      storyId: STORY,
      name: "N".repeat(VISUAL_BIBLE_LOCATION_LIMITS.nameMax),
      description: "d".repeat(VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax) + "\u0000",
      dayNotes: "n".repeat(VISUAL_BIBLE_LOCATION_LIMITS.notesMax),
      nightNotes: "",
    });
    const [request] = mocks.createLocation.mock.calls[0];
    expect(request.description).toHaveLength(VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax);
  });

  it.each(["LOCATION_NAME_TAKEN", "LOCATION_CHANGED", "LOCATION_NOT_FOUND", "LOCATION_LIMIT", "SCRIPT_CHANGED", "SCENE_NOT_FOUND", "NO_MEDIA_ACCESS"] as const)(
    "answers the service's %s with its message (not retryable) and refreshes the stale page",
    async (code) => {
      mocks.updateLocation.mockRejectedValueOnce(new VisualBibleError(code));

      const result = await updateLocationAction({ storyId: STORY, locationId: LOCATION, shownRevision: 1, ...text });

      expect(result).toEqual({ status: "error", code, message: locationErrorMessage(code), retryable: false });
      expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY}`);
      expect(mocks.track).not.toHaveBeenCalled();
    },
  );

  it("maps an unexpected error to EDIT_FAILED (logged), never its message", async () => {
    mocks.moveScene.mockRejectedValueOnce(new Error("secret database detail"));

    const result = await moveSceneAction({ storyId: STORY, episodeId: EPISODE, episodeVersionId: SCRIPT, sceneNumber: 1, locationId: LOCATION });

    expect(result).toEqual({ status: "error", code: "EDIT_FAILED", message: VISUAL_BIBLE_ERROR_MESSAGES.EDIT_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.location_edit_failed", expect.objectContaining({ userId: USER, outcome: "scene_moved" }));
  });
});
