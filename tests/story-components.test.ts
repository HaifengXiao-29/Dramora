import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { StoryOperation } from "@/lib/config/stories";
import type { StoryVersionSummary } from "@/lib/db/stories";

/*
 * Story Generator components on their own: "Try again" reruns the failed
 * generation (same operation and target, its direction prefilled) as a new
 * request; the "not enough credits" alert follows the server's top-up path;
 * outline-entry labels never read as the episode's script; and which scripts
 * the page lists outside the outline.
 */

const dialogs = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/stories/actions", () => ({ generateStoryAction: vi.fn() }));

// FailedGeneration's dialog, captured: its props are the retry's wiring.
vi.mock("@/components/stories/generate-dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/stories/generate-dialog")>();
  return {
    ...actual,
    GenerateDialog: (props: Record<string, unknown>) => {
      dialogs.props.push(props);
      return createElement("button", { type: "button" }, String(props.triggerLabel));
    },
  };
});

const { FailedGeneration } = await import("@/components/stories/failed-generation");
const { InsufficientCreditsAlert } = await import("@/components/stories/generate-dialog");
const { generatingLabel, retryCopy, versionChangeLabel } = await import("@/components/stories/labels");
const { scriptsOutsideOutline } = await import("@/components/stories/episode-script-list");

function failed(kind: StoryOperation, target: number | null, extra: Partial<StoryVersionSummary> = {}): StoryVersionSummary {
  return {
    id: "00000000-0000-4000-8000-0000000000f1",
    kind,
    target,
    versionNumber: null,
    baseVersionId: "00000000-0000-4000-8000-0000000000b1",
    status: "failed",
    errorCode: "TIMEOUT",
    direction: "Make the rival sympathetic.",
    creditsCharged: 5,
    creditsRefunded: true,
    createdAt: "2026-10-06T10:00:00.000Z",
    updatedAt: "2026-10-06T10:00:00.000Z",
    completedAt: null,
    ...extra,
  };
}

function decode(html: string): string {
  return html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

beforeEach(() => {
  dialogs.props = [];
});

describe("FailedGeneration: Try again", () => {
  it("reruns the same operation and target as a new request, prefilled with the failed direction", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(FailedGeneration, {
          version: failed("character", 1),
          characterNames: ["Mara", "Elias"],
          hasOutline: true,
          episodeCount: 10,
          retryCost: 5,
        }),
      ),
    );

    expect(html).toContain("Rewriting Elias: The generation took too long and was stopped.");
    expect(dialogs.props).toHaveLength(1);
    expect(dialogs.props[0]).toMatchObject({
      operation: "character",
      target: 1,
      cost: 5,
      instance: "retry",
      fresh: true,
      initialDirection: "Make the rival sympathetic.",
      triggerLabel: "Try again",
      title: "Try regenerating Elias again?",
      confirmLabel: "Regenerate character",
    });
    expect(String(dialogs.props[0].description)).toContain("This is a new generation");
  });

  it("has no target for a story or an outline, and no direction when the attempt had none", () => {
    renderToStaticMarkup(
      createElement(FailedGeneration, {
        version: failed("outline", null, { direction: null }),
        characterNames: [],
        hasOutline: false,
        episodeCount: 10,
        retryCost: 20,
      }),
    );
    expect(dialogs.props[0]).toMatchObject({ operation: "outline", target: undefined, cost: 20, initialDirection: null });
  });

  it("warns, like Regenerate story, that retrying it starts a new outline when the story has one", () => {
    const render = (hasOutline: boolean) => {
      dialogs.props = [];
      renderToStaticMarkup(
        createElement(FailedGeneration, {
          version: failed("story", null),
          characterNames: [],
          hasOutline,
          episodeCount: 10,
          retryCost: 20,
        }),
      );
      return String(dialogs.props[0].description);
    };
    expect(render(true)).toContain(
      "This starts a new episode outline — the current story and its outline stay in the version history.",
    );
    expect(render(false)).toContain("The current version stays in the version history.");
    expect(render(false)).not.toContain("new episode outline");
  });

  it("says how many episodes a retried outline plans (the count sets its cost)", () => {
    renderToStaticMarkup(
      createElement(FailedGeneration, {
        version: failed("outline", null),
        characterNames: [],
        hasOutline: true,
        episodeCount: 12,
        retryCost: 40,
      }),
    );
    expect(dialogs.props[0]).toMatchObject({ confirmLabel: "Regenerate outline", cost: 40 });
    expect(String(dialogs.props[0].description)).toContain("Writes a new 12-episode outline for the current story.");
  });

  it("offers nothing to click when it can't be retried from here", () => {
    const html = renderToStaticMarkup(
      createElement(FailedGeneration, { version: failed("episode", 4), characterNames: [], hasOutline: true, episodeCount: 10 }),
    );
    expect(dialogs.props).toHaveLength(0);
    expect(html).toContain("you can try again");
  });
});

