import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getAuthContext: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getOnboardingFacts } from "@/lib/db/onboarding";
import { AppError } from "@/lib/errors";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const STORY_A = "11111111-1111-4111-8111-111111111111";
const STORY_B = "22222222-2222-4222-8222-222222222222";

type Result = { data: unknown; error: unknown };
type Call = { table: string; method: string; args: unknown[] };

/** A chainable stand-in for the Supabase query builder that records every call. */
function fakeSupabase(results: Record<string, Result>) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "not", "in", "order", "limit"]) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return builder;
      };
    }
    builder.then = (resolve: (value: Result) => unknown) =>
      Promise.resolve(results[table] ?? { data: [], error: null }).then(resolve);
    return builder;
  };
  return { client: { from }, calls };
}

function signIn(results: Record<string, Result>) {
  const fake = fakeSupabase(results);
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: null }, supabase: fake.client });
  return fake.calls;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getOnboardingFacts", () => {
  it("refuses signed-out users", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    await expect(getOnboardingFacts()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("reports a brand-new user without looking for outlines", async () => {
    const calls = signIn({});
    expect(await getOnboardingFacts()).toEqual({
      hasProject: false,
      hasAnalysis: false,
      draftStoryId: null,
      generatedStoryId: null,
      outlinedStoryId: null,
      hasEpisodeScript: false,
    });
    expect(calls.some((call) => call.table === "story_versions")).toBe(false);
  });

  it("filters by the session user and bounds every query", async () => {
    const calls = signIn({
      stories: { data: [{ id: STORY_A, current_version_id: "v1" }], error: null },
    });
    await getOnboardingFacts();

    const tables = [...new Set(calls.map((call) => call.table))];
    for (const table of tables) {
      const limit = calls.find((call) => call.table === table && call.method === "limit");
      expect(limit, `${table} has a limit`).toBeDefined();
      expect(limit?.args[0] as number).toBeLessThanOrEqual(20);
      const selected = calls.find((call) => call.table === table && call.method === "select");
      // Ids only: never content.
      expect(String(selected?.args[0])).not.toMatch(/content|premise|source_text|analysis\b/);
    }
    for (const table of ["projects", "drama_analyses", "stories", "episodes"]) {
      expect(calls).toContainEqual({ table, method: "eq", args: ["user_id", USER] });
    }
    // Outlines are looked up only in the current versions of the user's own (RLS-visible) stories,
    // filtering on the outline in the database (the content itself is never selected).
    expect(calls).toContainEqual({ table: "story_versions", method: "in", args: ["id", ["v1"]] });
    expect(calls).toContainEqual({ table: "story_versions", method: "not", args: ["content->>outline", "is", null] });
  });

  it("doesn't count an outline that a regenerated story bible replaced (only the current version counts)", async () => {
    const calls = signIn({
      stories: { data: [{ id: STORY_A, current_version_id: "v3" }], error: null },
      // v3 (a new bible) has no outline: the database filter returns nothing.
      story_versions: { data: [], error: null },
    });
    expect(await getOnboardingFacts()).toMatchObject({ generatedStoryId: STORY_A, outlinedStoryId: null });
    expect(calls).toContainEqual({ table: "story_versions", method: "in", args: ["id", ["v3"]] });
  });

  it("derives drafts, generated stories and outlines", async () => {
    signIn({
      projects: { data: [{ id: "p" }], error: null },
      drama_analyses: { data: [{ id: "a" }], error: null },
      stories: {
        data: [
          { id: STORY_B, current_version_id: null },
          { id: STORY_A, current_version_id: "v1" },
        ],
        error: null,
      },
      story_versions: { data: [{ story_id: STORY_A }], error: null },
    });
    expect(await getOnboardingFacts()).toEqual({
      hasProject: true,
      hasAnalysis: true,
      draftStoryId: STORY_B,
      generatedStoryId: STORY_A,
      outlinedStoryId: STORY_A,
      hasEpisodeScript: false,
    });
  });

  it("skips the outline lookup when an episode script already proves it", async () => {
    const calls = signIn({
      stories: { data: [{ id: STORY_A, current_version_id: "v1" }], error: null },
      episodes: { data: [{ story_id: STORY_A }], error: null },
    });
    const result = await getOnboardingFacts();
    expect(result).toMatchObject({ hasEpisodeScript: true, outlinedStoryId: STORY_A });
    expect(calls.some((call) => call.table === "story_versions")).toBe(false);
  });

  it("throws a generic database error when a query fails", async () => {
    signIn({ drama_analyses: { data: null, error: { message: "boom", code: "XX000" } } });
    const error = await getOnboardingFacts().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: "DATABASE" });
  });
});
