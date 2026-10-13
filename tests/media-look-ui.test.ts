import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CharacterMedia } from "@/lib/db/media";
import type { FailedLookRun, LookDraft, StoryLookDrafts } from "@/lib/visual-bible/types";

/*
 * Looks drafted with AI on the story page's cast (review item R-15, phase
 * 1): a draft is a suggestion shown next to the profile; using it only
 * fills the card's form (unsaved, like typed edits) and the card's own Save
 * — the profile revision's compare-and-swap — is the confirmation. One
 * draft runs at a time per section; while it runs in this tab the
 * section's other server-action buttons wait with a reason. Every paid
 * button states its price, and the gates say why a draft can't start.
 *
 * React is the real one, except that a test can make the section's provider
 * (the first useTransition of a render) report a running draft, steer its
 * string states (which dialog started it), and start the profile form where
 * a browser session would have left it. Server rendering only; handlers run
 * by calling them.
 */

const hooks = vi.hoisted(() => ({
  /** The provider's draft is running (the first useTransition of each render). */
  providerPending: false,
  /** Values for the next useState("") calls, in call order (the provider's activeKey, then openKey). */
  stringStates: [] as string[],
  /** The profile form's state as an earlier render left it. */
  staleForm: null as unknown,
  transitionCalls: 0,
  transitions: [] as Promise<unknown>[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const isForm = (value: unknown) => value !== null && typeof value === "object" && "base" in value && "draft" in value && "seen" in value;
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(() => {
        const value = typeof initial === "function" ? (initial as () => unknown)() : initial;
        if (hooks.staleForm !== null && isForm(value)) return hooks.staleForm;
        if (value === "" && hooks.stringStates.length > 0) return hooks.stringStates.shift();
        return value;
      }),
    useTransition: () => {
      const first = hooks.transitionCalls === 0;
      hooks.transitionCalls += 1;
      return [
        first && hooks.providerPending,
        (callback: () => unknown) => {
          hooks.transitions.push(Promise.resolve(callback()));
        },
      ];
    },
  };
});

const spies = vi.hoisted(() => ({
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  draftCastLooksAction: vi.fn(),
  redraftCharacterLookAction: vi.fn(),
  ids: 0,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: spies.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: spies.toastSuccess, error: spies.toastError } }));
vi.mock("@/components/stories/request-id", () => ({
  newRequestId: () => `00000000-0000-4000-8000-${String(++spies.ids).padStart(12, "0")}`,
}));
vi.mock("@/lib/visual-bible/actions", () => ({
  draftCastLooksAction: spies.draftCastLooksAction,
  redraftCharacterLookAction: spies.redraftCharacterLookAction,
}));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
}));

const { CharacterReferenceCard } = await import("@/components/media/character-reference-card");
const { CharacterReferences } = await import("@/components/media/character-references");
const labels = await import("@/components/media/look-labels");
const { LookRunProvider, useLookRun, useLookRunPending } = await import("@/components/media/look-run");
const { applySuggestion, changedElsewhere, initialProfileForm, isDirty, receiveSaved } = await import("@/components/media/profile-form");
const { castLooksSchema } = await import("@/lib/ai/schemas/visual-bible");
const { VISUAL_BIBLE_CREDIT_COSTS, formatCredits } = await import("@/lib/config/credits");
const { MEDIA_LIMITS } = await import("@/lib/config/media");
const { EN_APP } = await import("@/lib/i18n/app");
const { AppMessagesProvider } = await import("@/lib/i18n/app-client");
const { getAppI18n } = await import("@/lib/i18n/messages");
const { characterProfileSchema } = await import("@/lib/validation/media");
const { describeLookFailure } = await import("@/lib/visual-bible/errors");

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const IMG = "00000000-0000-4000-8000-0000000000a1";
const RUN = "00000000-0000-4000-8000-0000000007b1";
const EN = EN_APP.m.media.looks;
const ZH_APP = getAppI18n("zh-CN");
const ZH = ZH_APP.m.media.looks;
const CAST = [
  { name: "Mara", role: "protagonist" as const },
  { name: "Jonah", role: "antagonist" as const },
];
const LOOK = {
  appearance: "Early thirties, wind-burned cheeks, a dark braid.",
  wardrobe: "A navy oilskin over a cable-knit sweater.",
  consistentTraits: "A brass lighthouse key on a cord.",
};
const COSTS = { cast: VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS, character: VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK };
const credits = (amount: number) => `${formatCredits(amount)} credit${amount === 1 ? "" : "s"}`;

