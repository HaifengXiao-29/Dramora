import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import type { AnalysisDetail } from "@/lib/db/analyses";

/*
 * The analyzer pages as the server renders them: the "not enough credits"
 * follow-up comes from the server-decided top-up path, "Try again" (?retry=)
 * restores only a failed analysis and "Run again" (?rerun=) only a completed
 * one, saying that it is a new, separately charged analysis.
 */

const USER_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "00000000-0000-4000-8000-0000000000aa";
const FAILED_ID = "00000000-0000-4000-8000-0000000000f1";
const COMPLETED_ID = "00000000-0000-4000-8000-0000000000c1";
const PROCESSING_ID = "00000000-0000-4000-8000-0000000000b1";

const mocks = vi.hoisted(() => ({
  getAnalysis: vi.fn(),
  readAnalysis: vi.fn(),
  listAnalyses: vi.fn(),
  getProjects: vi.fn(),
  getProject: vi.fn(),
  getCreditSummary: vi.fn(),
  getCreditTopUpPath: vi.fn(),
  settleUnfinished: vi.fn(),
  isAIConfigured: vi.fn(() => true),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: USER_ID, email: "writer@example.com" } })),
}));
vi.mock("@/lib/analyzer/actions", () => ({ analyzeDrama: vi.fn() }));
vi.mock("@/lib/analyzer/history-actions", () => ({ loadMoreAnalyses: vi.fn() }));
vi.mock("@/lib/analyzer/service", () => ({
  getAnalyzerService: () => ({ settleUnfinished: mocks.settleUnfinished }),
}));
vi.mock("@/lib/ai/config", () => ({ isAIConfigured: mocks.isAIConfigured }));
vi.mock("@/lib/db/analyses", () => ({
  getAnalysis: mocks.getAnalysis,
  readAnalysis: mocks.readAnalysis,
  listAnalyses: mocks.listAnalyses,
}));
vi.mock("@/lib/db/projects", () => ({ getProjects: mocks.getProjects, getProject: mocks.getProject }));
vi.mock("@/lib/db/credits", () => ({ getCreditSummary: mocks.getCreditSummary }));
vi.mock("@/lib/billing/credit-path.server", () => ({ getCreditTopUpPath: mocks.getCreditTopUpPath }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// Polls with the router while an analysis runs; not part of what these tests render.
vi.mock("@/components/analyzer/processing-state", () => ({ ProcessingState: () => null }));

const { default: AnalyzerPage } = await import("@/app/(app)/dashboard/analyzer/page");
const { default: AnalysisPage } = await import("@/app/(app)/dashboard/analyzer/[id]/page");

const COST = formatCredits(CREDIT_COSTS.ANALYZE_DRAMA);

function analysis(id: string, status: AnalysisDetail["status"], extra: Partial<AnalysisDetail> = {}): AnalysisDetail {
  return {
    id,
    title: "Signed in Rain",
    projectId: PROJECT_ID,
    sourceKind: "transcript",
    genre: "romance",
    sourcePreview: "INT. OFFICE",
    sourceChars: 600,
    status,
    creditsCharged: CREDIT_COSTS.ANALYZE_DRAMA,
    creditsRefunded: status === "failed",
    createdAt: "2026-10-01T10:00:00Z",
    sourceText: "INT. OFFICE — NIGHT. The source text of the original analysis.",
    errorCode: status === "failed" ? "PROVIDER_ERROR" : null,
    completedAt: status === "completed" ? "2026-10-01T10:01:00Z" : null,
    updatedAt: "2026-10-01T10:01:00Z",
    analysis: null,
    ...extra,
  };
}

const ANALYSES: Record<string, AnalysisDetail> = {
  [FAILED_ID]: analysis(FAILED_ID, "failed"),
  [COMPLETED_ID]: analysis(COMPLETED_ID, "completed"),
  // Still running (not stale), so the page doesn't try to settle it.
  [PROCESSING_ID]: analysis(PROCESSING_ID, "processing", { updatedAt: new Date().toISOString() }),
};

/** Decodes the entities React escapes in text. */
function decode(html: string): string {
  return html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

async function renderAnalyzer(searchParams: Record<string, string | string[]> = {}): Promise<string> {
  const page = await AnalyzerPage({
    params: Promise.resolve({}),
    searchParams: Promise.resolve(searchParams),
  } as Parameters<typeof AnalyzerPage>[0]);
  return decode(renderToStaticMarkup(page as ReactElement));
}

async function renderAnalysis(id: string): Promise<string> {
  const page = await AnalysisPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({}),
  } as Parameters<typeof AnalysisPage>[0]);
  return decode(renderToStaticMarkup(page as ReactElement));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isAIConfigured.mockReturnValue(true);
  mocks.getAnalysis.mockImplementation(async (id: string) => ANALYSES[id] ?? null);
  mocks.readAnalysis.mockImplementation(async (id: string) => ANALYSES[id] ?? null);
  mocks.listAnalyses.mockResolvedValue({ items: [], nextCursor: null });
  mocks.getProjects.mockResolvedValue([{ id: PROJECT_ID, name: "Rain project" }]);
  mocks.getProject.mockImplementation(async (id: string) => (id === PROJECT_ID ? { id, name: "Rain project" } : null));
  mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 100, lifetimeCredits: 100 });
  mocks.getCreditTopUpPath.mockResolvedValue({ kind: "upgrade" } satisfies CreditTopUpPath);
  mocks.settleUnfinished.mockResolvedValue(undefined);
});

