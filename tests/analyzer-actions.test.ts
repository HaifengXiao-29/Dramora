import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  analyze: vi.fn(),
  getProject: vi.fn(),
  track: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/analyzer/service", () => ({ getAnalyzerService: () => ({ analyze: mocks.analyze }) }));
vi.mock("@/lib/db/projects", () => ({ getProject: mocks.getProject }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));

import { analyzeDrama, type AnalyzeFormState } from "@/lib/analyzer/actions";
import { ANALYZER_ERROR_MESSAGES, AnalyzerError } from "@/lib/analyzer/errors";
import { logger } from "@/lib/logger";
import { SAMPLE_SOURCE } from "@/tests/support/drama-source";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const REQUEST_ID = "7d0e9c2a-4b1f-4c3e-9a8d-2f6b5e1c0a93";
const PROJECT_ID = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const ANALYSIS_ID = "0e1d2c3b-4a59-4687-9a6b-5c4d3e2f1a0b";

const idle: AnalyzeFormState = { status: "idle" };

const form = (overrides: Record<string, string | null> = {}) => {
  const fields: Record<string, string | null> = {
    requestId: REQUEST_ID,
    projectId: "",
    title: "  Signed in Rain  ",
    sourceKind: "transcript",
    genre: "romance",
    sourceText: SAMPLE_SOURCE,
    ...overrides,
  };
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== null) data.set(key, value);
  return data;
};

const signedIn = () => mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });

/** Runs the action and returns the redirect URL (the action redirects on success). */
async function redirectedTo(formData: FormData): Promise<string> {
  const error = await analyzeDrama(idle, formData).then(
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
  mocks.analyze.mockResolvedValue({ analysisId: ANALYSIS_ID, status: "completed", replayed: false });
});

