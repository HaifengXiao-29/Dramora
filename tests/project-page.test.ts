import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { deleteProjectDescription } from "@/components/projects/delete-copy";
import type { StorySummary } from "@/lib/db/stories";
import { NOTICES } from "@/lib/notices";

/*
 * The project page's story badges use the same labels as the Stories list,
 * and the delete dialog says what deleting a project really does: only the
 * project goes; its analyses, stories and episode scripts stay.
 */

const PROJECT_ID = "00000000-0000-4000-8000-0000000000aa";

const mocks = vi.hoisted(() => ({ listStories: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: "user-1", email: "writer@example.com" } })),
}));
vi.mock("@/lib/projects/actions", () => ({ deleteProjectAction: vi.fn(), updateProjectAction: vi.fn() }));
vi.mock("@/lib/analyzer/history-actions", () => ({ loadMoreAnalyses: vi.fn() }));
vi.mock("@/lib/db/projects", () => ({
  getProject: vi.fn(async (id: string) =>
    id === PROJECT_ID
      ? {
          id,
          name: "Rain project",
          description: null,
          genre: "romance",
          status: "active",
          createdAt: "2026-10-01T10:00:00Z",
          updatedAt: "2026-10-01T10:00:00Z",
        }
      : null,
  ),
}));
vi.mock("@/lib/db/analyses", () => ({ listAnalyses: vi.fn(async () => ({ items: [], nextCursor: null })) }));
vi.mock("@/lib/db/stories", () => ({ listStories: mocks.listStories }));
vi.mock("@/lib/db/episodes", () => ({ listEpisodesForStories: vi.fn(async () => new Map()) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { default: ProjectPage } = await import("@/app/dashboard/projects/[id]/page");

function story(id: string, hasVersion: boolean): StorySummary {
  return {
    id,
    title: `Story ${id}`,
    premisePreview: "A premise.",
    genre: null,
    platform: null,
    episodeCount: 10,
    projectId: PROJECT_ID,
    hasVersion,
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-01T10:00:00Z",
  };
}

async function render(tab: string): Promise<string> {
  const page = await ProjectPage({
    params: Promise.resolve({ id: PROJECT_ID }),
    searchParams: Promise.resolve({ tab }),
  } as Parameters<typeof ProjectPage>[0]);
  return renderToStaticMarkup(page as ReactElement);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listStories.mockResolvedValue({ items: [story("a", false), story("b", true)], nextCursor: null });
});

describe("project page stories tab", () => {
  it("labels a story with nothing generated yet Draft, as the Stories list does", async () => {
    const html = await render("stories");
    expect(html).not.toContain("Brief only");
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/stories\/a"[^>]*>.*?Draft<\/span><\/a>/);
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/stories\/b"[^>]*>.*?Generated<\/span><\/a>/);
  });
});

describe("deleting a project", () => {
  it("says the project goes and its analyses, stories and episode scripts stay", () => {
    const copy = deleteProjectDescription("Rain project");
    expect(copy).toBe(
      "“Rain project” will be deleted. Its analyses, stories and episode scripts are kept and stay in your account without a project. This cannot be undone.",
    );
    expect(copy).not.toContain("permanently");
  });

  it("matches the schema: analyses and stories lose only their project; episodes belong to their story", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const sql = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map((file) => readFileSync(join(dir, file), "utf8"))
      .join("\n");
    const projectFk =
      /foreign key \(project_id, user_id\) references public\.projects \(id, user_id\)\s+on delete set null \(project_id\)/g;
    // drama_analyses and stories.
    expect(sql.match(projectFk)).toHaveLength(2);
    // No other table references projects (nothing else would be deleted or detached).
    expect(sql.match(/references public\.projects\b/g)).toHaveLength(2);
    expect(sql).toMatch(/foreign key \(story_id, user_id\) references public\.stories \(id, user_id\) on delete cascade/);
  });

  it("still confirms with the same notice after the redirect", () => {
    expect(NOTICES["project-deleted"]).toBe("Project deleted.");
  });
});
