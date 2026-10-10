import { describe, expect, it } from "vitest";

import { NO_DIALOGUE_REASON, TEXT_EDITS_WARNING } from "@/components/episodes/labels";
import { failedChangeRetry } from "@/components/episodes/retry";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { episodeOperationCost, type EpisodeVersionKind } from "@/lib/config/episodes";
import type { EpisodeVersionDetail, EpisodeVersionSummary } from "@/lib/db/episodes";
import { EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { sampleEpisodeScript } from "@/tests/support/fake-ai";

/**
 * What the episode page's "Try again" offers for the latest failed change
 * (components/episodes/retry.ts, decided on the server): the operation's
 * cost from config, why it can't run on the current version, the text-edits
 * warning, and nothing at all for edits, scene changes without a scene, or
 * while an earlier version is on screen.
 */

const CURRENT_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const REWRITE_REASON = EPISODE_ERROR_MESSAGES.EPISODE_NOT_FOUND;

function failure(kind: EpisodeVersionKind, overrides: Partial<EpisodeVersionSummary> = {}): EpisodeVersionSummary {
  return {
    id: "8a7b6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d",
    kind,
    target: kind === "scene" || kind === "dialogue" ? 2 : null,
    versionNumber: null,
    baseVersionId: CURRENT_ID,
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

function current(
  options: { kind?: EpisodeVersionKind; script?: EpisodeScript | null } = {},
): EpisodeVersionDetail {
  return {
    ...failure(options.kind ?? "episode", {
      id: CURRENT_ID,
      target: null,
      versionNumber: 1,
      baseVersionId: null,
      status: "completed",
      errorCode: null,
      direction: null,
      creditsCharged: 10,
      creditsRefunded: false,
    }),
    script: options.script === undefined ? sampleEpisodeScript(3) : options.script,
    scriptText: null,
  };
}

/** Scene 2 with action lines only. */
function silentSceneTwo(): EpisodeScript {
  const script = sampleEpisodeScript(3);
  script.scenes[1].lines = script.scenes[1].lines.filter((line) => line.kind === "action");
  expect(script.scenes[1].lines.length).toBeGreaterThan(0);
  return script;
}

const retry = (
  failed: EpisodeVersionSummary,
  options: { current?: EpisodeVersionDetail | null; rewriteDisabledReason?: string | null; viewing?: boolean } = {},
) =>
  failedChangeRetry({
    failure: failed,
    current: options.current === undefined ? current() : options.current,
    rewriteDisabledReason: options.rewriteDisabledReason ?? null,
    viewing: options.viewing ?? false,
  });

describe("failedChangeRetry", () => {
  it("prices each retry like the operation itself, from config", () => {
    expect(retry(failure("episode"))).toEqual({ cost: episodeOperationCost("episode"), disabledReason: null, warning: null });
    expect(retry(failure("scene"))).toEqual({ cost: episodeOperationCost("scene"), disabledReason: null, warning: null });
    expect(retry(failure("dialogue"))).toEqual({ cost: episodeOperationCost("dialogue"), disabledReason: null, warning: null });
    // The dialogue rewrite has no price of its own: it costs what a scene costs.
    expect(retry(failure("dialogue"))?.cost).toBe(CREDIT_COSTS.REGENERATE_EPISODE_SCENE);
    expect(retry(failure("episode"))?.cost).toBe(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT);
  });

  it("offers nothing for a failed edit, a scene change without a scene, or while an earlier version is shown", () => {
    expect(retry(failure("edit"))).toBeNull();
    expect(retry(failure("scene", { target: null }))).toBeNull();
    expect(retry(failure("dialogue", { target: null }))).toBeNull();
    for (const kind of ["episode", "scene", "dialogue"] as const) {
      // Read-only view of an earlier version: a retry would change the current one instead.
      expect(retry(failure(kind), { viewing: true }), kind).toBeNull();
    }
  });

  it("disables a dialogue retry once the scene has no dialogue, but not a scene retry", () => {
    const silent = current({ script: silentSceneTwo() });
    expect(retry(failure("dialogue"), { current: silent })).toEqual({
      cost: episodeOperationCost("dialogue"),
      disabledReason: NO_DIALOGUE_REASON,
      warning: null,
    });
    expect(retry(failure("scene"), { current: silent })?.disabledReason).toBeNull();
    // Another scene without dialogue doesn't matter.
    expect(retry(failure("dialogue", { target: 1 }), { current: silent })?.disabledReason).toBeNull();
  });

  it("disables a scene or dialogue retry when the scene is gone or there is no readable script", () => {
    for (const kind of ["scene", "dialogue"] as const) {
      expect(retry(failure(kind, { target: 9 }))?.disabledReason, kind).toBe(EPISODE_ERROR_MESSAGES.TARGET_NOT_FOUND);
      expect(retry(failure(kind), { current: current({ script: null }) })?.disabledReason, kind).toBe(
        EPISODE_ERROR_MESSAGES.TARGET_NOT_FOUND,
      );
      expect(retry(failure(kind), { current: null })?.disabledReason, kind).toBe(EPISODE_ERROR_MESSAGES.NOT_READY);
    }
  });

  it("disables an episode retry for the page's rewrite reason only", () => {
    expect(retry(failure("episode"), { rewriteDisabledReason: REWRITE_REASON })?.disabledReason).toBe(REWRITE_REASON);
    // A first script (no current version) can still be retried.
    expect(retry(failure("episode", { baseVersionId: null }), { current: null })?.disabledReason).toBeNull();
    // The rewrite reason is about the whole episode, not its scenes.
    expect(retry(failure("scene"), { rewriteDisabledReason: REWRITE_REASON })?.disabledReason).toBeNull();
  });

  it("warns that text edits won't carry over when the current version is an edit", () => {
    const edited = current({ kind: "edit" });
    for (const kind of ["episode", "scene", "dialogue"] as const) {
      expect(retry(failure(kind), { current: edited })?.warning, kind).toBe(TEXT_EDITS_WARNING);
      expect(retry(failure(kind))?.warning, kind).toBeNull();
    }
  });
});