function draftOf(extra: Partial<LookDraft> = {}): LookDraft {
  return {
    nameKey: "mara",
    name: "Mara",
    look: { ...LOOK },
    runId: RUN,
    kind: "cast_looks",
    storyVersionId: VERSION,
    completedAt: "2026-10-12T09:00:00.000Z",
    fromCurrentStoryVersion: true,
    ...extra,
  };
}

function failureOf(extra: Partial<FailedLookRun> = {}): FailedLookRun {
  return {
    runId: "00000000-0000-4000-8000-0000000007f1",
    kind: "cast_looks",
    targetNameKey: null,
    errorCode: "TIMEOUT",
    creditsCharged: 10,
    refunded: true,
    at: "2026-10-12T10:00:00.000Z",
    ...extra,
  };
}

const draftsOf = (extra: Partial<StoryLookDrafts> = {}): StoryLookDrafts => ({ drafts: {}, skipped: {}, processing: null, lastFailure: null, ...extra });

function profileOf(extra: Partial<CharacterMedia["profile"]> = {}, media: Partial<CharacterMedia> = {}): CharacterMedia {
  return {
    profile: {
      id: MARA,
      storyId: STORY,
      nameKey: "mara",
      displayName: "Mara",
      linkedStoryVersionId: VERSION,
      appearance: "Tall, grey eyes",
      wardrobe: "",
      consistentTraits: "",
      approvedAssetId: null,
      profileRevision: 4,
      createdAt: "2026-10-10T10:00:00.000Z",
      updatedAt: "2026-10-10T10:00:00.000Z",
      ...extra,
    },
    references: [],
    latestJob: null,
    generationsUsed: 0,
    ...media,
  };
}

type ProviderProps = Parameters<typeof LookRunProvider>[0];
const providerProps = (extra: Partial<ProviderProps> = {}): Omit<ProviderProps, "children"> => ({
  storyId: STORY,
  baseStoryVersionId: VERSION,
  balance: 100,
  creditPath: { kind: "upgrade" },
  costs: COSTS,
  blockedReason: null,
  processing: false,
  ...extra,
});

/** Renders as the app's root layout does (the language's strings around the tree), without classes or icon drawings. */
function render(element: ReactElement, locale: "en" | "zh-CN" = "en"): string {
  hooks.transitionCalls = 0;
  const messages = locale === "en" ? EN_APP.m : ZH_APP.m;
  return renderToStaticMarkup(createElement(AppMessagesProvider, { locale, messages } as Parameters<typeof AppMessagesProvider>[0], element))
    .replace(/ class="[^"]*"/g, "")
    .replace(/(<svg\b[^>]*>)[\s\S]*?<\/svg>/g, "$1</svg>")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** The opening tag of the first button whose content contains `text`. */
function buttonWith(html: string, text: string): string {
  const at = html.indexOf(text);
  expect(at, `a button with ${text}`).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<button", at);
  return html.slice(open, html.indexOf(">", open) + 1);
}

/** The id a tag names in aria-describedby. */
const describedBy = (tag: string) => /aria-describedby="([^"]+)"/.exec(tag)?.[1];

function card(media: CharacterMedia | null, look?: ReturnType<typeof lookOf>, provider: Partial<ProviderProps> | null = {}) {
  const element = createElement(CharacterReferenceCard, {
    storyId: STORY,
    name: "Mara",
    role: "protagonist",
    media,
    cost: 10,
    balance: 100,
    creditPath: { kind: "upgrade" },
    look,
  });
  return provider === null ? element : createElement(LookRunProvider, providerProps(provider) as ProviderProps, element);
}

const lookOf = (extra: Partial<ReturnType<typeof labels.cardLookFor>> = {}) => ({ draft: draftOf(), skipped: false, failure: null, ...extra });

function section(drafts: StoryLookDrafts | null, extra: Partial<Parameters<typeof CharacterReferences>[0]> = {}, blockedReason: string | null = null) {
  return createElement(CharacterReferences, {
    storyId: STORY,
    characters: CAST,
    media: [profileOf()],
    imageProvider: "gemini",
    balance: 100,
    creditPath: { kind: "upgrade" },
    looks: { drafts, baseStoryVersionId: VERSION, costs: COSTS, blockedReason },
    ...extra,
  });
}

