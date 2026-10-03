import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const insert = vi.fn();
  const rpc = vi.fn();
  return {
    after: vi.fn(),
    insert,
    rpc,
    from: vi.fn(() => ({ insert })),
    createAdminClient: vi.fn(),
    isAdminClientConfigured: vi.fn(),
  };
});

vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
  isAdminClientConfigured: mocks.isAdminClientConfigured,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import * as analyticsRoute from "@/app/api/analytics/route";
import { ANALYTICS_SINKS, track, trackPageView } from "@/lib/analytics";
import { COUNTED_PAGES } from "@/lib/analytics/pages";
import { PUBLISHED_TOOLS, toolPath } from "@/lib/content/tools";
import { PUBLIC_ROUTES } from "@/lib/seo";
import { logger } from "@/lib/logger";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

/** Outside a request scope next/server's after() throws synchronously. */
function outsideRequest() {
  mocks.after.mockImplementation(() => {
    throw new Error("`after` was called outside a request scope.");
  });
}

/** Inside a request: after() queues the task; run them with flush(). */
function insideRequest() {
  const queued: Array<() => Promise<void>> = [];
  mocks.after.mockImplementation((task: () => Promise<void>) => {
    queued.push(task);
  });
  return { queued, flush: () => Promise.all(queued.map((task) => task())) };
}

beforeEach(() => {
  vi.clearAllMocks();
  outsideRequest();
  mocks.isAdminClientConfigured.mockReturnValue(true);
  mocks.createAdminClient.mockReturnValue({ from: mocks.from, rpc: mocks.rpc });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.rpc.mockResolvedValue({ data: true, error: null });
});

