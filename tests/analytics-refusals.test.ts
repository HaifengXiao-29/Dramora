import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Refused AI submissions can't grow analytics_events: the real actions and the
 * real track() (log + database sinks) over a fake service-role client whose
 * consume_rate_limit behaves like the database's.
 */

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  rpc: vi.fn(),
  analyze: vi.fn(),
  generateStory: vi.fn(),
  generateEpisode: vi.fn(),
}));

vi.mock("server-only", () => ({}));
// Outside a request scope: track() records right away instead of after the response.
vi.mock("next/server", () => ({
  after: () => {
    throw new Error("`after` was called outside a request scope.");
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/session", () => ({
  getAuthContext: async () => ({ user: { id: USER, email: "a@example.com" }, supabase: {} }),
}));
vi.mock("@/lib/db/projects", () => ({ getProject: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({
  isAdminClientConfigured: () => true,
  createAdminClient: () => ({ from: () => ({ insert: mocks.insert }), rpc: mocks.rpc }),
}));
vi.mock("@/lib/analyzer/service", () => ({ getAnalyzerService: () => ({ analyze: mocks.analyze }) }));
vi.mock("@/lib/stories/service", () => ({ getStoryService: () => ({ generate: mocks.generateStory }) }));
vi.mock("@/lib/episodes/service", () => ({ getEpisodeService: () => ({ generate: mocks.generateEpisode }) }));

import { analyzeDrama } from "@/lib/analyzer/actions";
import { AnalyzerError } from "@/lib/analyzer/errors";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { generateEpisodeAction } from "@/lib/episodes/actions";
import { EpisodeError } from "@/lib/episodes/errors";
import { generateStoryAction } from "@/lib/stories/actions";
import { StoryError } from "@/lib/stories/errors";
import { SAMPLE_SOURCE } from "@/tests/support/drama-source";

function formData(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const analyzeForm = () =>
  formData({
    requestId: crypto.randomUUID(),
    projectId: "",
    title: "Rain",
    sourceKind: "transcript",
    genre: "romance",
    sourceText: SAMPLE_SOURCE,
  });

const storyForm = () =>
  formData({
    requestId: crypto.randomUUID(),
    storyId: crypto.randomUUID(),
    baseVersionId: "",
    operation: "outline",
    target: "",
    direction: "",
  });

const episodeForm = () =>
  formData({
    requestId: crypto.randomUUID(),
    storyId: crypto.randomUUID(),
    episodeNumber: "3",
    baseVersionId: "",
    operation: "episode",
    target: "",
    direction: "",
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.insert.mockResolvedValue({ error: null });
  // consume_rate_limit as the database runs it: per (bucket, subject), up to p_limit.
  const counts = new Map<string, number>();
  mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "consume_rate_limit") return { data: null, error: { message: `unexpected rpc ${fn}` } };
    const key = `${String(args.p_bucket)}|${String(args.p_subject)}`;
    const used = counts.get(key) ?? 0;
    if (used + Number(args.p_cost) > Number(args.p_limit)) return { data: false, error: null };
    counts.set(key, used + Number(args.p_cost));
    return { data: true, error: null };
  });
});

describe("refused AI submissions and analytics_events", () => {
  it("a flood of refusals that started nothing writes no rows (analyzer, story and episode tools)", async () => {
    mocks.analyze.mockRejectedValue(new AnalyzerError("ATTEMPT_LIMIT"));
    mocks.generateStory.mockRejectedValue(new StoryError("STORY_NOT_FOUND"));
    mocks.generateEpisode.mockRejectedValue(new EpisodeError("EPISODE_CHANGED"));

    for (let i = 0; i < 20; i += 1) {
      expect(await analyzeDrama({ status: "idle" }, analyzeForm())).toMatchObject({ status: "error", retryable: false });
      expect(await generateStoryAction({ status: "idle" }, storyForm())).toMatchObject({ status: "error", retryable: false });
      expect(await generateEpisodeAction({ status: "idle" }, episodeForm())).toMatchObject({
        status: "error",
        retryable: false,
      });
    }

    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refusals that are still recorded (insufficient credits) stop at the per-user daily backstop", async () => {
    mocks.analyze.mockRejectedValue(new AnalyzerError("INSUFFICIENT_CREDITS"));
    const { limit } = RATE_LIMITS.analyticsEvents;

    // Each recorded refusal writes two events (started + failed).
    for (let i = 0; i < limit / 2 + 50; i += 1) await analyzeDrama({ status: "idle" }, analyzeForm());

    expect(mocks.insert).toHaveBeenCalledTimes(limit);
    expect(mocks.insert.mock.calls.map(([row]) => (row as { event: string }).event).slice(0, 2)).toEqual([
      "analyzer_started",
      "analyzer_failed",
    ]);
  });
});