/** The suggestion block's markup (between its section tags). */
function suggestionBlock(html: string): string {
  const start = html.indexOf('-suggestion-heading"');
  expect(start, "suggestion block").toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<section", start), html.indexOf("</section>", start));
}

beforeEach(() => {
  vi.clearAllMocks();
  hooks.providerPending = false;
  hooks.stringStates = [];
  hooks.staleForm = null;
  hooks.transitions = [];
  spies.ids = 0;
});

describe("look labels", () => {
  const gate = (input: Partial<Parameters<typeof labels.lookDraftGate>[0]> = {}) =>
    labels.lookDraftGate({ blockedReason: null, processing: false, runningHere: false, balance: 100, cost: 10, ...input });

  it("says why a draft can't start — the page's reason first, then one running here, then one running elsewhere", () => {
    expect(gate()).toEqual({ reason: null, insufficient: false });
    expect(gate({ blockedReason: "No AI here.", runningHere: true, processing: true, balance: 0 })).toEqual({ reason: "No AI here.", insufficient: false });
    expect(gate({ runningHere: true, processing: true })).toEqual({ reason: EN.gate.runningHere, insufficient: false });
    expect(gate({ processing: true, balance: 0 })).toEqual({ reason: EN.gate.processing, insufficient: false });
    // The balance only gates when nothing else does; an unread balance never blocks (the server checks).
    expect(gate({ balance: 9 })).toEqual({ reason: null, insufficient: true });
    expect(gate({ balance: 10 })).toEqual({ reason: null, insufficient: false });
    expect(gate({ balance: null })).toEqual({ reason: null, insufficient: false });
  });

  it("opens a suggestion while it differs from the saved description and is newer than it", () => {
    const saved = (fields: Partial<typeof LOOK>, updatedAt = "2026-10-10T10:00:00.000Z") => ({
      fields: { appearance: "", wardrobe: "", consistentTraits: "", ...fields },
      updatedAt,
    });
    expect(labels.suggestionExpanded(draftOf(), null)).toBe(true);
    expect(labels.suggestionExpanded(draftOf(), saved({ appearance: "Tall" }))).toBe(true);
    expect(labels.suggestionExpanded(draftOf(), saved({ appearance: "Tall" }, "2026-10-12T09:00:01.000Z"))).toBe(false);
    expect(labels.suggestionExpanded(draftOf(), saved(LOOK))).toBe(false);
    expect(labels.suggestionExpanded(draftOf({ completedAt: "not a date" }), saved({}))).toBe(true);
  });

  it("labels each Use button by what it does, and Use all takes only what differs", () => {
    expect(labels.suggestionButton("", "Tall")).toEqual({ label: EN.suggestion.use, inForm: false });
    expect(labels.suggestionButton("   ", "Tall")).toEqual({ label: EN.suggestion.use, inForm: false });
    expect(labels.suggestionButton("Short", "Tall")).toEqual({ label: EN.suggestion.replace, inForm: false });
    expect(labels.suggestionButton("Tall", "Tall")).toEqual({ label: EN.suggestion.inForm, inForm: true });
    expect(labels.suggestionToApply({ appearance: LOOK.appearance, wardrobe: "Coat", consistentTraits: "" }, LOOK)).toEqual({
      wardrobe: LOOK.wardrobe,
      consistentTraits: LOOK.consistentTraits,
    });
    expect(labels.suggestionToApply({ ...LOOK }, LOOK)).toEqual({});
    expect(labels.suggestionFields({ ...LOOK, wardrobe: " " })).toEqual(["appearance", "consistentTraits"]);
    expect(labels.suggestionUsedStatus(["wardrobe"])).toBe("The suggestion is in Wardrobe. It isn't saved yet — review it, then save the description.");
    expect(labels.suggestionUsedStatus(["appearance", "wardrobe"])).toBe(EN.suggestion.usedAll);
  });

  it("finds a character's draft, skip and failure by the bible name's key", () => {
    const drafts = draftsOf({
      drafts: { mara: draftOf() },
      skipped: { jonah: { nameKey: "jonah", name: "Jonah", runId: RUN, storyVersionId: VERSION, fromCurrentStoryVersion: true } },
      lastFailure: failureOf({ kind: "character_look", targetNameKey: "jonah" }),
    });
    expect(labels.cardLookFor(drafts, " MARA ")).toEqual({ draft: draftOf(), skipped: false, failure: null });
    expect(labels.cardLookFor(drafts, "Jonah")).toEqual({ draft: null, skipped: true, failure: drafts.lastFailure });
    // Keys are data: never an inherited property.
    expect(labels.cardLookFor(drafts, "constructor")).toEqual({ draft: null, skipped: false, failure: null });
    // A skip read on an earlier story version no longer holds: the card offers a draft again.
    const earlier = draftsOf({
      skipped: { jonah: { nameKey: "jonah", name: "Jonah", runId: RUN, storyVersionId: VERSION, fromCurrentStoryVersion: false } },
    });
    expect(labels.cardLookFor(earlier, "Jonah")).toEqual({ draft: null, skipped: false, failure: null });
  });

  it("shows a failure on its card, and on the section when it was the whole cast's or its character has no card", () => {
    const cast = failureOf();
    const onCard = failureOf({ kind: "character_look", targetNameKey: "jonah" });
    const departed = failureOf({ kind: "character_look", targetNameKey: "elder wynn" });
    expect(labels.sectionLookFailure(draftsOf({ lastFailure: cast }), ["Mara", "Jonah"])).toBe(cast);
    expect(labels.sectionLookFailure(draftsOf({ lastFailure: onCard }), ["Mara", "Jonah"])).toBeNull();
    expect(labels.sectionLookFailure(draftsOf({ lastFailure: departed }), ["Mara", "Jonah"])).toBe(departed);
    expect(labels.sectionLookFailure(draftsOf(), ["Mara"])).toBeNull();
  });

  it("says honestly what a failure meant for the credits", () => {
    const reason = describeLookFailure("TIMEOUT");
    expect(labels.lookFailureCopy(failureOf())).toEqual({ title: EN.failure.cast, description: `${reason} ${EN.failure.refunded}` });
    expect(labels.lookFailureCopy(failureOf({ refunded: false })).description).toBe(
      `${reason} A refund of ${credits(10)} is pending and is retried automatically.`,
    );
    expect(labels.lookFailureCopy(failureOf({ creditsCharged: 0, refunded: false })).description).toBe(`${reason} ${EN.failure.notCharged}`);
    expect(labels.lookFailureCopy(failureOf({ kind: "character_look", targetNameKey: "mara" })).title).toBe(EN.failure.character);
    expect(labels.lookFailureCopy(failureOf({ kind: "character_look", targetNameKey: "wynn" }), EN_APP, "section").title).toBe(EN.failure.otherCharacter);
    expect(labels.lookFailureCopy(failureOf(), EN_APP, "section").title).toBe(EN.failure.cast);
    // Chinese: the server's explanation as it is (phase 3), then the Chinese credits sentence, without a space.
    expect(labels.lookFailureCopy(failureOf({ refunded: false }), ZH_APP).description).toBe(`${reason}这次起草的 ${credits(10).replace(" credits", " 积分")}正在退还，系统会自动重试。`);
  });

  it("names what is running and what a finished draft did", () => {
    expect(labels.lookProcessingTitle({ kind: "cast_looks", targetNameKey: null }, ["Mara"])).toBe(EN.processing.cast);
    expect(labels.lookProcessingTitle({ kind: "character_look", targetNameKey: "mara" }, ["Mara"])).toBe("Drafting Mara's look");
    expect(labels.lookProcessingTitle({ kind: "character_look", targetNameKey: "mara" }, ["Mara"], ZH_APP)).toBe("正在起草「Mara」的造型");
    // A character no longer on a card: no name to show.
    expect(labels.lookProcessingTitle({ kind: "character_look", targetNameKey: "wynn" }, ["Mara"])).toBe(EN.processing.otherCharacter);
    const ok = (outcome: "drafted" | "skipped") => ({ status: "ok" as const, outcome, replayed: false });
    expect(labels.lookOutcomeMessage(ok("drafted"), { kind: "cast_looks", name: null })).toBe(EN.outcome.cast);
    expect(labels.lookOutcomeMessage(ok("skipped"), { kind: "cast_looks", name: null })).toBe(EN.outcome.castSkipped);
    expect(labels.lookOutcomeMessage(ok("drafted"), { kind: "character_look", name: "Mara" })).toBe("Look drafted. Review the suggestion on Mara's card.");
    expect(labels.draftAllLabel(3)).toBe("Draft looks for all 3 characters");
    expect(labels.draftAllLabel(1)).toBe("Draft a look for 1 character");
    expect(labels.draftAllLabel(3, ZH_APP)).toBe("AI 起草全部 3 个角色的造型");
  });
});

