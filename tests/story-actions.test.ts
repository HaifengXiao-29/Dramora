import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  generate: vi.fn(),
  getProject: vi.fn(),
  getAnalysis: vi.fn(),
  createStory: vi.fn(),
  findStoryIdByRequest: vi.fn(),
  listStories: vi.fn(),
  setCurrentVersion: vi.fn(),
  updateStoryBrief: vi.fn(),
  track: vi.fn(),
  consumeRateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/stories/service", () => ({ getStoryService: () => ({ generate: mocks.generate }) }));
vi.mock("@/lib/db/projects", () => ({ getProject: mocks.getProject }));
vi.mock("@/lib/db/analyses", () => ({ getAnalysis: mocks.getAnalysis }));
vi.mock("@/lib/db/stories", () => ({
  createStory: mocks.createStory,
  findStoryIdByRequest: mocks.findStoryIdByRequest,
  listStories: mocks.listStories,
  setCurrentVersion: mocks.setCurrentVersion,
  updateStoryBrief: mocks.updateStoryBrief,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  userSubject: (userId: string) => `u:${userId}`,
}));

import { AppError, ERROR_MESSAGES } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { NOTICES } from "@/lib/notices";
import {
  createStoryAction,
  generateStoryAction,
  loadMoreStories,
  restoreStoryVersionAction,
  updateStoryBriefAction,
  type GenerateStoryState,
  type StoryFormState,
} from "@/lib/stories/actions";
import { STORY_ERROR_MESSAGES, StoryError, type StoryErrorCode } from "@/lib/stories/errors";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const REQUEST_ID = "7d0e9c2a-4b1f-4c3e-9a8d-2f6b5e1c0a93";
const PROJECT_ID = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const ANALYSIS_ID = "0e1d2c3b-4a59-4687-9a6b-5c4d3e2f1a0b";
const STORY_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const VERSION_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const PREMISE = "Mara returns home to find the lighthouse her mother kept sold under a forged deed.";

const idle: StoryFormState = { status: "idle" };
const idleGenerate: GenerateStoryState = { status: "idle" };

function formData(fields: Record<string, string | null>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== null) data.set(key, value);
  return data;
}

const BRIEF = {
  projectId: "",
  sourceAnalysisId: "",
  title: "  The Lighthouse Ledger  ",
  premise: PREMISE,
  genre: "mystery",
  tone: "Tense",
  targetAudience: "Adults",
  platform: "tiktok",
  episodeCount: "10",
  episodeLengthSeconds: "90",
};

/** The brief as echoed back in `values` (exactly what was typed; never the request id). */
const echoed = (overrides: Record<string, string> = {}) => ({ ...BRIEF, ...overrides });

const createForm = (overrides: Record<string, string | null> = {}) =>
  formData({ ...BRIEF, requestId: REQUEST_ID, intent: "generate", ...overrides });
const updateForm = (overrides: Record<string, string | null> = {}) => formData({ ...BRIEF, storyId: STORY_ID, ...overrides });
const generateForm = (overrides: Record<string, string | null> = {}) =>
  formData({ requestId: REQUEST_ID, storyId: STORY_ID, baseVersionId: "", operation: "story", target: "", direction: "", ...overrides });

const PARSED_BRIEF = {
  projectId: null,
  sourceAnalysisId: null,
  title: "The Lighthouse Ledger",
  premise: PREMISE,
  genre: "mystery",
  tone: "Tense",
  targetAudience: "Adults",
  platform: "tiktok",
  episodeCount: 10,
  episodeLengthSeconds: 90,
};

const signedIn = () =>
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });

/** Runs createStoryAction and returns the redirect URL (it redirects once the story exists). */
async function createRedirect(data: FormData): Promise<string> {
  const error = await createStoryAction(idle, data).then(
    () => null,
    (caught: unknown) => caught as { url?: string },
  );
  expect(error).toMatchObject({ message: "NEXT_REDIRECT" });
  return error?.url ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue(null);
  mocks.getProject.mockResolvedValue(null);
  mocks.getAnalysis.mockResolvedValue(null);
  mocks.createStory.mockResolvedValue({ id: STORY_ID, created: true });
  mocks.findStoryIdByRequest.mockResolvedValue(null);
  mocks.consumeRateLimit.mockResolvedValue(true);
  mocks.updateStoryBrief.mockResolvedValue(true);
  mocks.setCurrentVersion.mockResolvedValue("restored");
  mocks.listStories.mockResolvedValue({ items: [], nextCursor: null });
  mocks.generate.mockResolvedValue({ versionId: VERSION_ID, storyId: STORY_ID, status: "completed", replayed: false });
});

// ------------------------------------------------------------ createStoryAction