describe("InsufficientCreditsAlert", () => {
  const render = (path: CreditTopUpPath) =>
    decode(renderToStaticMarkup(createElement(InsufficientCreditsAlert, { id: "x", cost: 20, balance: 4, creditPath: path })));

  it("keeps its lead sentence and follows the server's top-up path", () => {
    expect(render({ kind: "upgrade" })).toMatch(
      /This costs 20 credits and you have 4 credits\. Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\./,
    );
    expect(render({ kind: "manage" })).toContain("Your subscription needs attention before you can change plans");
    expect(render({ kind: "renewal", planId: "studio", on: null })).toContain("You're on the largest plan (Studio)");
    const unavailable = render({ kind: "unavailable" });
    expect(unavailable).toContain(
      "This costs 20 credits and you have 4 credits. More credits can't be added right now; your saved work stays available.",
    );
    expect(unavailable).not.toContain("view plans");
  });
});

const CONTEXT = { hasOutline: true, episodeCount: 10 };

describe("outline entry labels", () => {
  it("names regenerating an outline row as the outline entry, never the episode or its script", () => {
    const version = { kind: "episode" as const, target: 4, baseVersionId: "v" };
    expect(versionChangeLabel(version)).toBe("Regenerated outline entry: episode 4");
    expect(generatingLabel(version)).toBe("Rewriting the outline entry for episode 4");
    expect(retryCopy(version, [], CONTEXT)).toMatchObject({
      title: "Try regenerating the outline entry for episode 4 again?",
      confirmLabel: "Regenerate outline entry",
    });
    expect(retryCopy(version, [], CONTEXT).description).toContain("its script isn't changed");
  });

  it("titles a retried story as generating or regenerating, like the original attempt", () => {
    const first = retryCopy({ kind: "story", target: null, baseVersionId: null }, [], { hasOutline: false, episodeCount: 10 });
    expect(first.confirmLabel).toBe("Generate story");
    expect(first.description).toContain("The episode outline is the next step.");
    expect(retryCopy({ kind: "story", target: null, baseVersionId: "v" }, [], CONTEXT).confirmLabel).toBe("Regenerate story");
  });

  it("describes a retried outline with the brief's episode count, as generating or regenerating", () => {
    const outline = { kind: "outline" as const, target: null, baseVersionId: "v" };
    expect(retryCopy(outline, [], { hasOutline: false, episodeCount: 8 })).toMatchObject({ confirmLabel: "Generate outline" });
    expect(retryCopy(outline, [], { hasOutline: false, episodeCount: 8 }).description).toMatch(/^Plans 8 episodes — /);
    expect(retryCopy(outline, [], { hasOutline: true, episodeCount: 8 }).description).toMatch(
      /^Writes a new 8-episode outline for the current story\. /,
    );
  });
});

describe("scriptsOutsideOutline", () => {
  const scripts = [
    { episodeNumber: 12, hasScript: true, processing: false, updatedAt: "t" },
    { episodeNumber: 2, hasScript: true, processing: false, updatedAt: "t" },
    { episodeNumber: 5, hasScript: false, processing: true, updatedAt: "t" },
    // A first script that failed: nothing to open.
    { episodeNumber: 7, hasScript: false, processing: false, updatedAt: "t" },
  ];
  const titles = new Map([
    [2, "The Deed"],
    [5, "Low Tide"],
  ]);

  it("lists only the scripts missing from the current outline", () => {
    expect(scriptsOutsideOutline(scripts, { readable: true, outlineTitles: titles, editable: true })).toEqual({
      reason: "not-in-outline",
      scripts: [{ ...scripts[0], title: null }],
    });
  });

  it("lists every script, in order, when the current version has no outline", () => {
    const result = scriptsOutsideOutline(scripts, { readable: true, outlineTitles: null, editable: true });
    expect(result.reason).toBe("no-outline");
    expect(result.scripts.map((script) => script.episodeNumber)).toEqual([2, 5, 12]);
  });

  it("lists every script, titled from the outline shown, for an earlier version (read-only)", () => {
    const result = scriptsOutsideOutline(scripts, { readable: true, outlineTitles: titles, editable: false });
    expect(result.reason).toBe("read-only");
    expect(result.scripts.map((script) => [script.episodeNumber, script.title])).toEqual([
      [2, "The Deed"],
      [5, "Low Tide"],
      [12, null],
    ]);
  });

  it("lists every script when the current version can't be displayed", () => {
    expect(scriptsOutsideOutline(scripts, { readable: false, outlineTitles: null, editable: true }).reason).toBe("unreadable");
  });
});