describe("using a suggestion", () => {
  const saved = { revision: 4, appearance: "Tall, grey eyes", wardrobe: "", consistentTraits: "" };

  it("only edits the form: unsaved, from the revision the page showed, kept when a newer save arrives", () => {
    const used = applySuggestion(initialProfileForm(saved), { wardrobe: LOOK.wardrobe });
    expect(used.draft).toEqual({ appearance: saved.appearance, wardrobe: LOOK.wardrobe, consistentTraits: "" });
    expect(used.base).toEqual(saved);
    expect(isDirty(used)).toBe(true);
    // Saved in another tab meanwhile: the suggestion stays in the form and the card offers to load the newer save.
    const newer = { ...saved, revision: 5, appearance: "Short" };
    const after = receiveSaved(used, newer);
    expect(after.draft.wardrobe).toBe(LOOK.wardrobe);
    expect(after.base.revision).toBe(4);
    expect(changedElsewhere(after, newer)).toBe(true);
    expect(applySuggestion(initialProfileForm(saved), {})).toEqual(initialProfileForm(saved));
  });

  it("never produces text the profile save refuses: the AI's bounds are the profile's", () => {
    const longest = {
      appearance: "外".repeat(MEDIA_LIMITS.appearanceMaxChars),
      wardrobe: "w".repeat(MEDIA_LIMITS.wardrobeMaxChars),
      consistentTraits: "t".repeat(MEDIA_LIMITS.traitsMaxChars),
    };
    expect(castLooksSchema.safeParse({ characters: [{ number: 1, ...longest }], skipped: [] }).success).toBe(true);
    for (const field of ["appearance", "wardrobe", "consistentTraits"] as const) {
      expect(castLooksSchema.safeParse({ characters: [{ number: 1, ...longest, [field]: `${longest[field]}x` }], skipped: [] }).success).toBe(false);
    }
    const form = applySuggestion(initialProfileForm({ revision: 0, appearance: "", wardrobe: "", consistentTraits: "" }), longest);
    expect(characterProfileSchema.safeParse(form.draft).success).toBe(true);
  });
});