describe("analyzeDrama", () => {
  it("refuses signed-out users without validating, checking projects or analyzing", async () => {
    expect(await analyzeDrama(idle, form())).toEqual({ status: "error", message: ANALYZER_ERROR_MESSAGES.UNAUTHORIZED });
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("returns field errors and echoes the input (but not the request id) when the form is invalid", async () => {
    signedIn();
    const result = await analyzeDrama(
      idle,
      form({ title: "", sourceText: "Too short.", genre: "horror", projectId: "not-a-project" }),
    );

    expect(result.status).toBe("error");
    expect(result.message).toBe("Please fix the highlighted fields.");
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual(["genre", "projectId", "sourceText", "title"]);
    expect(result.values).toEqual({
      projectId: "not-a-project",
      title: "",
      sourceKind: "transcript",
      genre: "horror",
      sourceText: "Too short.",
    });
    expect(result.values).not.toHaveProperty("requestId");
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
  });

  it("rejects a missing or malformed request id without echoing it", async () => {
    signedIn();
    for (const requestId of [null, "", "not-a-guid"]) {
      const result = await analyzeDrama(idle, form({ requestId }));
      expect(result.status).toBe("error");
      expect(result.fieldErrors?.requestId).toEqual(["Please reload the page and try again."]);
      expect(result.values).not.toHaveProperty("requestId");
    }
    expect(mocks.analyze).not.toHaveBeenCalled();
  });

  it("refuses a project the user can't see (another user's or missing)", async () => {
    signedIn();
    mocks.getProject.mockResolvedValue(null);

    const result = await analyzeDrama(idle, form({ projectId: PROJECT_ID }));

    expect(mocks.getProject).toHaveBeenCalledWith(PROJECT_ID);
    expect(result).toMatchObject({ status: "error", message: ANALYZER_ERROR_MESSAGES.PROJECT_NOT_FOUND });
    expect(result.values).toMatchObject({ projectId: PROJECT_ID, sourceText: SAMPLE_SOURCE });
    expect(result.values).not.toHaveProperty("requestId");
    expect(mocks.analyze).not.toHaveBeenCalled();
  });

  it("analyzes for the session user with the validated input, then redirects to the analysis", async () => {
    signedIn();
    mocks.getProject.mockResolvedValue({ id: PROJECT_ID, name: "Rain" });

    const url = await redirectedTo(
      form({
        projectId: PROJECT_ID,
        // Anything the client adds is ignored: user, cost, model and provider are the server's.
        userId: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
        amount: "1",
        creditCost: "0",
        model: "cheap-model",
      }),
    );

    expect(url).toBe(`/dashboard/analyzer/${ANALYSIS_ID}`);
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    expect(mocks.analyze).toHaveBeenCalledWith({
      userId: USER,
      requestId: REQUEST_ID,
      projectId: PROJECT_ID,
      title: "Signed in Rain",
      sourceKind: "transcript",
      genre: "romance",
      sourceText: SAMPLE_SOURCE,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("skips the project check without a project and defaults the kind and genre", async () => {
    signedIn();

    await redirectedTo(form({ projectId: "", sourceKind: null, genre: "" }));

    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.analyze).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: null, sourceKind: "other", genre: null }),
    );
  });

  it("redirects to the existing analysis for a replayed submission", async () => {
    signedIn();
    mocks.analyze.mockResolvedValue({ analysisId: ANALYSIS_ID, status: "processing", replayed: true });

    expect(await redirectedTo(form())).toBe(`/dashboard/analyzer/${ANALYSIS_ID}`);
  });

  it.each([
    ["INSUFFICIENT_CREDITS", true],
    ["ANALYZER_BUSY", true],
    ["ANALYSIS_FAILED", true],
    ["ANALYZER_UNAVAILABLE", true],
    // Refused by a per-user limit (nothing claimed or charged): resubmitting now would be refused again.
    ["RUNNING_LIMIT", false],
    ["FAILURE_LIMIT", false],
    ["ATTEMPT_LIMIT", false],
  ] as const)("shows the %s message (retryable: %s) and keeps the input", async (code, retryable) => {
    signedIn();
    mocks.analyze.mockRejectedValue(new AnalyzerError(code));

    const result = await analyzeDrama(idle, form());

    expect(result).toEqual({
      status: "error",
      message: ANALYZER_ERROR_MESSAGES[code],
      values: { projectId: "", title: "  Signed in Rain  ", sourceKind: "transcript", genre: "romance", sourceText: SAMPLE_SOURCE },
      retryable,
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  });

  it("hides unexpected errors behind the generic message and logs them", async () => {
    signedIn();
    mocks.analyze.mockRejectedValue(new Error('duplicate key value violates unique constraint "drama_analyses_pkey"'));

    const result = await analyzeDrama(idle, form());

    expect(result).toMatchObject({ status: "error", message: ANALYZER_ERROR_MESSAGES.ANALYSIS_FAILED, retryable: true });
    expect(JSON.stringify(result)).not.toContain("duplicate key");
    expect(logger.error).toHaveBeenCalledWith("analyzer.action_failed", expect.objectContaining({ userId: USER }));
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe("analyzeDrama analytics", () => {
  const events = () => mocks.track.mock.calls.map(([event, options]) => [event, options]);

  it("records started and completed for a new analysis (no content)", async () => {
    signedIn();
    mocks.getProject.mockResolvedValue({ id: PROJECT_ID, name: "Rain" });
    await redirectedTo(form({ projectId: PROJECT_ID }));

    expect(events()).toEqual([
      ["analyzer_started", { userId: USER, properties: { source_kind: "transcript", with_project: true } }],
      ["analyzer_completed", { userId: USER, properties: { source_kind: "transcript" } }],
    ]);
    expect(JSON.stringify(events())).not.toContain("Signed in Rain");
  });

  it("records nothing for a replayed submission", async () => {
    signedIn();
    mocks.analyze.mockResolvedValue({ analysisId: ANALYSIS_ID, status: "completed", replayed: true });
    await redirectedTo(form());
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("records started and failed with the error code", async () => {
    signedIn();
    mocks.analyze.mockRejectedValue(new AnalyzerError("INSUFFICIENT_CREDITS"));
    await analyzeDrama(idle, form());
    expect(events()).toEqual([
      ["analyzer_started", { userId: USER, properties: { source_kind: "transcript", with_project: false } }],
      ["analyzer_failed", { userId: USER, properties: { source_kind: "transcript", reason: "INSUFFICIENT_CREDITS" } }],
    ]);

    mocks.track.mockClear();
    mocks.analyze.mockRejectedValue(new Error("boom"));
    await analyzeDrama(idle, form());
    expect(mocks.track).toHaveBeenLastCalledWith("analyzer_failed", {
      userId: USER,
      properties: { source_kind: "transcript", reason: "INTERNAL" },
    });
  });

  it.each(["ANALYZER_UNAVAILABLE", "RUNNING_LIMIT", "FAILURE_LIMIT", "ATTEMPT_LIMIT"] as const)(
    "records nothing for a %s refusal (nothing was claimed, charged or generated), however often it's resubmitted",
    async (code) => {
      signedIn();
      mocks.analyze.mockRejectedValue(new AnalyzerError(code));
      for (let i = 0; i < 5; i += 1) {
        const result = await analyzeDrama(idle, form({ requestId: crypto.randomUUID() }));
        expect(result).toMatchObject({ status: "error", message: ANALYZER_ERROR_MESSAGES[code] });
      }
      expect(mocks.analyze).toHaveBeenCalledTimes(5);
      expect(mocks.track).not.toHaveBeenCalled();
    },
  );

  it.each(["ANALYZER_BUSY", "ANALYSIS_FAILED"] as const)("still records a run that failed with %s", async (code) => {
    signedIn();
    mocks.analyze.mockRejectedValue(new AnalyzerError(code));
    await analyzeDrama(idle, form());
    expect(events()).toEqual([
      ["analyzer_started", { userId: USER, properties: { source_kind: "transcript", with_project: false } }],
      ["analyzer_failed", { userId: USER, properties: { source_kind: "transcript", reason: code } }],
    ]);
  });

  it("records nothing for invalid or unauthorized submissions", async () => {
    await analyzeDrama(idle, form());
    signedIn();
    await analyzeDrama(idle, form({ title: "" }));
    await analyzeDrama(idle, form({ projectId: PROJECT_ID }));
    expect(mocks.track).not.toHaveBeenCalled();
  });
});