describe("analyzer: not enough credits", () => {
  const LEAD = `An analysis costs ${COST} credits and you have 4.`;

  beforeEach(() => {
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
  });

  it("keeps its lead sentence and points free users at the plans", async () => {
    const html = await renderAnalyzer();
    expect(html).toContain("Not enough credits");
    expect(html).toContain(LEAD);
    expect(html).toMatch(/Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\./);
    expect(mocks.getCreditTopUpPath).toHaveBeenCalledTimes(1);
  });

  it.each<[CreditTopUpPath, string]>([
    [{ kind: "manage" }, "Your subscription needs attention before you can change plans"],
    [{ kind: "renewal", planId: "studio", on: "2026-11-01T00:00:00Z" }, "You're on the largest plan (Studio)"],
    [{ kind: "unavailable" }, "More credits can't be added right now; your saved work stays available."],
  ])("follows the server's top-up path %o", async (path, followUp) => {
    mocks.getCreditTopUpPath.mockResolvedValue(path);
    const html = await renderAnalyzer();
    expect(html).toContain(LEAD);
    expect(html).toContain(followUp);
    expect(html).not.toContain("Add credits with a plan to continue");
  });

  it("isn't shown when the balance covers an analysis", async () => {
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: CREDIT_COSTS.ANALYZE_DRAMA, lifetimeCredits: 100 });
    const html = await renderAnalyzer();
    expect(html).not.toContain("Not enough credits");
    expect(html).not.toContain("view plans");
  });
});

