import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { formatRowLimit, USER_ROW_LIMITS } from "@/lib/config/limits";
import { createStory, STORY_LIMIT_HINT } from "@/lib/db/stories";
import { AppError, ERROR_MESSAGES } from "@/lib/errors";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const STORY_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";

type Result = { data: unknown; error: unknown };

/**
 * supabase.from("stories") as a chainable builder: every query method returns
 * the builder; each terminal call (single / maybeSingle) resolves to the next
 * queued result. Records inserted rows and the terminal calls made.
 */
function signIn(...results: Result[]) {
  const queue = [...results];
  const calls = { inserted: [] as unknown[], terminals: [] as string[] };
  const next = (terminal: string) => {
    calls.terminals.push(terminal);
    return Promise.resolve(queue.shift() ?? { data: null, error: { message: "unexpected query" } });
  };
  const builder: Record<string, unknown> = {
    insert: (row: unknown) => {
      calls.inserted.push(row);
      return builder;
    },
    single: () => next("single"),
    maybeSingle: () => next("maybeSingle"),
  };
  for (const method of ["select", "eq", "neq", "is", "limit", "order", "abortSignal"]) {
    builder[method] = () => builder;
  }
  mocks.requireUser.mockResolvedValue({
    user: { id: USER, email: null },
    supabase: { from: (table: string) => (table === "stories" ? builder : null) },
  });
  return calls;
}

const INPUT = {
  requestId: REQUEST_ID,
  intent: "save" as const,
  projectId: null,
  sourceAnalysisId: null,
  title: "The heir returns",
  premise: "A disowned heir comes back to the family company in disguise.",
  genre: null,
  tone: null,
  targetAudience: null,
  platform: null,
  episodeCount: 10,
  episodeLengthSeconds: 90,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createStory", () => {
  it("creates the story for the session user", async () => {
    const calls = signIn({ data: { id: STORY_ID }, error: null });
    await expect(createStory(INPUT)).resolves.toEqual({ id: STORY_ID, created: true });
    expect(calls.inserted).toEqual([expect.objectContaining({ user_id: USER, request_id: REQUEST_ID, title: INPUT.title })]);
  });

  it("returns the story a replayed submission already created", async () => {
    signIn(
      { data: null, error: { code: "23505", hint: null, message: "duplicate key value" } },
      { data: { id: STORY_ID }, error: null },
    );
    await expect(createStory(INPUT)).resolves.toEqual({ id: STORY_ID, created: false });
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it("maps the database's per-user cap to the story-limit message (warn, not error), with no database details", async () => {
    const databaseError = { code: "P0001", hint: STORY_LIMIT_HINT, message: "story limit reached (1000 per user)" };
    const calls = signIn({ data: null, error: databaseError });

    const failure = await createStory(INPUT).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AppError);
    expect(failure).toMatchObject({ code: "STORY_LIMIT", message: ERROR_MESSAGES.STORY_LIMIT, cause: databaseError });
    expect((failure as AppError).message).toContain(`limit of ${formatRowLimit(USER_ROW_LIMITS.stories)} stories`);
    expect((failure as AppError).message).not.toMatch(/P0001|per user|limit reached|story_limit|1000/);
    expect(mocks.logger.warn).toHaveBeenCalledWith("stories.limit_reached", { userId: USER });
    expect(mocks.logger.error).not.toHaveBeenCalled();
    // Not a replay: no lookup of an earlier story.
    expect(calls.terminals).toEqual(["single"]);
  });

  it("maps only the cap's hint: other insert failures stay generic database errors", async () => {
    signIn({ data: null, error: { code: "P0001", hint: "project_limit", message: "project limit reached" } });
    await expect(createStory(INPUT)).rejects.toMatchObject({ code: "DATABASE", message: ERROR_MESSAGES.DATABASE });
    expect(mocks.logger.error).toHaveBeenCalledWith("stories.create_failed", expect.objectContaining({ userId: USER }));
    expect(mocks.logger.warn).not.toHaveBeenCalled();
  });
});
