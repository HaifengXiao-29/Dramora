import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CHEAPEST_AI_RUN_COST, cannotAffordAnyAIRun } from "@/components/dashboard/credit-costs";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { CREDIT_COSTS } from "@/lib/config/credits";
import type { StorySummary } from "@/lib/db/stories";

/*
 * The dashboard as the server renders it: the Credits card says when no new
 * AI run can start (below the cheapest one, from the credit config) with the
 * server-decided way to more credits, and story badges use the same labels as
 * the Stories list.
 */

const mocks = vi.hoisted(() => ({
  getCreditSummary: vi.fn(),
  getCreditTopUpPath: vi.fn(),
  listStories: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: "user-1", email: "writer@example.com" } })),
}));
vi.mock("@/lib/db/profiles", () => ({ getCurrentProfile: vi.fn(async () => ({ displayName: "Mara" })) }));
vi.mock("@/lib/db/projects", () => ({ countProjects: vi.fn(async () => 0), getProjects: vi.fn(async () => []) }));
vi.mock("@/lib/db/credits", () => ({ getCreditSummary: mocks.getCreditSummary }));
vi.mock("@/lib/db/billing", () => ({
  getBillingState: vi.fn(async () => ({
    subscription: null,
    effectivePlanId: "free",
    subscribedPlanId: null,
    unknownPlan: false,
    available: true,
  })),
}));
vi.mock("@/lib/db/analyses", () => ({ listAnalyses: vi.fn(async () => ({ items: [], nextCursor: null })) }));
vi.mock("@/lib/db/stories", () => ({ listStories: mocks.listStories }));
// The getting-started guide is complete (renders nothing), so only the cards below are under test.
vi.mock("@/lib/db/onboarding", () => ({
  getOnboardingFacts: vi.fn(async () => ({
    hasProject: true,
    hasAnalysis: true,
    draftStoryId: null,
    generatedStoryId: "s",
    outlinedStoryId: "s",
    hasEpisodeScript: true,
  })),
}));
vi.mock("@/lib/billing/credit-path.server", () => ({ getCreditTopUpPath: mocks.getCreditTopUpPath }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { default: DashboardPage } = await import("@/app/(app)/dashboard/page");

/** Names exactly the runs the threshold covers (a one-scene rewrite on an existing script may still be affordable). */
const LOW_BALANCE = "Not enough credits for a new analysis, story or episode script.";

async function render(): Promise<string> {
  const page = await DashboardPage();
  return renderToStaticMarkup(page as ReactElement).replace(/&#x27;/g, "'");
}

function story(id: string, hasVersion: boolean): StorySummary {
  return {
    id,
    title: `Story ${id}`,
    premisePreview: "",
    genre: null,
    platform: null,
    episodeCount: 10,
    projectId: null,
    hasVersion,
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-01T10:00:00Z",
  };
}

const ready = (balance: number) => ({ status: "ready", balance, lifetimeCredits: 100 });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCreditSummary.mockResolvedValue(ready(100));
  mocks.getCreditTopUpPath.mockResolvedValue({ kind: "upgrade" } satisfies CreditTopUpPath);
  mocks.listStories.mockResolvedValue({ items: [], nextCursor: null });
});

describe("cheapest AI run", () => {
  it("is the cheapest of an analysis, a story and an episode script, from the credit config", () => {
    expect(CHEAPEST_AI_RUN_COST).toBe(
      Math.min(CREDIT_COSTS.ANALYZE_DRAMA, CREDIT_COSTS.GENERATE_STORY, CREDIT_COSTS.GENERATE_EPISODE_SCRIPT),
    );
    expect(cannotAffordAnyAIRun(CHEAPEST_AI_RUN_COST - 1)).toBe(true);
    expect(cannotAffordAnyAIRun(0)).toBe(true);
    expect(cannotAffordAnyAIRun(CHEAPEST_AI_RUN_COST)).toBe(false);
  });
});

describe("dashboard Credits card", () => {
  it("says when no AI run can start, with the way to more credits, and keeps View usage", async () => {
    mocks.getCreditSummary.mockResolvedValue(ready(CHEAPEST_AI_RUN_COST - 1));
    const html = await render();
    expect(html).toContain(LOW_BALANCE);
    expect(html).toMatch(
      /Not enough credits for a new analysis, story or episode script\. Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\./,
    );
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/credits"[^>]*>View usage<\/a>/);
    expect(mocks.getCreditTopUpPath).toHaveBeenCalledTimes(1);
  });

  it.each<[CreditTopUpPath, string]>([
    [{ kind: "manage" }, "Your subscription needs attention before you can change plans"],
    [{ kind: "renewal", planId: "studio", on: null }, "You're on the largest plan (Studio)"],
    [{ kind: "unavailable" }, "More credits can't be added right now; your saved work stays available."],
  ])("follows the server's top-up path %o", async (path, followUp) => {
    mocks.getCreditSummary.mockResolvedValue(ready(0));
    mocks.getCreditTopUpPath.mockResolvedValue(path);
    const html = await render();
    expect(html).toContain(`${LOW_BALANCE} ${followUp}`);
    expect(html).not.toContain("Add credits with a plan to continue");
  });

  it("doesn't claim that no AI run at all is possible: follow-up edits on existing results may cost less", async () => {
    // A balance that still pays for the cheapest follow-up (a one-scene rewrite) but no new run.
    const followUp = Math.min(
      CREDIT_COSTS.REGENERATE_EPISODE_SCENE,
      CREDIT_COSTS.REGENERATE_STORY_CHARACTER,
      CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE,
    );
    expect(followUp).toBeLessThan(CHEAPEST_AI_RUN_COST);
    mocks.getCreditSummary.mockResolvedValue(ready(followUp));
    const html = await render();
    expect(html).toContain(LOW_BALANCE);
    expect(html).not.toMatch(/not enough credits for an? AI run/i);
  });

  it("says nothing extra when the balance covers the cheapest run", async () => {
    mocks.getCreditSummary.mockResolvedValue(ready(CHEAPEST_AI_RUN_COST));
    const html = await render();
    expect(html).not.toContain(LOW_BALANCE);
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/credits"[^>]*>View usage<\/a>/);
  });

  it("says nothing extra when the balance can't be read", async () => {
    mocks.getCreditSummary.mockResolvedValue({ status: "unavailable" });
    const html = await render();
    expect(html).toContain("Unavailable");
    expect(html).not.toContain(LOW_BALANCE);
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/credits"[^>]*>View usage<\/a>/);
  });
});

describe("dashboard Recent stories", () => {
  it("labels a story with nothing generated yet Draft, as the Stories list does", async () => {
    mocks.listStories.mockResolvedValue({ items: [story("a", false), story("b", true)], nextCursor: null });
    const html = await render();
    expect(html).not.toContain("Brief only");
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/stories\/a"[^>]*>.*?Draft<\/span><\/a>/);
    expect(html).toMatch(/<a[^>]*href="\/dashboard\/stories\/b"[^>]*>.*?Generated<\/span><\/a>/);
  });
});
