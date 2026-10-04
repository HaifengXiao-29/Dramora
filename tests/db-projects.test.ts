import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  track: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { formatRowLimit, USER_ROW_LIMITS } from "@/lib/config/limits";
import { createProject, PROJECT_LIMIT_HINT } from "@/lib/db/projects";
import { AppError, ERROR_MESSAGES } from "@/lib/errors";
import { createProjectAction } from "@/lib/projects/actions";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

type Result = { data: unknown; error: unknown };

/** supabase.from("projects").insert(...).select(...).single() resolving to `result`. */
function signIn(result: Result) {
  const inserted: unknown[] = [];
  const builder = {
    insert: (row: unknown) => {
      inserted.push(row);
      return builder;
    },
    select: () => builder,
    single: () => Promise.resolve(result),
  };
  mocks.getAuthContext.mockResolvedValue({
    user: { id: USER, email: null },
    supabase: { from: (table: string) => (table === "projects" ? builder : null) },
  });
  return inserted;
}

const INPUT = { name: "My drama", description: null, genre: null };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createProject", () => {
  it("creates the project for the session user", async () => {
    const inserted = signIn({
      data: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "My drama",
        description: null,
        genre: null,
        status: "draft",
        created_at: "2026-10-03T00:00:00Z",
        updated_at: "2026-10-03T00:00:00Z",
      },
      error: null,
    });
    const project = await createProject(INPUT);
    expect(project.name).toBe("My drama");
    expect(inserted).toEqual([{ user_id: USER, name: "My drama", description: null, genre: null }]);
  });

  it("maps the database's per-user cap to the project-limit message (warn, not error), with no database details", async () => {
    const databaseError = { code: "P0001", hint: PROJECT_LIMIT_HINT, message: "project limit reached (500 per user)" };
    signIn({ data: null, error: databaseError });
    const failure = await createProject(INPUT).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AppError);
    expect(failure).toMatchObject({ code: "PROJECT_LIMIT", message: ERROR_MESSAGES.PROJECT_LIMIT, cause: databaseError });
    // The user sees the cap itself (from lib/config/limits.ts), never the raw database message.
    expect((failure as AppError).message).toContain(`limit of ${formatRowLimit(USER_ROW_LIMITS.projects)} projects`);
    expect((failure as AppError).message).not.toMatch(/P0001|per user|limit reached|project_limit/);
    expect(mocks.logger.warn).toHaveBeenCalledWith("projects.limit_reached", { userId: USER });
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it("maps only the cap's hint: other P0001 errors stay generic database failures", async () => {
    signIn({ data: null, error: { code: "P0001", hint: "story_limit", message: "story limit reached" } });
    await expect(createProject(INPUT)).rejects.toMatchObject({ code: "DATABASE", message: ERROR_MESSAGES.DATABASE });
    expect(mocks.logger.error).toHaveBeenCalledWith(
      "projects.create_failed",
      expect.objectContaining({ userId: USER }),
    );
  });

  it("logs other insert failures as errors", async () => {
    signIn({ data: null, error: { code: "23514", hint: null, message: "check violation" } });
    await expect(createProject(INPUT)).rejects.toMatchObject({ code: "DATABASE" });
    expect(mocks.logger.error).toHaveBeenCalledWith(
      "projects.create_failed",
      expect.objectContaining({ userId: USER }),
    );
    expect(mocks.logger.warn).not.toHaveBeenCalled();
  });

  it("shows the project-limit message on the create form, keeping what the user typed", async () => {
    signIn({
      data: null,
      error: { code: "P0001", hint: PROJECT_LIMIT_HINT, message: "project limit reached (500 per user)" },
    });
    const form = new FormData();
    form.set("name", "My drama");
    form.set("description", "");
    form.set("genre", "");

    const state = await createProjectAction({ status: "idle" }, form);

    expect(state).toMatchObject({
      status: "error",
      message: ERROR_MESSAGES.PROJECT_LIMIT,
      values: expect.objectContaining({ name: "My drama" }),
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("matches the hint the database raises", () => {
    const migration = readFileSync(
      fileURLToPath(new URL("../supabase/migrations/20261009120000_hardening.sql", import.meta.url)),
      "utf8",
    );
    expect(migration).toContain(`hint = '${PROJECT_LIMIT_HINT}'`);
  });
});
