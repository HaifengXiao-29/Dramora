import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Episode workspace components as the server renders them: dialogue
 * regeneration on each scene, "Try again" on a failed change, the credit
 * hints and the version history's copy. Dialog contents only render once
 * opened, so these check the triggers, their state and the text around them.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
// The server action is never called while rendering.
vi.mock("@/lib/episodes/actions", () => ({ generateEpisodeAction: vi.fn() }));

import { EmptyScript } from "@/components/episodes/empty-script";
import { EpisodeScriptView } from "@/components/episodes/episode-script-view";
import { EpisodeVersionHistory } from "@/components/episodes/episode-version-history";
import { FailedChange } from "@/components/episodes/failed-change";
import { EpisodeGenerationProvider } from "@/components/episodes/generate-episode-dialog";
import {
  NO_DIALOGUE_REASON,
  TEXT_EDITS_WARNING,
  episodeVersionLabel,
  episodeWorkingLabel,
  sceneDialogCopy,
} from "@/components/episodes/labels";
import { ProductionBreakdown } from "@/components/episodes/production-breakdown";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { episodeOperationCost, type EpisodeVersionKind } from "@/lib/config/episodes";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { sampleEpisodeScript } from "@/tests/support/fake-ai";

const STORY_ID = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const VERSION_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const COSTS = {
  episode: episodeOperationCost("episode"),
  scene: episodeOperationCost("scene"),
  dialogue: episodeOperationCost("dialogue"),
};
const UPGRADE: CreditTopUpPath = { kind: "upgrade" };

/** The provider, with its children passed as createElement's children argument. */
const Provider = EpisodeGenerationProvider as (
  props: Omit<Parameters<typeof EpisodeGenerationProvider>[0], "children"> & { children?: ReactNode },
) => ReturnType<typeof EpisodeGenerationProvider>;

function render(
  children: ReactNode,
  options: {
    balance?: number | null;
    blockedReason?: string | null;
    creditPath?: CreditTopUpPath;
  } = {},
) {
  return renderToStaticMarkup(
    createElement(
      Provider,
      {
        storyId: STORY_ID,
        episodeNumber: 3,
        baseVersionId: VERSION_ID,
        balance: options.balance === undefined ? 100 : options.balance,
        creditPath: options.creditPath ?? UPGRADE,
        blockedReason: options.blockedReason ?? null,
      },
      children,
    ),
  );
}

/** The opening tag of the button whose aria-label starts with `label`. */
function button(html: string, label: string): string {
  const match = new RegExp(`<button[^>]*aria-label="${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"]*"[^>]*>`).exec(
    html,
  );
  expect(match, label).not.toBeNull();
  return match?.[0] ?? "";
}

/** The button tag has the disabled attribute (not just a disabled: style). */
const isDisabled = (tag: string) => /\sdisabled=""/.test(tag);

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"');

/** Scene 2 without dialogue (action only). */
function scriptWithSilentScene(): EpisodeScript {
  const script = sampleEpisodeScript(3);
  script.scenes[1].lines = [
    {
      kind: "action",
      character: null,
      text: "Silence. The tide comes in.",
      direction: null,
    },
  ];
  return script;
}

function version(kind: EpisodeVersionKind, overrides: Partial<EpisodeVersionSummary> = {}): EpisodeVersionSummary {
  return {
    id: "8a7b6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d",
    kind,
    target: kind === "scene" || kind === "dialogue" ? 2 : null,
    versionNumber: null,
    baseVersionId: VERSION_ID,
    storyVersionId: null,
    status: "failed",
    errorCode: "TIMEOUT",
    direction: "Make her answers shorter and colder.",
    creditsCharged: 3,
    creditsRefunded: true,
    createdAt: "2026-10-09T12:00:00.000Z",
    updatedAt: "2026-10-09T12:01:00.000Z",
    completedAt: "2026-10-09T12:01:00.000Z",
    ...overrides,
  };
}

describe("labels", () => {
  it("names dialogue versions and runs by their scene", () => {
    expect(
      episodeVersionLabel({
        kind: "dialogue",
        target: 2,
        baseVersionId: VERSION_ID,
      }),
    ).toBe("Regenerated dialogue in scene 2");
    expect(
      episodeWorkingLabel({
        kind: "dialogue",
        target: 2,
        baseVersionId: VERSION_ID,
      }),
    ).toBe("Rewriting the dialogue in scene 2");
    expect(
      episodeVersionLabel({
        kind: "scene",
        target: 4,
        baseVersionId: VERSION_ID,
      }),
    ).toBe("Regenerated scene 4");
  });

  it("describes the dialogue dialog as changing only what the characters say", () => {
    expect(sceneDialogCopy("dialogue", 4)).toMatchObject({
      title: "Regenerate the dialogue in scene 4?",
      description:
        "Rewrites only what the characters say in this scene. Action, staging and directions stay the same, and the current version stays in the version history.",
      confirmLabel: "Regenerate dialogue",
      directionPlaceholder: "e.g. Make her answers shorter and colder",
    });
    expect(sceneDialogCopy("scene", 4).title).toBe("Regenerate scene 4?");
  });
});