describe("analyzer: prefilling from an earlier analysis", () => {
  const SOURCE = ANALYSES[COMPLETED_ID].sourceText;

  it("restores a failed analysis for ?retry=", async () => {
    const html = await renderAnalyzer({ retry: FAILED_ID });
    expect(html).toContain("We restored the text from your failed analysis.");
    expect(html).toContain(SOURCE);
    expect(html).toContain('value="Signed in Rain"');
    expect(html).toContain(`<input type="hidden" name="projectId" value="${PROJECT_ID}"/>`);
    expect(html).toContain('<input type="hidden" name="sourceKind" value="transcript"/>');
    expect(html).toContain('<input type="hidden" name="genre" value="romance"/>');
    expect(html).not.toContain("Running it again is a new analysis");
  });

  it("copies a completed analysis for ?rerun=, saying it's a new, charged analysis", async () => {
    const html = await renderAnalyzer({ rerun: COMPLETED_ID });
    expect(html).toContain("We copied the details and text of “Signed in Rain”.");
    expect(html).toContain(`Running it again is a new analysis that costs ${COST} credits`);
    expect(html).toContain("the earlier one stays in your history");
    expect(html).toContain(SOURCE);
    expect(html).toContain('value="Signed in Rain"');
    expect(html).toContain(`<input type="hidden" name="projectId" value="${PROJECT_ID}"/>`);
    expect(html).toContain('<input type="hidden" name="sourceKind" value="transcript"/>');
    expect(html).toContain('<input type="hidden" name="genre" value="romance"/>');
    expect(html).not.toContain("We restored the text from your failed analysis.");
    expect(mocks.getAnalysis).toHaveBeenCalledWith(COMPLETED_ID);
  });

  it.each([
    ["retry", COMPLETED_ID],
    ["retry", PROCESSING_ID],
    ["rerun", FAILED_ID],
    ["rerun", PROCESSING_ID],
    ["rerun", "00000000-0000-4000-8000-00000000dead"],
  ])("ignores ?%s= for an analysis it doesn't apply to (%s)", async (param, id) => {
    const html = await renderAnalyzer({ [param]: id });
    expect(html).not.toContain("We restored the text");
    expect(html).not.toContain("We copied the details");
    expect(html).not.toContain(SOURCE);
    expect(html).toContain('<input type="hidden" name="projectId" value=""/>');
  });

  it("prefers ?retry= when both are present, and reads only the first value", async () => {
    const both = await renderAnalyzer({ retry: FAILED_ID, rerun: COMPLETED_ID });
    expect(both).toContain("We restored the text from your failed analysis.");
    expect(mocks.getAnalysis).toHaveBeenCalledTimes(1);
    expect(mocks.getAnalysis).toHaveBeenCalledWith(FAILED_ID);

    const repeated = await renderAnalyzer({ rerun: [COMPLETED_ID, FAILED_ID] });
    expect(repeated).toContain("We copied the details");
  });

  it("drops a project that is no longer the user's", async () => {
    mocks.getProjects.mockResolvedValue([]);
    const html = await renderAnalyzer({ rerun: COMPLETED_ID });
    expect(html).toContain("We copied the details");
    expect(html).toContain('<input type="hidden" name="projectId" value=""/>');
  });

  it("still renders the form when the earlier analysis can't be read", async () => {
    mocks.getAnalysis.mockRejectedValue(new Error("db down"));
    const html = await renderAnalyzer({ rerun: COMPLETED_ID });
    expect(html).not.toContain("We copied the details");
    expect(html).toContain(`Analyze drama · ${COST} credits`);
  });
});

describe("analysis result page", () => {
  it("offers Run again on a completed analysis, with its cost", async () => {
    const html = await renderAnalysis(COMPLETED_ID);
    expect(html).toMatch(
      new RegExp(`<a[^>]*href="/dashboard/analyzer\\?rerun=${COMPLETED_ID}"[^>]*>.*?Run again · ${COST} credits`),
    );
    expect(html).toContain("(a new analysis)");
    expect(html).not.toContain("Try again");
    // The other actions stay.
    expect(html).toContain(`href="/dashboard/analyzer?project=${PROJECT_ID}"`);
  });

  it("keeps Try again (and no Run again) on a failed analysis", async () => {
    const html = await renderAnalysis(FAILED_ID);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/dashboard/analyzer\\?retry=${FAILED_ID}"[^>]*>.*?Try again`));
    expect(html).not.toContain("Run again");
    expect(html).not.toContain("?rerun=");
  });

  it("offers neither while the analysis is running", async () => {
    const html = await renderAnalysis(PROCESSING_ID);
    expect(html).not.toContain("Run again");
    expect(html).not.toContain("?rerun=");
    expect(html).not.toContain("?retry=");
  });
});
