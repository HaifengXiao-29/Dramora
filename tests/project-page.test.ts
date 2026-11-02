import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { deleteProjectDescription } from "@/components/projects/delete-copy";
import type { ProjectMediaOverview } from "@/lib/db/media";
import type { StorySummary } from "@/lib/db/stories";
import type { MediaAvailability } from "@/lib/media/service";
import { NOTICES } from "@/lib/notices";

/*
 * The project page's story badges use the same labels as the Stories list,
 * and the delete dialog says what deleting a project really does: only the
 * project goes; its analyses, stories and episode scripts stay. Its Media tab
 * (M11 P1.4) is shown when media is available to the user or the user
 * already has media in the project (then read-only), and hidden entirely
 * otherwise.
 */

const PROJECT_ID = "00000000-0000-4000-8000-0000000000aa";

const mocks = vi.hoisted(() => ({
  listStories: vi.fn(),
  listProjectMedia: vi.fn(),
  getAvailability: vi.fn(),
  getMediaService: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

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
vi.mock("@/lib/db/media", () => ({ listProjectMedia: mocks.listProjectMedia }));
vi.mock("@/lib/media/service", () => ({ getMediaService: mocks.getMediaService }));
vi.mock("@/lib/media/actions", () => ({ cancelMediaJobAction: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

const { default: ProjectPage } = await import("@/app/(app)/dashboard/projects/[id]/page");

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

const UNAVAILABLE: MediaAvailability = { available: false, reason: "disabled" };
const AVAILABLE: MediaAvailability = { available: true, imageProvider: "gemini", video: { available: true, provider: "kling" } };

function mediaOverview(withMedia: boolean): ProjectMediaOverview {
  return {
    stories: withMedia
      ? [
          {
            id: "00000000-0000-4000-8000-0000000000b1",
            title: "The Ledger",
            characters: [
              {
                id: "00000000-0000-4000-8000-0000000000c1",
                storyId: "00000000-0000-4000-8000-0000000000b1",
                displayName: "Mara",
                approvedReference: null,
                referenceCount: 1,
                latestJob: null,
              },
            ],
            locations: [],
            shotGroups: [],
          },
        ]
      : [],
    totals: { characters: withMedia ? 1 : 0, locations: 0, referencesApproved: 0, shots: 0, clipsReady: 0, jobsRunning: 0, jobsFailed: 0, jobsRefunded: 0 },
    limited: { stories: false, characters: false, locations: false, shots: false, details: false },
    bounds: { storyScan: 100, stories: 10, characters: 100, locations: 100, shots: 100 },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listStories.mockResolvedValue({ items: [story("a", false), story("b", true)], nextCursor: null });
  mocks.getAvailability.mockResolvedValue(UNAVAILABLE);
  mocks.getMediaService.mockReturnValue({ getAvailability: mocks.getAvailability });
  mocks.listProjectMedia.mockResolvedValue(mediaOverview(false));
});

/** The tab strip's Media trigger (Radix renders every trigger, but only the open tab's content). */
const MEDIA_TRIGGER = /<button[^>]*role="tab"[^>]*>Media<\/button>/;

describe("project page Media tab", () => {
  it("is hidden entirely while media is unavailable and the project has no media — no tab, no teaser", async () => {
    const html = await render("media");
    expect(html).not.toMatch(MEDIA_TRIGGER);
    expect(html).not.toContain("project-media-heading");
    // ?tab=media falls back to the overview.
    expect(html).toContain("Next steps");
    expect(mocks.getAvailability).toHaveBeenCalledWith("user-1");
    expect(mocks.listProjectMedia).toHaveBeenCalledWith(PROJECT_ID);
  });

  it("is shown when media is available, even before anything was made", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    expect(await render("overview")).toMatch(MEDIA_TRIGGER);
    const html = await render("media");
    expect(html).toContain('id="project-media-heading"');
    expect(html).toContain("No media yet");
    expect(html).not.toContain("Media is read-only here for now");
  });

  it("is shown read-only, with a notice, when media is unavailable but the user has media in the project", async () => {
    mocks.listProjectMedia.mockResolvedValue(mediaOverview(true));
    const html = await render("media");
    expect(html).toMatch(MEDIA_TRIGGER);
    expect(html).toContain("Media is read-only here for now");
    expect(html).toContain("Mara");
    expect(html).toContain('href="/dashboard/stories/00000000-0000-4000-8000-0000000000b1"');
  });

  it("treats a media service that can't be built as unavailable (the page still renders)", async () => {
    mocks.getMediaService.mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
    });
    const html = await render("media");
    expect(html).not.toMatch(MEDIA_TRIGGER);
    expect(html).toContain("Rain project");
    expect(mocks.logger.error).toHaveBeenCalledWith("media.project_availability_failed", expect.objectContaining({ userId: "user-1" }));

    // With media in the project, the owner still sees it (read-only).
    mocks.listProjectMedia.mockResolvedValue(mediaOverview(true));
    expect(await render("media")).toContain("Media is read-only here for now");
  });

  it("when the project's media can't be read: says so if media is available, else shows no tab", async () => {
    mocks.listProjectMedia.mockRejectedValue(new Error("db down"));
    expect(await render("media")).not.toMatch(MEDIA_TRIGGER);
    expect(mocks.logger.warn).toHaveBeenCalledWith("media.project_overview_failed", expect.objectContaining({ projectId: PROJECT_ID }));

    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    const html = await render("media");
    expect(html).toMatch(MEDIA_TRIGGER);
    expect(html.replace(/&#x27;/g, "'")).toContain("We couldn't load this project's media. Please refresh to try again.");
    // The other tabs are unaffected.
    expect(await render("stories")).toMatch(/href="\/dashboard\/stories\/b"/);
  });

  it("reads no media for a project that isn't the user's", async () => {
    await expect(
      ProjectPage({
        params: Promise.resolve({ id: "00000000-0000-4000-8000-0000000000ff" }),
        searchParams: Promise.resolve({ tab: "media" }),
      } as Parameters<typeof ProjectPage>[0]),
    ).rejects.toThrow();
    expect(mocks.listProjectMedia).not.toHaveBeenCalled();
    expect(mocks.getAvailability).not.toHaveBeenCalled();
  });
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
