import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/visual-bible/actions.ts: session → Zod → the visual-bible service →
 * analytics (never for a replay or a refusal that started nothing) →
 * revalidatePath of the story page. The browser sends only ids, its request
 * id, the story version the page showed, a bible name and a direction.
 */

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  generate: vi.fn(),
  track: vi.fn(),
  revalidatePath: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/visual-bible/service", () => ({ getVisualBibleService: () => ({ generate: mocks.generate }) }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";
import { draftCastLooksAction, redraftCharacterLookAction } from "@/lib/visual-bible/actions";
import { VISUAL_BIBLE_ERROR_MESSAGES, VisualBibleError, type VisualBibleErrorCode } from "@/lib/visual-bible/errors";
import type { DraftLooksOutcome } from "@/lib/visual-bible/service";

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
  "GENERATION_IN_PROGRESS",
  "RUNNING_LIMIT",
  "FAILURE_LIMIT",
  "ATTEMPT_LIMIT",
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });
  mocks.generate.mockResolvedValue(completed());
  mocks.track.mockResolvedValue(undefined);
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
