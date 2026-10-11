import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CharacterMedia } from "@/lib/db/media";

/*
 * The character card's profile form across renders, which a single server
 * render can't show by itself (P1.4 fix of a P1.2 bug, the shot card's
 * receiveShot rules): a newer saved profile is taken once edits made
 * meanwhile were undone by hand, and an older one (the page catching up
 * after the card's own save) is ignored instead of putting the form back on
 * the old description and revision. React is the real one, except that the
 * profile form's state can start where a browser session would have left it.
 */

const hooks = vi.hoisted(() => ({
  /** The profile form's state as an earlier render left it (null: React's own initial state). */
  staleForm: null as unknown,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const isProfileForm = (value: unknown) => value !== null && typeof value === "object" && "base" in value && "draft" in value && "seen" in value;
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(() => {
        const value = typeof initial === "function" ? (initial as () => unknown)() : initial;
        return isProfileForm(value) && hooks.staleForm !== null ? hooks.staleForm : value;
      }),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
}));

const { CharacterReferenceCard } = await import("@/components/media/character-reference-card");
const { afterSave, editField, initialProfileForm, receiveSaved } = await import("@/components/media/profile-form");

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const MARA = "00000000-0000-4000-8000-0000000000c1";

type Saved = { revision: number; appearance: string; wardrobe: string; consistentTraits: string };

const REV1: Saved = { revision: 1, appearance: "Late twenties, short dark hair.", wardrobe: "Grey raincoat.", consistentTraits: "" };
const REV2: Saved = { revision: 2, appearance: "Silver hair, sharp jaw.", wardrobe: "Long black coat.", consistentTraits: "Scar over the left brow." };

function mediaAt(saved: Saved): CharacterMedia {
  return {
    profile: {
      id: MARA,
      storyId: STORY,
      nameKey: "mara",
      displayName: "Mara",
      linkedStoryVersionId: null,
      appearance: saved.appearance,
      wardrobe: saved.wardrobe,
      consistentTraits: saved.consistentTraits,
      approvedAssetId: null,
      profileRevision: saved.revision,
      createdAt: "2026-10-10T10:00:00.000Z",
      updatedAt: "2026-10-10T10:00:00.000Z",
    },
    references: [],
    latestJob: null,
    generationsUsed: 0,
  };
}

/** The card as the server renders it while the page shows `shown`. */
function render(shown: Saved): string {
  return renderToStaticMarkup(
    createElement(CharacterReferenceCard, {
      storyId: STORY,
      name: "Mara",
      role: "protagonist",
      media: mediaAt(shown),
      cost: 10,
      balance: 1000,
      creditPath: { kind: "upgrade" },
    }),
  ).replace(/&#x27;/g, "'");
}

const STALE_ALERT = "This description was saved somewhere else";

beforeEach(() => {
  hooks.staleForm = null;
});

describe("the character profile form across renders", () => {
  it("shows the newer saved description once edits made meanwhile were undone — and saves and generates from its revision", () => {
    // Revision 1 was shown, edited, revision 2 arrived (another tab), then the edit was undone by hand.
    let form = editField(initialProfileForm(REV1), "appearance", "Late twenties, short dark hair, taller.");
    form = receiveSaved(form, REV2);
    hooks.staleForm = editField(form, "appearance", REV1.appearance);

    const html = render(REV2);

    expect(html).toContain('name="shownRevision" value="2"');
    expect(html).toContain(">Silver hair, sharp jaw.</textarea>");
    expect(html).toContain(">Long black coat.</textarea>");
    expect(html).not.toContain(STALE_ALERT);
    expect(html).not.toContain('name="shownRevision" value="1"');
    expect(html).not.toContain(REV1.appearance);
  });

  it("ignores an older revision than its own save (the page catching up): never back to the old description", () => {
    // The card's own save answered with revision 2; the page still renders revision 1 for a moment.
    hooks.staleForm = afterSave(editField(initialProfileForm(REV1), "appearance", REV2.appearance), REV2);

    const html = render(REV1);

    expect(html).toContain('name="shownRevision" value="2"');
    expect(html).toContain(">Silver hair, sharp jaw.</textarea>");
    expect(html).not.toContain(">Late twenties, short dark hair.</textarea>");
    expect(html).not.toContain(STALE_ALERT);
  });

  it("with edits after its own save, an older revision is not 'saved somewhere else'", () => {
    hooks.staleForm = editField(afterSave(initialProfileForm(REV1), REV2), "wardrobe", "Long black coat, red scarf.");

    const html = render(REV1);

    expect(html).toContain('name="shownRevision" value="2"');
    expect(html).toContain(">Long black coat, red scarf.</textarea>");
    expect(html).not.toContain(STALE_ALERT);
    expect(html).toContain("Unsaved changes");
  });

  it("keeps unsaved edits and their revision when a newer description arrives, and says so", () => {
    hooks.staleForm = editField(initialProfileForm(REV1), "appearance", "Late twenties, short dark hair, taller.");

    const html = render(REV2);

    expect(html).toContain('name="shownRevision" value="1"');
    expect(html).toContain(">Late twenties, short dark hair, taller.</textarea>");
    expect(html).toContain(STALE_ALERT);
  });
});