describe("a cast card with its look", () => {
  it("renders as before without a look, inside the section's provider or not", () => {
    expect(render(card(profileOf(), undefined))).toBe(render(card(profileOf(), undefined, null)));
    expect(render(card(profileOf(), undefined))).not.toContain(EN.suggestion.title);
  });

  it("shows the suggestion read-only under its own heading, dated, with a Use button per field", () => {
    const html = render(card(profileOf(), lookOf()));
    const block = suggestionBlock(html);
    // h3 card heading, then the block's h4.
    expect(html.indexOf("</h3>")).toBeLessThan(html.indexOf("<h4"));
    expect(block).toMatch(/<h4 id="[^"]+-suggestion-heading"[^>]*>.*AI suggestion<\/h4>/);
    expect(block).toContain('<time dateTime="2026-10-12T09:00:00.000Z">Oct 12, 2026, 9:00 AM UTC</time>');
    expect(block).toContain("<details open=");
    for (const value of Object.values(LOOK)) expect(block).toContain(`>${value}</dd>`);
    // The visible label first, then (for screen readers) the field.
    expect(block).toContain("Replace with suggestion<span> for Appearance</span>");
    expect(block).toContain("Use suggestion<span> for Wardrobe</span>");
    expect(block).toContain(">Use all</button>");
    expect(block).toContain('role="status" aria-live="polite"');
    expect(block).not.toContain(EN.suggestion.earlier);
    // Nothing is written by showing it: the form still holds the saved text.
    expect(html).toContain(">Tall, grey eyes</textarea>");
    expect(html).toContain(EN_APP.m.media.shared.savingFree);
  });

  it("folds the suggestion away once the saved description says the same or is newer", () => {
    expect(suggestionBlock(render(card(profileOf({ ...LOOK }), lookOf())))).not.toContain("<details open");
    expect(suggestionBlock(render(card(profileOf({ updatedAt: "2026-10-12T12:00:00.000Z" }), lookOf())))).not.toContain("<details open");
  });

  it("says when the suggestion was drafted from an earlier story version", () => {
    expect(suggestionBlock(render(card(profileOf(), lookOf({ draft: draftOf({ fromCurrentStoryVersion: false }) }))))).toContain(EN.suggestion.earlier);
  });

  it("after Use all: the form holds the suggestion, unsaved, and nothing is left to use", () => {
    hooks.staleForm = applySuggestion(initialProfileForm({ revision: 4, appearance: "Tall, grey eyes", wardrobe: "", consistentTraits: "" }), LOOK);
    const html = render(card(profileOf(), lookOf()));
    const block = suggestionBlock(html);
    expect(block.match(/disabled="" aria-disabled="true">In the form<span>/g)).toHaveLength(3);
    expect(block).toMatch(/disabled="" aria-disabled="true">Use all<\/button>/);
    expect(html).toContain(`>${LOOK.appearance}</textarea>`);
    expect(html).toContain(EN_APP.m.media.shared.unsaved);
    // Save is the confirmation (revision 4, the one the page showed).
    expect(html).toContain('name="shownRevision" value="4"');
    expect(html).toMatch(/type="submit" data-card-focus="save" aria-disabled="false">Save description/);
  });

  it("offers Draft with AI before a suggestion and Redraft after it, each with its price", () => {
    const fresh = render(card(profileOf(), lookOf({ draft: null })));
    expect(fresh).toContain(`Draft with AI<span> for Mara</span><span> · ${credits(COSTS.character)}</span>`);
    expect(fresh).not.toContain(EN.suggestion.title);
    const again = render(card(profileOf(), lookOf()));
    expect(again).toContain(`Redraft with AI<span> for Mara</span><span> · ${credits(COSTS.character)}</span>`);
  });

  it("drafts no look for a character the story makes a minor, and offers no redraft", () => {
    const html = render(card(profileOf(), lookOf({ draft: null, skipped: true })));
    expect(html).toContain(EN.skipped);
    expect(html).not.toContain(EN.draftOne);
    expect(html).not.toContain(EN.redraftOne);
  });

  it("tells about its last failed redraft and the credits", () => {
    const html = render(card(profileOf(), lookOf({ failure: failureOf({ kind: "character_look", targetNameKey: "mara", creditsCharged: 3, refunded: false }) })));
    expect(html).toContain(EN.failure.character);
    expect(html).toContain(`${describeLookFailure("TIMEOUT")} A refund of ${credits(3)} is pending and is retried automatically.`);
  });

  it("disables Draft with a reason when no draft can start", () => {
    const blocked = render(card(profileOf(), lookOf(), { blockedReason: EN.gate.storyRunning }));
    const trigger = buttonWith(blocked, EN.redraftOne);
    expect(trigger).toContain('disabled=""');
    expect(blocked).toContain(`<p id="${describedBy(trigger)}">${EN.gate.storyRunning}</p>`);
    // Open: no reason, nothing disabled.
    const open = buttonWith(render(card(profileOf(), lookOf())), EN.redraftOne);
    expect(open).not.toContain('disabled=""');
    expect(describedBy(open)).toBeUndefined();
    expect(render(card(profileOf(), lookOf(), { processing: true }))).toContain(EN.gate.processing);
  });

  it("while a draft runs in this tab, its other server-action buttons wait, with the reason", () => {
    hooks.providerPending = true;
    hooks.stringStates = ["cast"];
    const html = render(
      card(
        profileOf({ approvedAssetId: null }, { references: [{ id: IMG, characterId: MARA, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-10T10:00:00.000Z" }] }),
        lookOf(),
      ),
    );
    const reasonId = /<p id="([^"]+-look-busy)"[^>]*>/.exec(html)?.[1];
    expect(reasonId, "the reason").toBeDefined();
    expect(html).toContain(EN.sectionBusy);
    for (const tag of [buttonWith(html, "Save description"), buttonWith(html, "Generate reference"), buttonWith(html, `${EN_APP.m.media.shared.approve}<span>`)]) {
      expect(tag).toContain('disabled=""');
      expect(describedBy(tag)).toBe(reasonId);
    }
    // Another draft can't start meanwhile; using a suggestion (no server action) still can.
    expect(html).toContain(EN.gate.runningHere);
    expect(suggestionBlock(html)).toContain('aria-disabled="false">Replace with suggestion');
  });

  it("shows its own running draft on its button", () => {
    hooks.providerPending = true;
    hooks.stringStates = ["character:Mara"];
    const html = render(card(profileOf(), lookOf()));
    expect(html).toContain(`${EN.drafting}<span> for Mara</span>`);
    expect(html).not.toContain(EN.gate.runningHere);
  });

  it("speaks Chinese on a Chinese page", () => {
    const html = render(card(profileOf(), lookOf({ draft: draftOf({ fromCurrentStoryVersion: false }) })), "zh-CN");
    for (const text of [ZH.suggestion.title, ZH.suggestion.earlier, ZH.suggestion.replace, ZH.suggestion.use, ZH.suggestion.useAll, ZH.redraftOne]) {
      expect(html).toContain(text);
    }
    expect(html).toContain("2026年10月12日");
    expect(html).not.toContain(EN.suggestion.title);
    expect(render(card(profileOf(), lookOf({ draft: null, skipped: true })), "zh-CN")).toContain(ZH.skipped);
  });
});

describe("the section with looks", () => {
  it("renders as before without looks", () => {
    const html = render(createElement(CharacterReferences, { storyId: STORY, characters: CAST, media: [profileOf()], imageProvider: "gemini", balance: 100, creditPath: { kind: "upgrade" } }));
    expect(html).not.toContain(EN.intro);
    expect(html).not.toContain(EN.draftOne);
  });

  it("offers drafting every character's look, priced from config, and each card's", () => {
    const html = render(section(draftsOf()));
    expect(html).toContain(EN.intro);
    expect(html).toContain(`Draft looks for all 2 characters<span> · ${credits(VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS)}</span>`);
    expect(html.match(/Draft with AI<span> for /g)).toHaveLength(2);
    // The section comes before the cards.
    expect(html.indexOf(EN.intro)).toBeLessThan(html.indexOf(">Mara</h3>"));
  });

  it("says so, and offers no drafting, when the drafts couldn't be read", () => {
    const html = render(section(null));
    expect(html).toContain(EN.unreadable);
    expect(html).not.toContain(EN.intro);
    expect(html).not.toContain(EN.draftOne);
    expect(html).toContain(">Mara</h3>");
  });

  it("shows a draft running elsewhere, and nothing else can start meanwhile", () => {
    const html = render(section(draftsOf({ processing: { runId: RUN, kind: "character_look", targetNameKey: "jonah", startedAt: "2026-10-13T11:59:00.000Z" } })));
    expect(html).toContain("Drafting Jonah's look");
    expect(html).toContain(EN.processing.body);
    expect(html.split(EN.gate.processing).length - 1).toBe(3);
  });

  it("shows the whole cast's last failure on the section, a redraft's on its card", () => {
    const cast = render(section(draftsOf({ lastFailure: failureOf({ errorCode: "INTERRUPTED", refunded: false }) })));
    expect(cast).toContain(EN.failure.cast);
    expect(cast).toContain(describeLookFailure("INTERRUPTED"));
    const redraft = render(section(draftsOf({ lastFailure: failureOf({ kind: "character_look", targetNameKey: "jonah", creditsCharged: 3 }) })));
    expect(redraft).not.toContain(EN.failure.cast);
    const jonah = redraft.slice(redraft.indexOf(">Jonah</h3>"));
    expect(jonah).toContain(EN.failure.character);
    expect(redraft.slice(0, redraft.indexOf(">Jonah</h3>"))).not.toContain(EN.failure.character);
  });

  it("hands the page's reason to every draft button", () => {
    const html = render(section(draftsOf(), {}, EN.gate.aiUnavailable));
    expect(html.split(EN.gate.aiUnavailable).length - 1).toBe(3);
  });
});

describe("drafting (the section's provider)", () => {
  function Probe({ onValue }: { onValue: (value: ReturnType<typeof useLookRun>) => void }) {
    onValue(useLookRun());
    return null;
  }
  function Outside({ onPending }: { onPending: (pending: boolean) => void }) {
    onPending(useLookRunPending());
    return null;
  }

  function mount(provider: Partial<ProviderProps> = {}, locale: "en" | "zh-CN" = "en") {
    const values: ReturnType<typeof useLookRun>[] = [];
    const outside: boolean[] = [];
    render(
      createElement(
        "div",
        null,
        createElement(LookRunProvider, providerProps(provider) as ProviderProps, createElement(Probe, { onValue: (value) => values.push(value) })),
        createElement(Outside, { onPending: (pending) => outside.push(pending) }),
      ),
      locale,
    );
    // Outside the provider nothing is running (a card on its own renders as it always did).
    expect(outside).toEqual([false]);
    expect(values).toHaveLength(1);
    return values[0];
  }
  const settle = () => Promise.all(hooks.transitions);

  it("sends ids, the story version the page showed and — for one character — its name and the trimmed direction, never a cost", async () => {
    spies.draftCastLooksAction.mockResolvedValue({ status: "ok", outcome: "drafted", replayed: false });
    spies.redraftCharacterLookAction.mockResolvedValue({ status: "ok", outcome: "drafted", replayed: false });
    mount().start("cast", { kind: "cast_looks" });
    mount().start("character:Mara", { kind: "character_look", name: "Mara", direction: "  Older.  " });
    mount().start("character:Mara", { kind: "character_look", name: "Mara", direction: "   " });
    await settle();
    expect(spies.draftCastLooksAction).toHaveBeenCalledWith({ requestId: expect.any(String), storyId: STORY, baseStoryVersionId: VERSION });
    expect(spies.redraftCharacterLookAction.mock.calls[0][0]).toEqual({
      requestId: expect.any(String),
      storyId: STORY,
      baseStoryVersionId: VERSION,
      characterName: "Mara",
      direction: "Older.",
    });
    expect(spies.redraftCharacterLookAction.mock.calls[1][0]).not.toHaveProperty("direction");
    expect(spies.toastSuccess).toHaveBeenCalledWith(EN.outcome.cast);
    expect(spies.toastSuccess).toHaveBeenCalledWith("Look drafted. Review the suggestion on Mara's card.");
    expect(spies.refresh).toHaveBeenCalledTimes(3);
  });

  it("repeats a request whose answer never arrived with the same id; any answer retires it", async () => {
    const run = mount();
    spies.draftCastLooksAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    run.start("cast", { kind: "cast_looks" });
    await settle();
    expect(spies.toastError).toHaveBeenCalledWith(EN.connectionError);
    spies.draftCastLooksAction.mockResolvedValueOnce({ status: "error", code: "INSUFFICIENT_CREDITS", message: "Not enough.", retryable: true });
    run.start("cast", { kind: "cast_looks" });
    await settle();
    spies.draftCastLooksAction.mockResolvedValueOnce({ status: "ok", outcome: "drafted", replayed: false });
    run.start("cast", { kind: "cast_looks" });
    await settle();
    const ids = spies.draftCastLooksAction.mock.calls.map(([input]) => (input as { requestId: string }).requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    // A refusal with its dialog closed is still told.
    expect(spies.toastError).toHaveBeenCalledWith("Not enough.");
  });

  it("starts a new request when the direction or the draft changes", async () => {
    const run = mount();
    spies.redraftCharacterLookAction.mockRejectedValue(new TypeError("Failed to fetch"));
    run.start("character:Mara", { kind: "character_look", name: "Mara", direction: "Older." });
    await settle();
    run.start("character:Mara", { kind: "character_look", name: "Mara", direction: "Younger." });
    await settle();
    run.start("character:Jonah", { kind: "character_look", name: "Jonah", direction: "Younger." });
    await settle();
    const ids = spies.redraftCharacterLookAction.mock.calls.map(([input]) => (input as { requestId: string }).requestId);
    expect(new Set(ids).size).toBe(3);
  });

  it("starts nothing while a draft runs in this tab", async () => {
    hooks.providerPending = true;
    mount().start("cast", { kind: "cast_looks" });
    await settle();
    expect(spies.draftCastLooksAction).not.toHaveBeenCalled();
  });

  it("toasts in the page's language", async () => {
    spies.draftCastLooksAction.mockResolvedValueOnce({ status: "ok", outcome: "skipped", replayed: false });
    mount({}, "zh-CN").start("cast", { kind: "cast_looks" });
    spies.redraftCharacterLookAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mount({}, "zh-CN").start("character:Mara", { kind: "character_look", name: "Mara", direction: "" });
    await settle();
    expect(spies.toastSuccess).toHaveBeenCalledWith(ZH.outcome.castSkipped);
    expect(spies.toastError).toHaveBeenCalledWith(ZH.connectionError);
  });
});