describe("ProductionBreakdown", () => {
  const breakdown = (script: EpisodeScript, editable = true) =>
    createElement(ProductionBreakdown, {
      script,
      editable,
      sceneCost: COSTS.scene,
      dialogueCost: COSTS.dialogue,
      sceneWarning: null,
    });

  it("offers 'Regenerate dialogue · 3 credits' next to 'Regenerate · 3 credits' on every scene", () => {
    const html = render(breakdown(sampleEpisodeScript(3)));
    for (const n of [1, 2, 3]) {
      expect(isDisabled(button(html, `Regenerate scene ${n} · 3 credits`))).toBe(false);
      expect(isDisabled(button(html, `Regenerate dialogue in scene ${n} · 3 credits`))).toBe(false);
    }
    expect(text(html)).toContain("Regenerate dialogue· 3 credits");
    expect(html).not.toContain(NO_DIALOGUE_REASON);
  });

  it("disables the dialogue rewrite of a scene without dialogue, and says why", () => {
    const html = render(breakdown(scriptWithSilentScene()));
    const trigger = button(html, "Regenerate dialogue in scene 2");
    expect(isDisabled(trigger)).toBe(true);
    expect(trigger).toContain('aria-describedby="scene-2-no-dialogue"');
    expect(html).toMatch(/<p id="scene-2-no-dialogue"[^>]*>This scene has no dialogue\.<\/p>/);
    // The scene itself, and the other scenes' dialogue, can still be regenerated.
    expect(isDisabled(button(html, "Regenerate scene 2"))).toBe(false);
    expect(isDisabled(button(html, "Regenerate dialogue in scene 1"))).toBe(false);
  });

  it("disables every paid change when the balance is too low or nothing can run", () => {
    for (const html of [
      render(breakdown(sampleEpisodeScript(3)), { balance: 2 }),
      render(breakdown(sampleEpisodeScript(3)), { blockedReason: "No AI." }),
    ]) {
      expect(isDisabled(button(html, "Regenerate dialogue in scene 1"))).toBe(true);
      expect(isDisabled(button(html, "Regenerate scene 1"))).toBe(true);
    }
  });

  it("shows no regeneration controls on an earlier version", () => {
    const html = render(breakdown(sampleEpisodeScript(3), false));
    expect(html).not.toContain("Regenerate");
  });
});