describe("track", () => {
  it("records a valid event through every sink: a log line and an analytics_events row", async () => {
    await track("checkout_started", { userId: USER, properties: { plan: "pro" } });

    expect(ANALYTICS_SINKS).toEqual(["log", "database"]);
    expect(logger.info).toHaveBeenCalledWith("analytics.checkout_started", { userId: USER, properties: { plan: "pro" } });
    expect(mocks.from).toHaveBeenCalledWith("analytics_events");
    expect(mocks.insert).toHaveBeenCalledWith({
      event: "checkout_started",
      user_id: USER,
      properties: { plan: "pro" },
      occurred_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
  });

  it("defaults missing properties to an empty object for events without properties", async () => {
    await track("project_created", { userId: USER });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ event: "project_created", properties: {} }));
  });

  it("runs after the response inside a request (and returns before the write)", async () => {
    const request = insideRequest();

    await track("episode_edited", { userId: USER });
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.insert).not.toHaveBeenCalled();

    await request.flush();
    expect(mocks.insert).toHaveBeenCalledTimes(1);
  });

  it("drops events with an invalid user id", async () => {
    await track("project_created", { userId: "not-a-uuid" });
    expect(logger.warn).toHaveBeenCalledWith("analytics.invalid_event", {
      event: "project_created",
      problem: "invalid_user_id",
    });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("drops unknown events and anonymous events", async () => {
    await track("made_up_event" as "signup", { userId: USER, properties: { method: "email" } });
    await track("page_viewed" as "signup", { userId: USER, properties: { method: "email" } });
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("drops events whose properties don't match the catalog, logging field names but never values", async () => {
    await track("checkout_started", {
      userId: USER,
      properties: { plan: "pro", email: "someone@example.com" } as { plan: "pro" },
    });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("analytics.invalid_event", {
      event: "checkout_started",
      problem: "invalid_properties",
      fields: ["email"],
    });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("someone@example.com");
  });

  it("never throws when the database write fails", async () => {
    mocks.insert.mockResolvedValue({ error: { message: "relation does not exist", code: "42P01" } });
    await expect(track("project_created", { userId: USER })).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      "analytics.sink_failed",
      expect.objectContaining({ event: "project_created", sink: "database" }),
    );
    // The log sink still recorded the event.
    expect(logger.info).toHaveBeenCalledWith("analytics.project_created", expect.anything());
  });

  it("never throws when the client can't be created or a sink throws synchronously", async () => {
    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });
    vi.mocked(logger.info).mockImplementationOnce(() => {
      throw new Error("log drain down");
    });
    await expect(track("project_created", { userId: USER })).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it("never throws when the deferred task fails inside a request", async () => {
    const request = insideRequest();
    mocks.insert.mockRejectedValue(new Error("network down"));
    await track("project_created", { userId: USER });
    await expect(request.flush()).resolves.toBeDefined();
    expect(logger.error).toHaveBeenCalledWith("analytics.sink_failed", expect.objectContaining({ sink: "database" }));
  });

  it("only logs when the service-role client isn't configured", async () => {
    mocks.isAdminClientConfigured.mockReturnValue(false);
    await track("project_created", { userId: USER });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("analytics.project_created", expect.anything());
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("trackPageView", () => {
  const TOOL_PAGE = toolPath(PUBLISHED_TOOLS[0].slug);

  it("counts public pages that exist, per path", async () => {
    await trackPageView(TOOL_PAGE);
    expect(mocks.rpc).toHaveBeenCalledWith("increment_analytics_count", {
      p_event: "page_viewed",
      p_path: TOOL_PAGE,
    });
    expect(logger.info).toHaveBeenCalledWith("analytics.page_viewed", { path: TOOL_PAGE });
  });

  it("counts exactly the home page, the tools index and each published tool page (the sitemap's routes)", async () => {
    expect([...COUNTED_PAGES].sort()).toEqual(PUBLIC_ROUTES.map((route) => route.path).sort());
    for (const path of COUNTED_PAGES) await trackPageView(path);
    expect(mocks.rpc.mock.calls.map(([, args]) => (args as { p_path: string }).p_path)).toEqual([...COUNTED_PAGES]);
  });

  it("never sends a slug-shaped but unpublished tool path to the database", async () => {
    await trackPageView("/tools/hook-generator");
    await trackPageView("/tools/episode-length-calculator/");
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("still counts real pages after a flood of made-up paths (they can't fill the daily distinct-path cap)", async () => {
    // The database counts at most 500 distinct paths per day (increment_analytics_count).
    const stored = new Set<string>();
    mocks.rpc.mockImplementation(async (_fn: string, { p_path }: { p_path: string }) => {
      if (!stored.has(p_path) && stored.size >= 500) return { data: false, error: null };
      stored.add(p_path);
      return { data: true, error: null };
    });

    for (let i = 0; i < 1000; i += 1) await trackPageView(`/tools/made-up-${i}`);
    expect(mocks.rpc).not.toHaveBeenCalled();

    await trackPageView(TOOL_PAGE);
    await trackPageView("/");
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(await mocks.rpc.mock.results[0].value).toEqual({ data: true, error: null });
    expect([...stored]).toEqual([TOOL_PAGE, "/"]);
  });

  it("the beacon endpoint stores only real pages, whatever paths it is sent", async () => {
    const post = (path: string) =>
      analyticsRoute.POST(
        new Request("http://localhost:3000/api/analytics", {
          method: "POST",
          body: JSON.stringify({ path }),
          headers: { "Content-Type": "application/json" },
        }),
      );
    for (let i = 0; i < 100; i += 1) expect((await post(`/tools/junk-${i}`)).status).toBe(204);
    expect(mocks.rpc).not.toHaveBeenCalled();

    await post(`${TOOL_PAGE}/`);
    expect(mocks.rpc.mock.calls).toEqual([["increment_analytics_count", { p_event: "page_viewed", p_path: TOOL_PAGE }]]);
  });

  it("normalizes a trailing slash", async () => {
    await trackPageView("/tools/");
    expect(mocks.rpc).toHaveBeenCalledWith("increment_analytics_count", { p_event: "page_viewed", p_path: "/tools" });
  });

  it.each([
    "/dashboard",
    "/login",
    "/signup",
    "/api/analytics",
    "/billing/success",
    "/?email=someone@example.com",
    "/tools/x?ref=abc",
    "/tools/Upper",
    "/tools/a/b",
    "https://evil.example/",
    "",
    "/".repeat(200),
    42,
    null,
  ])("ignores %s", async (path) => {
    await trackPageView(path);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("never throws when counting fails", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    await expect(trackPageView("/")).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith("analytics.sink_failed", expect.objectContaining({ event: "page_viewed" }));
  });
});