describe("createStoryAction", () => {
  it("refuses signed-out users without validating, creating or generating", async () => {
    expect(await createStoryAction(idle, createForm())).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("returns field errors and echoes the input (not the request id) when the brief is invalid", async () => {
    signedIn();
    const result = await createStoryAction(
      idle,
      createForm({ title: "", premise: "Too short.", episodeCount: "21", projectId: "not-a-project", genre: "horror" }),
    );

    expect(result.status).toBe("error");
    expect(result.message).toBe("Please fix the highlighted fields.");
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual(["episodeCount", "genre", "premise", "projectId", "title"]);
    expect(result.fieldErrors?.episodeCount).toEqual(["Choose at most 20 episodes."]);
    expect(result.values).toEqual(
      echoed({ title: "", premise: "Too short.", episodeCount: "21", projectId: "not-a-project", genre: "horror" }),
    );
    expect(result.values).not.toHaveProperty("requestId");
    expect(result.values).not.toHaveProperty("intent");
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("reports a missing or unknown intent at the form level, creating and charging nothing", async () => {
    signedIn();
    for (const intent of [null, "", "publish", "GENERATE"]) {
      const result = await createStoryAction(idle, createForm({ intent }));
      expect(result).toMatchObject({ status: "error", message: "Please reload the page and try again." });
      expect(result.fieldErrors?.intent).toEqual(["Please reload the page and try again."]);
      expect(result.values).toEqual(echoed());
    }
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("only saves the brief for intent 'save': no generation, nothing charged", async () => {
    signedIn();
    mocks.getAnalysis.mockResolvedValue({ id: ANALYSIS_ID, status: "completed" });

    const url = await createRedirect(createForm({ intent: "save", sourceAnalysisId: ANALYSIS_ID }));

    expect(url).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved`);
    expect(mocks.createStory).toHaveBeenCalledWith({
      ...PARSED_BRIEF,
      sourceAnalysisId: ANALYSIS_ID,
      requestId: REQUEST_ID,
      intent: "save",
    });
    expect(mocks.getAnalysis).toHaveBeenCalledWith(ANALYSIS_ID);
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("still checks ownership and validation for intent 'save'", async () => {
    signedIn();
    expect(await createStoryAction(idle, createForm({ intent: "save", projectId: PROJECT_ID }))).toMatchObject({
      status: "error",
      message: STORY_ERROR_MESSAGES.PROJECT_NOT_FOUND,
    });
    expect(await createStoryAction(idle, createForm({ intent: "save", episodeCount: "50" }))).toMatchObject({
      status: "error",
      fieldErrors: { episodeCount: ["Choose at most 20 episodes."] },
    });
    mocks.createStory.mockRejectedValueOnce(new AppError("DATABASE"));
    expect(await createStoryAction(idle, createForm({ intent: "save" }))).toMatchObject({
      status: "error",
      message: ERROR_MESSAGES.DATABASE,
    });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("reports a missing or malformed request id at the form level without echoing it", async () => {
    signedIn();
    for (const requestId of [null, "", "not-a-guid"]) {
      const result = await createStoryAction(idle, createForm({ requestId }));
      expect(result).toMatchObject({ status: "error", message: "Please reload the page and try again." });
      expect(result.fieldErrors?.requestId).toEqual(["Please reload the page and try again."]);
      expect(result.values).not.toHaveProperty("requestId");
    }
    expect(mocks.createStory).not.toHaveBeenCalled();
  });

  it("refuses a project the user can't see, before creating anything", async () => {
    signedIn();
    mocks.getProject.mockResolvedValue(null);

    const result = await createStoryAction(idle, createForm({ projectId: PROJECT_ID }));

    expect(mocks.getProject).toHaveBeenCalledWith(PROJECT_ID);
    expect(result).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.PROJECT_NOT_FOUND,
      values: echoed({ projectId: PROJECT_ID }),
    });
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each([
    ["missing or another user's", null],
    ["still processing", { id: ANALYSIS_ID, status: "processing" }],
    ["failed", { id: ANALYSIS_ID, status: "failed" }],
  ])("refuses an analysis that is %s, before creating anything", async (_name, analysis) => {
    signedIn();
    mocks.getAnalysis.mockResolvedValue(analysis);

    const result = await createStoryAction(idle, createForm({ sourceAnalysisId: ANALYSIS_ID }));

    expect(mocks.getAnalysis).toHaveBeenCalledWith(ANALYSIS_ID);
    expect(result).toMatchObject({ status: "error", message: STORY_ERROR_MESSAGES.ANALYSIS_NOT_FOUND });
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("creates the story for the session user, then generates it once and redirects with a notice", async () => {
    signedIn();
    mocks.getProject.mockResolvedValue({ id: PROJECT_ID, name: "Lighthouse" });
    mocks.getAnalysis.mockResolvedValue({ id: ANALYSIS_ID, status: "completed" });

    const url = await createRedirect(
      createForm({
        projectId: PROJECT_ID,
        sourceAnalysisId: ANALYSIS_ID,
        // Anything else the client adds is ignored: user, cost and model are the server's.
        userId: OTHER_USER,
        amount: "1",
        creditCost: "0",
        model: "cheap-model",
        operation: "outline",
      }),
    );

    expect(url).toBe(`/dashboard/stories/${STORY_ID}?notice=story-created`);
    expect(mocks.createStory).toHaveBeenCalledWith({
      ...PARSED_BRIEF,
      projectId: PROJECT_ID,
      sourceAnalysisId: ANALYSIS_ID,
      requestId: REQUEST_ID,
      intent: "generate",
    });
    expect(mocks.getProject.mock.invocationCallOrder[0]).toBeLessThan(mocks.createStory.mock.invocationCallOrder[0]);
    expect(mocks.getAnalysis.mock.invocationCallOrder[0]).toBeLessThan(mocks.createStory.mock.invocationCallOrder[0]);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY_ID,
      requestId: REQUEST_ID,
      operation: "story",
      target: null,
      direction: null,
      baseVersionId: null,
      // A story's cost doesn't depend on the episode count; only an outline compares it.
      shownEpisodeCount: null,
    });
    expect(mocks.createStory.mock.invocationCallOrder[0]).toBeLessThan(mocks.generate.mock.invocationCallOrder[0]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("skips the ownership lookups when no project or analysis is chosen", async () => {
    signedIn();
    await createRedirect(createForm());
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.getAnalysis).not.toHaveBeenCalled();
    expect(mocks.createStory).toHaveBeenCalledWith({ ...PARSED_BRIEF, requestId: REQUEST_ID, intent: "generate" });
  });

  it("finds the same story again for a resubmitted form and lets the service replay the generation", async () => {
    signedIn();
    mocks.findStoryIdByRequest.mockResolvedValue(STORY_ID);
    mocks.generate.mockResolvedValue({ versionId: VERSION_ID, storyId: STORY_ID, status: "processing", replayed: true });

    expect(await createRedirect(createForm())).toBe(`/dashboard/stories/${STORY_ID}?notice=story-created`);
    expect(mocks.findStoryIdByRequest).toHaveBeenCalledWith({ ...PARSED_BRIEF, requestId: REQUEST_ID, intent: "generate" });
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ requestId: REQUEST_ID, storyId: STORY_ID }));
  });

  it("finds the story a twin submission created between its lookup and the insert", async () => {
    signedIn();
    mocks.createStory.mockResolvedValue({ id: STORY_ID, created: false });

    expect(await createRedirect(createForm({ intent: "save" }))).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved`);
  });

  it("keeps the story and says so when there aren't enough credits to generate it", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError("INSUFFICIENT_CREDITS"));

    const url = await createRedirect(createForm());

    expect(url).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved-no-credits`);
    expect(NOTICES["story-saved-no-credits"]).toMatch(/more credits/);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each<StoryErrorCode>(["GENERATION_FAILED", "GENERATOR_BUSY", "GENERATION_IN_PROGRESS"])(
    "keeps the story and redirects with the 'saved' notice after %s",
    async (code) => {
      signedIn();
      mocks.generate.mockRejectedValue(new StoryError(code));

      expect(await createRedirect(createForm())).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved`);
      expect(logger.error).not.toHaveBeenCalled();
    },
  );

  it.each<[StoryErrorCode, string]>([
    ["ATTEMPT_LIMIT", "story-saved-limited"],
    ["RUNNING_LIMIT", "story-saved-limited"],
    ["FAILURE_LIMIT", "story-saved-limited"],
    ["GENERATOR_UNAVAILABLE", "story-saved-unavailable"],
  ])("says why a new story wasn't generated when %s refused it before anything was charged", async (code, notice) => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError(code));

    expect(await createRedirect(createForm())).toBe(`/dashboard/stories/${STORY_ID}?notice=${notice}`);
    expect(mocks.createStory).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("words the refusal notices as fixed text: saved, not generated, not charged", () => {
    expect(NOTICES["story-saved-limited"]).toBe(
      "Story saved, but it wasn't generated: you've reached a limit on AI generations for now. You haven't been charged — generate it from here later.",
    );
    expect(NOTICES["story-saved-unavailable"]).toBe(
      "Story saved. The Story Generator isn't available right now — generate it from here later. You haven't been charged.",
    );
    expect(NOTICES["story-saved"]).toBe("Story saved. You can generate it from here.");
  });

  it("logs an unexpected generation error and still redirects to the saved story", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new Error("connection reset"));

    expect(await createRedirect(createForm())).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved`);
    expect(logger.error).toHaveBeenCalledWith(
      "stories.create_generate_failed",
      expect.objectContaining({ userId: USER, storyId: STORY_ID }),
    );
  });

  it("counts each new story toward the user's daily creation limit before creating it (not a replayed one)", async () => {
    signedIn();

    await createRedirect(createForm({ intent: "save" }));
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith("contentCreates", `u:${USER}`);
    // Counted first (an atomic check-and-count), so parallel submissions can't all get past the limit.
    expect(mocks.consumeRateLimit.mock.invocationCallOrder[0]).toBeLessThan(mocks.createStory.mock.invocationCallOrder[0]);

    // The same submission again finds the story it created: not counted, not created again.
    mocks.findStoryIdByRequest.mockResolvedValueOnce(STORY_ID);
    expect(await createRedirect(createForm({ intent: "save" }))).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved`);
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.createStory).toHaveBeenCalledTimes(1);
  });

  it("refuses to create a story once the daily creation limit is used up, creating and generating nothing", async () => {
    signedIn();
    mocks.consumeRateLimit.mockResolvedValue(false);

    const result = await createStoryAction(idle, createForm());

    expect(result).toEqual({ status: "error", message: STORY_ERROR_MESSAGES.CREATE_LIMIT, values: echoed() });
    expect(mocks.consumeRateLimit).toHaveBeenCalledExactlyOnceWith("contentCreates", `u:${USER}`);
    expect(mocks.createStory).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("never refuses a replayed submission, even with the daily creation limit used up", async () => {
    signedIn();
    mocks.consumeRateLimit.mockResolvedValue(false);
    mocks.findStoryIdByRequest.mockResolvedValue(STORY_ID);
    mocks.generate.mockResolvedValue({ versionId: VERSION_ID, storyId: STORY_ID, status: "completed", replayed: true });

    expect(await createRedirect(createForm())).toBe(`/dashboard/stories/${STORY_ID}?notice=story-created`);
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.createStory).not.toHaveBeenCalled();
  });

  it("replays a twin submission that created the story and used the last of the limit after this one's lookup", async () => {
    signedIn();
    // Not there at the first lookup; the twin then creates it and uses up the limit.
    mocks.findStoryIdByRequest.mockResolvedValueOnce(null).mockResolvedValueOnce(STORY_ID);
    mocks.consumeRateLimit.mockResolvedValue(false);

    expect(await createRedirect(createForm({ intent: "save" }))).toBe(`/dashboard/stories/${STORY_ID}?notice=story-saved`);
    expect(mocks.findStoryIdByRequest).toHaveBeenCalledTimes(2);
    expect(mocks.createStory).not.toHaveBeenCalled();
  });

  it("holds the daily creation limit under a burst of different submissions", async () => {
    signedIn();
    // An atomic counter with one creation left.
    let left = 1;
    mocks.consumeRateLimit.mockImplementation(async () => left-- > 0);

    const results = await Promise.all(
      ["a", "b", "c"].map((suffix) =>
        createStoryAction(idle, createForm({ intent: "save", requestId: `${REQUEST_ID.slice(0, -1)}${suffix}` })).then(
          (state) => state,
          (caught: { url?: string }) => caught.url,
        ),
      ),
    );

    expect(mocks.createStory).toHaveBeenCalledTimes(1);
    expect(results.filter((result) => result === `/dashboard/stories/${STORY_ID}?notice=story-saved`)).toHaveLength(1);
    expect(results.filter((result) => typeof result === "object" && result.message === STORY_ERROR_MESSAGES.CREATE_LIMIT)).toHaveLength(2);
  });

  it("shows a user-facing AppError's own message (e.g. a limit the database enforces)", async () => {
    signedIn();
    mocks.createStory.mockRejectedValueOnce(new AppError("NOT_FOUND"));

    expect(await createStoryAction(idle, createForm())).toEqual({ status: "error", message: ERROR_MESSAGES.NOT_FOUND, values: echoed() });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("shows the generic database message when the story can't be created, and never generates", async () => {
    signedIn();
    mocks.createStory.mockRejectedValueOnce(new AppError("DATABASE"));
    const known = await createStoryAction(idle, createForm());
    expect(known).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE, values: echoed() });
    expect(logger.error).not.toHaveBeenCalled();

    mocks.createStory.mockRejectedValueOnce(new Error('duplicate key value violates unique constraint "stories_pkey"'));
    const unknown = await createStoryAction(idle, createForm());
    expect(unknown).toMatchObject({ status: "error", message: ERROR_MESSAGES.DATABASE });
    expect(JSON.stringify(unknown)).not.toContain("duplicate key");
    expect(logger.error).toHaveBeenCalledWith("stories.create_action_failed", expect.objectContaining({ userId: USER }));

    mocks.getProject.mockRejectedValueOnce(new Error("db down"));
    expect(await createStoryAction(idle, createForm({ projectId: PROJECT_ID }))).toMatchObject({
      status: "error",
      message: ERROR_MESSAGES.DATABASE,
    });

    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------- generateStoryAction

describe("generateStoryAction", () => {
  it("refuses signed-out users without validating or generating", async () => {
    expect(await generateStoryAction(idleGenerate, generateForm())).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("generates for the session user with only the validated fields", async () => {
    signedIn();

    const result = await generateStoryAction(
      idleGenerate,
      generateForm({
        operation: "character",
        target: " 2 ",
        direction: "  Make her braver.\u0000  ",
        userId: OTHER_USER,
        cost: "0",
        amount: "0",
        model: "cheap",
        // Not a field of this form: an outline's size comes from the stored brief.
        episodeCount: "200",
        shownEpisodeCount: " 12 ",
      }),
    );

    expect(result).toEqual({ status: "success", message: "Generated. The new version is now current." });
    expect(mocks.generate).toHaveBeenCalledWith({
      userId: USER,
      storyId: STORY_ID,
      requestId: REQUEST_ID,
      operation: "character",
      target: 2,
      direction: "Make her braver.",
      baseVersionId: null,
      // Only compared by the service (an outline is refused when the brief changed); never a cost.
      shownEpisodeCount: 12,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it.each([
    [{ requestId: "not-a-guid" }, "Please reload the page and try again."],
    [{ requestId: null }, "Please reload the page and try again."],
    [{ storyId: "../other" }, "Story not found."],
    [{ operation: "delete" }, null],
    [{ operation: "story", target: "1" }, "Choose what to regenerate."],
    [{ operation: "episode", target: "0" }, "Choose what to regenerate."],
    [{ operation: "character", target: "" }, "Choose what to regenerate."],
    [{ operation: "outline", shownEpisodeCount: "200" }, "Please reload the page and try again."],
    [{ operation: "outline", shownEpisodeCount: "2" }, "Please reload the page and try again."],
    [{ operation: "outline", shownEpisodeCount: "21" }, "Please reload the page and try again."],
    [{ operation: "outline", shownEpisodeCount: "1e1" }, "Please reload the page and try again."],
    [{ operation: "outline", shownEpisodeCount: "ten" }, "Please reload the page and try again."],
  ])("reports an invalid hidden field %o at the form level, retryable", async (overrides, message) => {
    signedIn();

    const result = await generateStoryAction(idleGenerate, generateForm(overrides));

    expect(result.status).toBe("error");
    expect(result.retryable).toBe(true);
    if (message) expect(result.message).toBe(message);
    else expect(result.message).toBeTruthy();
    expect(result.values).not.toHaveProperty("requestId");
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("passes the episode count the page showed (none: null), which the service compares for an outline", async () => {
    signedIn();

    await generateStoryAction(idleGenerate, generateForm({ operation: "outline", shownEpisodeCount: "10" }));
    await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }));

    expect(mocks.generate.mock.calls.map(([request]) => (request as { shownEpisodeCount: unknown }).shownEpisodeCount)).toEqual([
      10,
      null,
    ]);
  });

  it("reports a brief changed since the page loaded as not retryable without reloading, uncharged and unrecorded", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError("BRIEF_CHANGED"));

    const result = await generateStoryAction(idleGenerate, generateForm({ operation: "outline", shownEpisodeCount: "10" }));

    expect(result).toMatchObject({ status: "error", message: STORY_ERROR_MESSAGES.BRIEF_CHANGED, retryable: false });
    expect(STORY_ERROR_MESSAGES.BRIEF_CHANGED).toBe(
      "Your brief changed since you opened this page (maybe in another tab), so the outline's episode count and cost changed too. Reload the page to see the current cost, then try again. You haven't been charged.",
    );
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("reports a replayed request by what happened to the first submission", async () => {
    signedIn();
    const values = { storyId: STORY_ID, baseVersionId: "", operation: "outline", target: "", direction: "" };

    mocks.generate.mockResolvedValueOnce({ versionId: VERSION_ID, storyId: STORY_ID, status: "failed", replayed: true });
    expect(await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }))).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.GENERATION_FAILED,
      values,
      retryable: true,
    });

    mocks.generate.mockResolvedValueOnce({ versionId: VERSION_ID, storyId: STORY_ID, status: "processing", replayed: true });
    expect(await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }))).toEqual({
      status: "success",
      message: "This generation is still running. The page updates when it's done.",
    });

    mocks.generate.mockResolvedValueOnce({ versionId: VERSION_ID, storyId: STORY_ID, status: "completed", replayed: true });
    expect(await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }))).toEqual({
      status: "success",
      message: "Generated. The new version is now current.",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
  });

  it("returns a field error for an over-long direction", async () => {
    signedIn();
    const direction = "d".repeat(501);

    const result = await generateStoryAction(idleGenerate, generateForm({ direction }));

    expect(result).toMatchObject({
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: { direction: ["Keep the direction under 500 characters."] },
      values: { storyId: STORY_ID, baseVersionId: "", operation: "story", target: "", direction },
    });
    expect(result.retryable).toBeUndefined();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each<[StoryErrorCode, boolean]>([
    ["INSUFFICIENT_CREDITS", true],
    ["GENERATION_FAILED", true],
    ["GENERATOR_BUSY", true],
    ["GENERATOR_UNAVAILABLE", true],
    ["NOT_READY", true],
    ["TARGET_NOT_FOUND", true],
    ["GENERATION_IN_PROGRESS", false],
    ["STORY_NOT_FOUND", false],
    ["STORY_CHANGED", false],
    ["BRIEF_CHANGED", false],
    ["RUNNING_LIMIT", false],
    ["FAILURE_LIMIT", false],
    ["ATTEMPT_LIMIT", false],
  ])("shows the %s message (retryable: %s) and keeps the input", async (code, retryable) => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError(code));

    const result = await generateStoryAction(idleGenerate, generateForm({ operation: "outline", direction: "Faster." }));

    expect(result).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES[code],
      values: { storyId: STORY_ID, baseVersionId: "", operation: "outline", target: "", direction: "Faster." },
      retryable,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("hides unexpected errors behind the generic message and logs them", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new Error("story repository claimVersion failed: 23514 violates check"));

    const result = await generateStoryAction(idleGenerate, generateForm());

    expect(result).toMatchObject({ status: "error", message: STORY_ERROR_MESSAGES.GENERATION_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("23514");
    expect(logger.error).toHaveBeenCalledWith("stories.generate_action_failed", expect.objectContaining({ userId: USER }));
  });
});

describe("story analytics", () => {
  it("records a generated new story once (no content)", async () => {
    signedIn();
    await createRedirect(createForm());
    expect(mocks.track.mock.calls).toEqual([
      ["story_generated", { userId: USER, properties: { operation: "story", new_story: true } }],
    ]);
    expect(JSON.stringify(mocks.track.mock.calls)).not.toContain("Lighthouse");
  });

  it("records nothing when the story is only saved or the generation is replayed", async () => {
    signedIn();
    await createRedirect(createForm({ intent: "save" }));
    mocks.generate.mockResolvedValue({ versionId: VERSION_ID, storyId: STORY_ID, status: "completed", replayed: true });
    await createRedirect(createForm());
    await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }));
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("records a failed generation with its error code", async () => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError("INSUFFICIENT_CREDITS"));
    await createRedirect(createForm());
    expect(mocks.track).toHaveBeenLastCalledWith("story_generation_failed", {
      userId: USER,
      properties: { operation: "story", reason: "INSUFFICIENT_CREDITS" },
    });

    mocks.generate.mockRejectedValue(new Error("connection reset"));
    await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }));
    expect(mocks.track).toHaveBeenLastCalledWith("story_generation_failed", {
      userId: USER,
      properties: { operation: "outline", reason: "INTERNAL" },
    });
    expect(mocks.track).toHaveBeenCalledTimes(2);
  });

  /** Refusals the service makes before claiming (or with the claim undone at once): nothing charged or generated. */
  const PRE_CLAIM_REFUSALS: StoryErrorCode[] = [
    "GENERATOR_UNAVAILABLE",
    "STORY_NOT_FOUND",
    "STORY_CHANGED",
    "BRIEF_CHANGED",
    "NOT_READY",
    "TARGET_NOT_FOUND",
    "GENERATION_IN_PROGRESS",
    "RUNNING_LIMIT",
    "FAILURE_LIMIT",
    "ATTEMPT_LIMIT",
  ];

  it.each(PRE_CLAIM_REFUSALS)("records nothing for a %s refusal of a generation, however often it's resubmitted", async (code) => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError(code));
    for (let i = 0; i < 5; i += 1) {
      const result = await generateStoryAction(
        idleGenerate,
        generateForm({ operation: "outline", requestId: crypto.randomUUID(), storyId: crypto.randomUUID() }),
      );
      expect(result).toMatchObject({ status: "error", message: STORY_ERROR_MESSAGES[code] });
    }
    expect(mocks.generate).toHaveBeenCalledTimes(5);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each(PRE_CLAIM_REFUSALS)("records nothing for a %s refusal of a new story's generation (the story is still saved)", async (code) => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError(code));
    // The same submission again replays the saved story and asks the service again.
    mocks.findStoryIdByRequest.mockResolvedValue(STORY_ID);
    // Refused by a per-user limit or with no AI provider: the notice says so; otherwise the plain "saved".
    const notice =
      code === "GENERATOR_UNAVAILABLE"
        ? "story-saved-unavailable"
        : ["RUNNING_LIMIT", "FAILURE_LIMIT", "ATTEMPT_LIMIT"].includes(code)
          ? "story-saved-limited"
          : "story-saved";
    for (let i = 0; i < 3; i += 1) {
      expect(await createRedirect(createForm())).toBe(`/dashboard/stories/${STORY_ID}?notice=${notice}`);
    }
    expect(mocks.generate).toHaveBeenCalledTimes(3);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each<StoryErrorCode>(["GENERATION_FAILED", "GENERATOR_BUSY"])("still records a run that failed with %s", async (code) => {
    signedIn();
    mocks.generate.mockRejectedValue(new StoryError(code));
    await generateStoryAction(idleGenerate, generateForm({ operation: "outline" }));
    await createRedirect(createForm());
    expect(mocks.track.mock.calls).toEqual([
      ["story_generation_failed", { userId: USER, properties: { operation: "outline", reason: code } }],
      ["story_generation_failed", { userId: USER, properties: { operation: "story", reason: code } }],
    ]);
  });

  it("records each new generation with its operation", async () => {
    signedIn();
    await generateStoryAction(idleGenerate, generateForm({ operation: "character", target: "2" }));
    expect(mocks.track.mock.calls).toEqual([
      ["story_generated", { userId: USER, properties: { operation: "character", new_story: false } }],
    ]);
  });

  it("records nothing for invalid or unauthorized requests", async () => {
    await generateStoryAction(idleGenerate, generateForm());
    signedIn();
    await generateStoryAction(idleGenerate, generateForm({ operation: "delete" }));
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------- updateStoryBriefAction

describe("updateStoryBriefAction", () => {
  it("refuses signed-out users", async () => {
    expect(await updateStoryBriefAction(idle, updateForm())).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.updateStoryBrief).not.toHaveBeenCalled();
  });

  it("saves the validated brief for the story and revalidates its page", async () => {
    signedIn();

    const result = await updateStoryBriefAction(idle, updateForm({ episodeCount: "12", userId: OTHER_USER }));

    expect(result).toEqual({ status: "success", message: "Brief saved. It guides the next generation." });
    expect(mocks.updateStoryBrief).toHaveBeenCalledWith(STORY_ID, { ...PARSED_BRIEF, episodeCount: 12, storyId: STORY_ID });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY_ID}`);
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("reports an invalid story id at the form level and invalid fields per field", async () => {
    signedIn();
    expect(await updateStoryBriefAction(idle, updateForm({ storyId: "nope" }))).toMatchObject({
      status: "error",
      message: "Story not found.",
    });
    const invalid = await updateStoryBriefAction(idle, updateForm({ episodeCount: "2", tone: "a\nb" }));
    expect(invalid).toMatchObject({
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: { episodeCount: ["Choose at least 3 episodes."], tone: ["Use a single line for the tone."] },
    });
    expect(mocks.updateStoryBrief).not.toHaveBeenCalled();
  });

  it("checks project and analysis ownership before saving", async () => {
    signedIn();
    const project = await updateStoryBriefAction(idle, updateForm({ projectId: PROJECT_ID }));
    expect(project).toMatchObject({ status: "error", message: STORY_ERROR_MESSAGES.PROJECT_NOT_FOUND });

    mocks.getAnalysis.mockResolvedValue({ id: ANALYSIS_ID, status: "processing" });
    const analysis = await updateStoryBriefAction(idle, updateForm({ sourceAnalysisId: ANALYSIS_ID }));
    expect(analysis).toMatchObject({ status: "error", message: STORY_ERROR_MESSAGES.ANALYSIS_NOT_FOUND });

    expect(mocks.updateStoryBrief).not.toHaveBeenCalled();
  });

  it("reports a story that doesn't exist or isn't the user's", async () => {
    signedIn();
    mocks.updateStoryBrief.mockResolvedValue(false);

    expect(await updateStoryBriefAction(idle, updateForm())).toMatchObject({
      status: "error",
      message: STORY_ERROR_MESSAGES.STORY_NOT_FOUND,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("shows the generic database message on failure", async () => {
    signedIn();
    mocks.updateStoryBrief.mockRejectedValueOnce(new AppError("DATABASE"));
    expect(await updateStoryBriefAction(idle, updateForm())).toMatchObject({ message: ERROR_MESSAGES.DATABASE });
    expect(logger.error).not.toHaveBeenCalled();

    mocks.updateStoryBrief.mockRejectedValueOnce(new Error("boom"));
    expect(await updateStoryBriefAction(idle, updateForm())).toMatchObject({ message: ERROR_MESSAGES.DATABASE });
    expect(logger.error).toHaveBeenCalledWith("stories.update_action_failed", expect.objectContaining({ userId: USER }));
  });
});

// ---------------------------------------------------- restoreStoryVersionAction

describe("restoreStoryVersionAction", () => {
  it("refuses signed-out users", async () => {
    expect(await restoreStoryVersionAction(STORY_ID, VERSION_ID)).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.UNAUTHORIZED,
    });
    expect(mocks.setCurrentVersion).not.toHaveBeenCalled();
  });

  it("makes the version current and revalidates the story page", async () => {
    signedIn();
    expect(await restoreStoryVersionAction(STORY_ID, VERSION_ID)).toEqual({ status: "ok" });
    expect(mocks.setCurrentVersion).toHaveBeenCalledWith(STORY_ID, VERSION_ID);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/dashboard/stories/${STORY_ID}`);
  });

  it("rejects malformed ids without touching the database", async () => {
    signedIn();
    for (const [storyId, versionId] of [
      ["nope", VERSION_ID],
      [STORY_ID, ""],
      [STORY_ID, `${VERSION_ID}' or '1'='1`],
    ]) {
      expect(await restoreStoryVersionAction(storyId, versionId)).toEqual({
        status: "error",
        message: STORY_ERROR_MESSAGES.VERSION_NOT_FOUND,
      });
    }
    expect(mocks.setCurrentVersion).not.toHaveBeenCalled();
  });

  it("reports a version that can't be restored, and database failures", async () => {
    signedIn();
    mocks.setCurrentVersion.mockResolvedValueOnce("not_found");
    expect(await restoreStoryVersionAction(STORY_ID, VERSION_ID)).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.VERSION_NOT_FOUND,
    });

    // The database refuses while a generation runs (its completion would undo the restore).
    mocks.setCurrentVersion.mockResolvedValueOnce("generation_running");
    expect(await restoreStoryVersionAction(STORY_ID, VERSION_ID)).toEqual({
      status: "error",
      message: STORY_ERROR_MESSAGES.GENERATION_IN_PROGRESS,
    });

    mocks.setCurrentVersion.mockRejectedValueOnce(new Error("boom"));
    expect(await restoreStoryVersionAction(STORY_ID, VERSION_ID)).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE });
    expect(logger.error).toHaveBeenCalledWith("stories.restore_action_failed", expect.objectContaining({ userId: USER }));
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------- loadMoreStories