describe("FailedChange", () => {
  const failed = (
    kind: EpisodeVersionKind,
    props: Partial<Parameters<typeof FailedChange>[0]> = {},
    options: Parameters<typeof render>[1] = {},
  ) =>
    render(
      createElement(FailedChange, {
        version: version(kind),
        hasScript: true,
        episodeNumber: 3,
        retry: { cost: 3, disabledReason: null, warning: null },
        balance: options.balance === undefined ? 100 : options.balance,
        creditPath: options.creditPath ?? UPGRADE,
        blockedReason: options.blockedReason ?? null,
        ...props,
      }),
      options,
    );

  it.each([
    ["dialogue", "Try again (rewriting the dialogue in scene 2) · 3 credits"],
    ["scene", "Try again (regenerating scene 2) · 3 credits"],
  ] as const)("offers 'Try again' for a failed %s change at its normal cost", (kind, label) => {
    const html = failed(kind);
    expect(text(html)).toContain("The last change didn't complete");
    expect(isDisabled(button(html, label))).toBe(false);
    expect(text(html)).toContain("Try again· 3 credits");
  });

  it("offers a rewrite (or a first script) again for a failed episode change", () => {
    expect(
      isDisabled(
        button(
          failed("episode", {
            retry: { cost: 10, disabledReason: null, warning: null },
          }),
          "Try again (rewriting the script) · 10 credits",
        ),
      ),
    ).toBe(false);
    const first = failed("episode", {
      hasScript: false,
      version: version("episode", { baseVersionId: null }),
      retry: { cost: 10, disabledReason: null, warning: null },
    });
    expect(isDisabled(button(first, "Try again (writing the script) · 10 credits"))).toBe(false);
  });

  it("disables 'Try again' when credits are short, with the cost, the balance and the way to more credits", () => {
    const html = failed("dialogue", {}, { balance: 2 });
    expect(isDisabled(button(html, "Try again"))).toBe(true);
    expect(text(html)).toContain(
      "Trying again costs 3 credits and you have 2 credits. Add credits with a plan to continue — view plans.",
    );

    const unavailable = failed("dialogue", {}, { balance: 2, creditPath: { kind: "unavailable" } });
    expect(text(unavailable)).toContain(
      "Trying again costs 3 credits and you have 2 credits. More credits can't be added right now; your saved work stays available.",
    );
    expect(unavailable).not.toContain("/dashboard/billing");
  });

  it("disables 'Try again' with the page-wide or the change's own reason", () => {
    const blocked = failed(
      "scene",
      { blockedReason: "No AI provider is configured." },
      { blockedReason: "No AI provider is configured." },
    );
    expect(isDisabled(button(blocked, "Try again"))).toBe(true);
    expect(text(blocked)).toContain("No AI provider is configured.");

    const own = failed("dialogue", {
      retry: {
        cost: 3,
        disabledReason: NO_DIALOGUE_REASON,
        warning: TEXT_EDITS_WARNING,
      },
    });
    expect(isDisabled(button(own, "Try again"))).toBe(true);
    expect(text(own)).toContain(NO_DIALOGUE_REASON);
  });

  it("offers nothing to retry for a change without a retry plan or a scene number", () => {
    expect(failed("dialogue", { retry: null })).not.toContain("Try again");
    expect(failed("scene", { version: version("scene", { target: null }) })).not.toContain("Try again");
  });
});

describe("credit hints", () => {
  it("EmptyScript keeps its lead sentence and points to the user's way to more credits", () => {
    const empty = (creditPath: CreditTopUpPath) =>
      text(
        render(
          createElement(EmptyScript, {
            episodeNumber: 3,
            cost: 10,
            balance: 4,
            creditPath,
            blockedReason: null,
          }),
          { balance: 4 },
        ),
      );
    expect(empty(UPGRADE)).toContain(
      "Not enough credits to write this script. Add credits with a plan to continue — view plans.",
    );
    expect(empty({ kind: "manage" })).toContain(
      "Not enough credits to write this script. Your subscription needs attention",
    );
    expect(empty({ kind: "unavailable" })).toContain(
      "Not enough credits to write this script. More credits can't be added right now; your saved work stays available.",
    );
  });

  it("the script view's low-balance note names both scene changes and uses the hint", () => {
    const view = (balance: number, creditPath: CreditTopUpPath = UPGRADE) =>
      text(
        render(
          createElement(EpisodeScriptView, {
            storyId: STORY_ID,
            storyTitle: "The Lighthouse Ledger",
            episodeNumber: 3,
            version: { id: VERSION_ID, versionNumber: 1, kind: "episode" },
            script: sampleEpisodeScript(3),
            scriptText: "EPISODE 3",
            breakdownFromVersion: null,
            mode: "current",
            meta: "Version 1",
            balance,
            creditPath,
            costs: COSTS,
            blockedReason: null,
            rewriteDisabledReason: null,
            changeRunning: false,
          }),
          { balance, creditPath },
        ),
      );
    expect(view(2)).toContain(
      "You have 2 credits: rewriting the episode costs 10 credits and regenerating a scene or its dialogue 3 credits. Editing is free. Add credits with a plan to continue — view plans.",
    );
    expect(view(5, { kind: "unavailable" })).toContain(
      "You have 5 credits: enough to regenerate a scene or its dialogue (3 credits), not to rewrite the episode (10 credits). More credits can't be added right now",
    );
    expect(view(50)).not.toContain("Editing is free.");
  });
});

describe("EpisodeVersionHistory", () => {
  it("says every version is kept and the current one is what you see, copy and download", () => {
    const html = text(
      renderToStaticMarkup(
        createElement(EpisodeVersionHistory, {
          storyId: STORY_ID,
          episodeNumber: 3,
          versions: [
            version("dialogue", {
              status: "completed",
              versionNumber: 2,
              errorCode: null,
              creditsRefunded: false,
            }),
          ],
          currentVersionId: null,
          shownVersionId: null,
        }),
      ),
    );
    expect(html).toContain("The current version is the one you see, copy and download.");
    expect(html).toContain("View an earlier version to make it current again — that's free.");
    expect(html).toContain("Regenerated dialogue in scene 2");
  });
});