describe("loadMoreStories", () => {
  const CURSOR = `2026-10-03T12:00:00.123456+00:00|${STORY_ID}`;

  it("refuses signed-out users", async () => {
    expect(await loadMoreStories(CURSOR)).toEqual({ status: "error", message: ERROR_MESSAGES.UNAUTHORIZED });
    expect(mocks.listStories).not.toHaveBeenCalled();
  });

  it("returns the next page for a valid cursor (optionally per project)", async () => {
    signedIn();
    const page = { items: [], nextCursor: null };
    mocks.listStories.mockResolvedValue(page);

    expect(await loadMoreStories(CURSOR)).toEqual({ status: "ok", page });
    expect(mocks.listStories).toHaveBeenLastCalledWith({ cursor: CURSOR, projectId: undefined });
    expect(await loadMoreStories(CURSOR, PROJECT_ID)).toEqual({ status: "ok", page });
    expect(mocks.listStories).toHaveBeenLastCalledWith({ cursor: CURSOR, projectId: PROJECT_ID });
  });

  it("rejects tampered cursors and project ids instead of silently returning the first page", async () => {
    signedIn();
    for (const [cursor, projectId] of [
      [`2026-10-03T12:00:00Z,id.gt.0|${STORY_ID}`, undefined],
      [`2026-10-03T12:00:00Z|${STORY_ID}|extra`, undefined],
      ["", undefined],
      [`${STORY_ID}|2026-10-03T12:00:00Z`, undefined],
      [CURSOR, "not-a-project"],
      [CURSOR, `${PROJECT_ID},user_id.neq.x`],
    ] as const) {
      expect(await loadMoreStories(cursor, projectId)).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE });
    }
    expect(mocks.listStories).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("stories.invalid_cursor", { userId: USER });
  });

  it("maps list failures to user-facing messages", async () => {
    signedIn();
    mocks.listStories.mockRejectedValueOnce(new AppError("DATABASE"));
    expect(await loadMoreStories(CURSOR)).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE });
    mocks.listStories.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await loadMoreStories(CURSOR)).toEqual({ status: "error", message: ERROR_MESSAGES.DATABASE });
    expect(logger.error).toHaveBeenCalledWith("stories.load_more_unexpected", expect.objectContaining({ userId: USER }));
  });
});
