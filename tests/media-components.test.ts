import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_CREDIT_COSTS } from "@/lib/config/credits";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type { CharacterMedia, CharacterMediaJob, CharacterReferenceImage } from "@/lib/db/media";
import { MEDIA_ERROR_MESSAGES, describeMediaFailure } from "@/lib/media/errors";

/*
 * The story page's "Character references" section as the server renders it:
 * the simulated banner, the profile form (with the revision it was shown),
 * every reason "Generate reference" is disabled (with the top-up hint for a
 * low balance), honest job status, the candidate grid served by the
 * same-origin asset route, approve / use instead / clear, the disclaimer,
 * generations left, characters no longer in the story, and polling only
 * while something is queued or generating.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
  createShotAction: vi.fn(),
  updateShotAction: vi.fn(),
  removeShotAction: vi.fn(),
  startKeyframeAction: vi.fn(),
  startClipAction: vi.fn(),
  approveKeyframeAction: vi.fn(),
  selectTakeAction: vi.fn(),
  refreshMediaAction: vi.fn(),
}));

const { CharacterReferences } = await import("@/components/media/character-references");
const labels = await import("@/components/media/labels");
const form = await import("@/components/media/profile-form");

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const JONAH = "00000000-0000-4000-8000-0000000000c2";
const OLD = "00000000-0000-4000-8000-0000000000c3";
const IMG1 = "00000000-0000-4000-8000-0000000000a1";
const IMG2 = "00000000-0000-4000-8000-0000000000a2";
const COST = `${MEDIA_CREDIT_COSTS.IMAGE} credits`;
const CAST = [
  { name: "Mara", role: "protagonist" as const },
  { name: "Jonah", role: "antagonist" as const },
];

function image(id: string, characterId = MARA): CharacterReferenceImage {
  return { id, characterId, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-10T10:00:00.000Z" };
}

function jobOf(status: CharacterMediaJob["status"], extra: Partial<CharacterMediaJob> = {}): CharacterMediaJob {
  return {
    id: "00000000-0000-4000-8000-0000000000f1",
    characterId: MARA,
    status,
    creditsCharged: 10,
    creditsRefunded: false,
    submittedAt: null,
    completedAt: null,
    errorCode: null,
    errorRetryable: null,
    outputAssetId: null,
    createdAt: "2026-10-10T10:00:00.000Z",
    updatedAt: "2026-10-10T10:00:00.000Z",
    ...extra,
  };
}

function entry(id: string, name: string, extra: Partial<CharacterMedia> = {}, profile: Partial<CharacterMedia["profile"]> = {}): CharacterMedia {
  return {
    profile: {
      id,
      storyId: STORY,
      nameKey: name.trim().toLowerCase(),
      displayName: name,
      linkedStoryVersionId: null,
      appearance: "Tall, grey eyes, weathered hands",
      wardrobe: "Oilskin coat",
      consistentTraits: "",
      approvedAssetId: null,
      profileRevision: 4,
      createdAt: "2026-10-10T10:00:00.000Z",
      updatedAt: "2026-10-10T10:00:00.000Z",
      ...profile,
    },
    references: [],
    latestJob: null,
    generationsUsed: 0,
    ...extra,
  };
}

function decode(html: string): string {
  return html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

function render(props: Partial<Parameters<typeof CharacterReferences>[0]> = {}): string {
  return decode(
    renderToStaticMarkup(
      createElement(CharacterReferences, {
        storyId: STORY,
        characters: CAST,
        media: [],
        imageProvider: "gemini",
        balance: 100,
        creditPath: { kind: "upgrade" },
        ...props,
      }),
    ),
  );
}

/** One character's card (its <li>), by name. */
function card(html: string, name: string): string {
  const start = html.indexOf(`>${name}</h3>`);
  expect(start, `${name} card`).toBeGreaterThan(-1);
  const from = html.lastIndexOf("<li", html.lastIndexOf("<h3", start));
  // Cards don't nest list items except the image tiles, which close before the card does.
  let depth = 0;
  const pattern = /<li\b|<\/li>/g;
  pattern.lastIndex = from;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    depth += match[0] === "</li>" ? -1 : 1;
    if (depth === 0) return html.slice(from, match.index + 5);
  }
  throw new Error("unterminated card");
}

/** The "Generate reference" button's opening tag. */
function generateButton(html: string): string {
  const match = /<button[^>]*data-card-focus="generate"[^>]*>/.exec(html);
  expect(match, "generate button").not.toBeNull();
  return match![0];
}

/** The "Generate reference" button, whole. */
function generateButtonHtml(html: string): string {
  const match = /<button[^>]*data-card-focus="generate"[^>]*>[\s\S]*?<\/button>/.exec(html);
  expect(match, "generate button").not.toBeNull();
  return match![0];
}

/** One image tile (its <li>) of a card, by image id. */
function tile(html: string, imageId: string): string {
  const at = html.indexOf(`/api/media/assets/${imageId}"`);
  expect(at, `tile ${imageId}`).toBeGreaterThan(-1);
  const from = html.lastIndexOf("<li", at);
  return html.slice(from, html.indexOf("</li>", at) + 5);
}

/** Text a screen reader announces for some markup (tags dropped, whitespace collapsed). */
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

const disabled = (tag: string) => tag.includes('disabled=""');

describe("character references section", () => {
  it("shows a card per character of the current bible, with the cost from config", () => {
    const html = render();
    // R-15 phase 2: the section is "Characters & locations"; the cast is its "Characters" subsection.
    expect(html).toContain('<h2 id="character-references-heading" class="text-lg font-semibold">Characters & locations</h2>');
    expect(html).toContain('<h3 id="character-references-cast-heading" class="text-base font-semibold">Characters</h3>');
    expect(html).toContain(`generate reference images (${COST} each)`);
    expect(card(html, "Mara")).toContain("Protagonist");
    expect(card(html, "Jonah")).toContain("Antagonist");
    expect(html).not.toContain("Not in the current story");
  });

  it("shows the simulated banner only for the local simulator", () => {
    expect(render({ imageProvider: "simulated" })).toContain(
      "Simulated images — local development only; no provider is called",
    );
    expect(render({ imageProvider: "gemini" })).not.toContain("Simulated images");
  });

  it("says when the profiles couldn't be read, without cards or polling", () => {
    const html = render({ media: null });
    expect(html).toContain("Character references couldn't be loaded");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Checking for new reference images");
  });

  it("before the first save: an empty form (revision 0) and a disabled Generate that says why", () => {
    const html = card(render(), "Mara");
    expect(html).toContain('<input type="hidden" name="shownRevision" value="0"/>');
    expect(html).toContain('<input type="hidden" name="name" value="Mara"/>');
    expect(html).toContain(`<input type="hidden" name="storyId" value="${STORY}"/>`);
    for (const field of ["appearance", "wardrobe", "consistentTraits"]) expect(html).toContain(`name="${field}"`);
    expect(html).toContain(`maxLength="${MEDIA_LIMITS.appearanceMaxChars}"`);
    expect(html).toContain(`maxLength="${MEDIA_LIMITS.wardrobeMaxChars}"`);
    expect(html).toContain("0 / 600 characters");
    const button = generateButton(html);
    expect(disabled(button)).toBe(true);
    expect(html).toContain("Describe how Mara looks and save it first: the image is made from the saved description.");
    // Its accessible name starts with the visible label (WCAG 2.5.3 label in name): no aria-label replaces it.
    expect(generateButton(html)).not.toContain("aria-label");
    expect(textOf(generateButtonHtml(html))).toBe(`Generate reference image of Mara · ${COST}`);
    expect(html).toContain(`${MEDIA_LIMITS.regenerationsPerSubject} of ${MEDIA_LIMITS.regenerationsPerSubject} generations left for Mara.`);
    expect(html).toContain("No reference images yet.");
    // Nothing unsaved: Save stays disabled.
    expect(/<button[^>]*type="submit"[^>]*>/.exec(html)?.[0]).toContain('disabled=""');
  });

  it("matches a saved profile to its bible character by name, case-insensitively, and sends its revision", () => {
    const html = card(render({ media: [entry(MARA, "  MARA ")] }), "Mara");
    expect(html).toContain('<input type="hidden" name="shownRevision" value="4"/>');
    expect(html).toContain(">Tall, grey eyes, weathered hands</textarea>");
    expect(disabled(generateButton(html))).toBe(false);
    expect(html).not.toContain("-generate-blocked");
  });

  it("needs a described appearance before generating", () => {
    const html = card(render({ media: [entry(MARA, "Mara", {}, { appearance: "" })] }), "Mara");
    expect(disabled(generateButton(html))).toBe(true);
    expect(html).toContain(MEDIA_ERROR_MESSAGES.APPEARANCE_REQUIRED);
  });

  it.each([
    ["claimed", "Queued"],
    ["queued", "Queued"],
    ["running", "Generating…"],
    ["provider_processing", "Generating…"],
    ["reconciling", "Generating…"],
  ] as const)("while a job is %s: status '%s', Generate disabled, and the section polls", (status, title) => {
    const html = render({ media: [entry(MARA, "Mara", { latestJob: jobOf(status), generationsUsed: 1 })] });
    const mara = card(html, "Mara");
    expect(mara).toContain(`>${title}</div>`);
    expect(mara).toContain("This section updates on its own");
    expect(disabled(generateButton(mara))).toBe(true);
    expect(mara).toContain("A reference image is being generated. Wait for it to finish.");
    expect(html).toContain("Checking for new reference images");
    // No made-up progress.
    expect(mara).not.toMatch(/\d+\s?%/);
    // Only a job never sent can be cancelled (the server re-checks).
    expect(mara.includes("Cancel generation")).toBe(status === "queued");
  });

  it("never promises a queued job hasn't run (it may be queued again after a provider hiccup), and says when Cancel works", () => {
    const mara = card(render({ media: [entry(MARA, "Mara", { latestJob: jobOf("queued"), generationsUsed: 1 })] }), "Mara");
    expect(mara).not.toContain("Waiting to start");
    expect(mara).toContain("Waiting for its turn, or for another try after a provider hiccup.");
    const cancel = /<button(?:(?!<button)[\s\S])*?Cancel generation<\/button>/.exec(mara)?.[0] ?? "";
    const hintId = /aria-describedby="([^"]+)"/.exec(cancel)?.[1];
    expect(hintId).toMatch(/^character-[A-Za-z0-9_-]+-cancel-hint$/);
    expect(mara).toContain(`<p id="${hintId}" class="mt-1 text-xs">${labels.CANCEL_HINT}</p>`);
    expect(labels.CANCEL_HINT).toBe("You can cancel it until it's first sent to the provider. Cancelled generations are refunded.");
    expect(labels.jobStatusCopy(jobOf("claimed"))?.description).not.toContain("Waiting to start");
  });

  it("doesn't poll when nothing listed is queued or generating", () => {
    const html = render({
      media: [
        entry(MARA, "Mara", { latestJob: jobOf("completed"), references: [image(IMG1)], generationsUsed: 1 }),
        entry(OLD, "Elder Wynn", { latestJob: jobOf("failed", { characterId: OLD, errorCode: "TIMEOUT", creditsRefunded: true }) }),
      ],
    });
    expect(html).not.toContain("Checking for new reference images");
    expect(card(html, "Mara")).not.toContain("Generating…");
  });

  it("polls for, and shows, a job still running for a character no longer in the current bible (e.g. a restored version)", () => {
    const html = render({
      media: [
        entry(MARA, "Mara", { latestJob: jobOf("completed"), references: [image(IMG1)], generationsUsed: 1 }),
        entry(OLD, "Elder Wynn", { latestJob: jobOf("running", { characterId: OLD }) }),
      ],
    });
    expect(html).toContain("Checking for new reference images");
    expect(card(html, "Mara")).not.toContain("Generating…");
    const departed = html.slice(html.indexOf("Not in the current story"));
    expect(departed).toContain("Generating…");
    expect(departed).toContain("If it fails, your credits are refunded automatically.");
    // Read-only: no cancel (or anything else) there.
    expect(departed).not.toContain("<button");
  });

  it("shows a departed character's every ready image and its last job's outcome, refunded only when it was", () => {
    const html = render({
      media: [
        entry(
          OLD,
          "Elder Wynn",
          {
            references: [image(IMG2, OLD), image(IMG1, OLD)],
            latestJob: jobOf("failed", { characterId: OLD, errorCode: "REFUSED", creditsRefunded: false }),
          },
          { approvedAssetId: IMG1 },
        ),
      ],
    });
    const departed = html.slice(html.indexOf("Not in the current story"));
    expect(departed).toContain(`<img src="/api/media/assets/${IMG1}" loading="lazy" alt="Elder Wynn — approved reference image"`);
    expect(departed).toContain(`<img src="/api/media/assets/${IMG2}" loading="lazy" alt="Elder Wynn — reference image 2"`);
    expect(departed.match(/<img /g)).toHaveLength(2);
    expect(departed).toContain("The last generation failed");
    expect(departed).toContain(describeMediaFailure("REFUSED", { refunded: false }));
    expect(departed).not.toContain("were refunded");
    expect(departed).not.toContain("<button");
    expect(html).not.toContain("Checking for new reference images");
  });

  it("explains a failed job, saying refunded only when it was", () => {
    const refunded = card(
      render({ media: [entry(MARA, "Mara", { latestJob: jobOf("failed", { errorCode: "TIMEOUT", creditsRefunded: true }) })] }),
      "Mara",
    );
    expect(refunded).toContain("The last generation failed");
    expect(refunded).toContain(describeMediaFailure("TIMEOUT", { refunded: true }));
    expect(refunded).toContain("Your credits were refunded.");
    expect(disabled(generateButton(refunded))).toBe(false);

    const pending = card(
      render({ media: [entry(MARA, "Mara", { latestJob: jobOf("failed", { errorCode: "REFUSED", creditsRefunded: false }) })] }),
      "Mara",
    );
    expect(pending).toContain(describeMediaFailure("REFUSED", { refunded: false }));
    expect(pending).toContain("Your refund is pending.");
    expect(pending).not.toContain("were refunded");
  });

  it("explains a cancelled job", () => {
    const html = card(render({ media: [entry(MARA, "Mara", { latestJob: jobOf("cancelled", { creditsRefunded: true }) })] }), "Mara");
    expect(html).toContain(describeMediaFailure("CANCELLED", { refunded: true }));
  });

  it("shows candidates through the same-origin asset route, lazily, with alt text", () => {
    const html = card(render({ media: [entry(MARA, "Mara", { references: [image(IMG2), image(IMG1)], generationsUsed: 2 })] }), "Mara");
    expect(html).toContain(
      `<img src="/api/media/assets/${IMG2}" loading="lazy" alt="Mara — reference image 2" width="768" height="1376"`,
    );
    expect(html).toContain(`<img src="/api/media/assets/${IMG1}" loading="lazy" alt="Mara — reference image 1"`);
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).not.toMatch(/src="https?:/);
    // Nothing approved yet: each can be approved.
    expect(html.match(/>Approve<span class="sr-only">/g)).toHaveLength(2);
    expect(html).not.toContain("Use this instead");
    expect(html).toContain("A reference guides future images; it doesn't guarantee an identical look.");
    expect(html).toContain(`${MEDIA_LIMITS.regenerationsPerSubject - 2} of ${MEDIA_LIMITS.regenerationsPerSubject} generations left for Mara.`);
  });

  it("marks the approved reference, offers 'Use this instead' for the others and 'Clear approval'", () => {
    const html = card(
      render({ media: [entry(MARA, "Mara", { references: [image(IMG2), image(IMG1)] }, { approvedAssetId: IMG1 })] }),
      "Mara",
    );
    expect(html.match(/Approved reference/g)).toHaveLength(2); // the card's badge and the tile's
    expect(html).toContain("Clear approval<span class=\"sr-only\"> of Mara — reference image 1</span>");
    expect(html).toContain("Use this instead<span class=\"sr-only\"> Mara — reference image 2</span>");
    expect(html).not.toContain(">Approve<");
  });

  it("keeps one button per image (approve / use instead / clear) in the same place, so focus stays on it when the approval changes", () => {
    const approvedHtml = card(
      render({ media: [entry(MARA, "Mara", { references: [image(IMG2), image(IMG1)] }, { approvedAssetId: IMG1 })] }),
      "Mara",
    );
    const noneHtml = card(render({ media: [entry(MARA, "Mara", { references: [image(IMG2), image(IMG1)] })] }), "Mara");
    const stable = (id: string) =>
      new RegExp(
        `</div><div class="flex flex-wrap items-center gap-2">(?:<span[^>]*data-slot="badge"[^>]*>(?:(?!</span>)[\\s\\S])*Approved reference</span>)?<button[^>]*data-card-focus="tile:${id}"`,
      );
    for (const [html, id, label] of [
      [approvedHtml, IMG1, "Clear approval"],
      [approvedHtml, IMG2, "Use this instead"],
      [noneHtml, IMG1, "Approve"],
      [noneHtml, IMG2, "Approve"],
    ] as const) {
      const markup = tile(html, id);
      expect(markup.match(/<button/g), `${id} ${label}`).toHaveLength(1);
      expect(markup, `${id} ${label}`).toMatch(stable(id));
      expect(markup).toContain(`>${label}<span class="sr-only">`);
    }
  });

  it("marks where focus goes after an action: the heading (fallback), the job status, the first field, Save and Generate", () => {
    const html = card(render({ media: [entry(MARA, "Mara", { latestJob: jobOf("queued"), generationsUsed: 1 })] }), "Mara");
    expect(html).toMatch(/<h3 id="character-[^"]+-name" class="[^"]*outline-none[^"]*" tabindex="-1" data-card-focus="heading">Mara<\/h3>/);
    expect(html).toMatch(/<div data-slot="alert" role="status"[^>]*tabindex="-1" data-card-focus="status"/);
    expect(html.match(/data-card-focus="appearance"/g)).toHaveLength(1);
    expect(html).toMatch(/<textarea[^>]*name="appearance"[^>]*data-card-focus="appearance"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*data-card-focus="save"/);
    expect(html.match(/data-card-focus="generate"/g)).toHaveLength(1);
  });

  it("ignores an approval whose image isn't among the ready images", () => {
    const html = card(render({ media: [entry(MARA, "Mara", { references: [image(IMG2)] }, { approvedAssetId: IMG1 })] }), "Mara");
    expect(html).not.toContain("Approved reference");
    expect(html).toContain(">Approve<");
  });

  it("disables Generate once the regeneration limit is reached", () => {
    const used = MEDIA_LIMITS.regenerationsPerSubject;
    const html = card(render({ media: [entry(MARA, "Mara", { generationsUsed: used })] }), "Mara");
    expect(disabled(generateButton(html))).toBe(true);
    expect(html).toContain(`You've generated ${used} reference images for Mara, the most allowed.`);
    expect(html).toContain(`0 of ${used} generations left for Mara.`);
  });

  it.each<[CreditTopUpPath, RegExp]>([
    [{ kind: "upgrade" }, /Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\.<\/span>/],
    [{ kind: "unavailable" }, /More credits can't be added right now; your saved work stays available\.<\/span>/],
    [{ kind: "manage" }, /open Billing<\/a>\.<\/span>/],
  ])("below the cost: disabled, and the sentence ends with the server's top-up path (%o)", (creditPath, ending) => {
    const html = card(render({ media: [entry(MARA, "Mara")], balance: 4, creditPath }), "Mara");
    expect(disabled(generateButton(html))).toBe(true);
    expect(html).toContain(`Not enough credits: a reference image costs ${COST} and you have 4 credits. `);
    expect(html).toMatch(ending);
    // The button points at the explanation.
    const describedBy = /aria-describedby="([^"]+)"/.exec(generateButton(html))?.[1];
    expect(describedBy).toMatch(/^character-[A-Za-z0-9_-]+-generate-blocked$/);
    expect(html).toMatch(new RegExp(`<p id="${describedBy}"[^>]*>[\\s\\S]*?Not enough credits`));
  });

  it("gives every card its own element ids, whatever script the names use", () => {
    const html = render({ characters: [{ name: "林夏", role: "protagonist" }, { name: "陈默", role: "rival" }] });
    const ids = [...html.matchAll(/ id="(character-[^"]+-appearance)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(html).toContain(">林夏</h3>");
  });

  it("lets the server decide when the balance couldn't be read", () => {
    const html = card(render({ media: [entry(MARA, "Mara")], balance: null }), "Mara");
    expect(disabled(generateButton(html))).toBe(false);
    expect(html).not.toContain("Not enough credits");
  });

  it("gives a reason other than credits when both apply (the profile comes first)", () => {
    const html = card(render({ media: [entry(MARA, "Mara", {}, { appearance: " " })], balance: 0 }), "Mara");
    expect(html).toContain(MEDIA_ERROR_MESSAGES.APPEARANCE_REQUIRED);
    expect(html).not.toContain("Not enough credits");
  });

  it("lists profiles of characters no longer in the current bible read-only", () => {
    const html = render({
      media: [
        entry(MARA, "Mara"),
        entry(OLD, "Elder Wynn", { references: [image(IMG1, OLD)] }, { approvedAssetId: IMG1, wardrobe: "" }),
      ],
    });
    const departed = html.slice(html.indexOf("Not in the current story"));
    expect(departed).toContain("Elder Wynn");
    expect(departed).toContain("Their descriptions and images are kept");
    expect(departed).toContain(`<img src="/api/media/assets/${IMG1}" loading="lazy" alt="Elder Wynn — approved reference image"`);
    expect(departed).toContain("Tall, grey eyes, weathered hands");
    expect(departed).not.toContain("<form");
    expect(departed).not.toContain("<button");
    expect(departed).not.toContain("Wardrobe");
    // No card for it.
    expect(html).not.toContain(">Elder Wynn</h3>");
  });
});

describe("character reference labels", () => {
  const base = { name: "Mara", saved: { appearance: "Tall" }, dirty: false, job: null, generationsUsed: 0, balance: 100, cost: 10 };

  it("gives the first reason that applies, in order", () => {
    expect(labels.generateState(base)).toEqual({ reason: null, insufficient: false });
    expect(labels.generateState({ ...base, saved: null, dirty: true, balance: 0 }).reason).toMatch(/save it first/);
    expect(labels.generateState({ ...base, dirty: true, job: jobOf("running") }).reason).toBe(
      "Save your changes first: the image is made from the saved description.",
    );
    expect(labels.generateState({ ...base, saved: { appearance: "  " }, job: jobOf("queued") }).reason).toBe(
      MEDIA_ERROR_MESSAGES.APPEARANCE_REQUIRED,
    );
    expect(labels.generateState({ ...base, job: jobOf("queued"), generationsUsed: 5 }).reason).toMatch(/being generated/);
    expect(labels.generateState({ ...base, generationsUsed: 5, balance: 0 })).toEqual({
      reason: `You've generated ${MEDIA_LIMITS.regenerationsPerSubject} reference images for Mara, the most allowed.`,
      insufficient: false,
    });
    expect(labels.generateState({ ...base, balance: 9 })).toEqual({ reason: null, insufficient: true });
    expect(labels.generateState({ ...base, balance: 10 })).toEqual({ reason: null, insufficient: false });
    expect(labels.generateState({ ...base, balance: null })).toEqual({ reason: null, insufficient: false });
    // A finished job doesn't block.
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(labels.generateState({ ...base, job: jobOf(status) }).reason, status).toBeNull();
    }
  });

  it("knows which jobs are still running", () => {
    for (const status of ["claimed", "queued", "running", "provider_processing", "reconciling"] as const) {
      expect(labels.isActiveJob(jobOf(status)), status).toBe(true);
    }
    for (const status of ["completed", "failed", "cancelled"] as const) expect(labels.isActiveJob(jobOf(status)), status).toBe(false);
    expect(labels.isActiveJob(null)).toBe(false);
  });

  it("says nothing about a completed job or none", () => {
    expect(labels.jobStatusCopy(null)).toBeNull();
    expect(labels.jobStatusCopy(jobOf("completed"))).toBeNull();
  });

  it("matches names the way the server does", () => {
    const media = [entry(MARA, "Mara"), entry(JONAH, "Jonah", {}, { nameKey: "jonah" })];
    expect(labels.profileForName(media, " mara ")?.profile.id).toBe(MARA);
    expect(labels.profileForName(media, "JONAH")?.profile.id).toBe(JONAH);
    expect(labels.profileForName(media, "Wynn")).toBeNull();
  });

  it("sends focus after each action to an element that is still there", () => {
    expect(labels.focusAfterAction({ kind: "approve", imageId: IMG1 })).toBe(`tile:${IMG1}`);
    expect(labels.focusAfterAction({ kind: "clear", imageId: IMG2 })).toBe(`tile:${IMG2}`);
    expect(labels.focusAfterAction({ kind: "cancel" })).toBe("status");
    expect(labels.focusAfterAction({ kind: "load-saved" })).toBe("appearance");
    expect(labels.focusAfterAction({ kind: "save", ok: true })).toBe("generate");
    expect(labels.focusAfterAction({ kind: "save", ok: false })).toBe("save");
    expect(labels.focusAfterAction({ kind: "generate", ok: true })).toBe("status");
    expect(labels.focusAfterAction({ kind: "generate", ok: false })).toBe("generate");
  });

  it("counts generations left down to zero, never below", () => {
    expect(labels.generationsLeft(0)).toBe(MEDIA_LIMITS.regenerationsPerSubject);
    expect(labels.generationsLeft(MEDIA_LIMITS.regenerationsPerSubject + 2)).toBe(0);
  });
});

describe("character profile form state", () => {
  const saved = (revision: number, appearance = `look ${revision}`) => ({ revision, appearance, wardrobe: "", consistentTraits: "" });

  it("starts from the saved profile, clean", () => {
    const state = form.initialProfileForm(saved(3));
    expect(state).toEqual({ base: saved(3), draft: { appearance: "look 3", wardrobe: "", consistentTraits: "" }, seen: 3 });
    expect(form.isDirty(state)).toBe(false);
  });

  it("takes a newer saved profile while there are no unsaved edits (its revision is sent from then on)", () => {
    const next = form.receiveSaved(form.initialProfileForm(saved(3)), saved(5));
    expect(next.base.revision).toBe(5);
    expect(next.draft.appearance).toBe("look 5");
    expect(form.changedElsewhere(next, saved(5))).toBe(false);
  });

  it("keeps unsaved edits (and the revision they started from) when a newer profile arrives, and says so", () => {
    const editing = form.editField(form.initialProfileForm(saved(3)), "appearance", "my edit");
    const next = form.receiveSaved(editing, saved(5));
    expect(next.draft.appearance).toBe("my edit");
    // The save goes out with revision 3, so the server refuses it (PROFILE_CHANGED) instead of overwriting 5.
    expect(next.base.revision).toBe(3);
    expect(next.seen).toBe(5);
    expect(form.changedElsewhere(next, saved(5))).toBe(true);
    // Loading the saved one drops the edits.
    expect(form.loadSaved(saved(5))).toEqual(form.initialProfileForm(saved(5)));
  });

  it("returns the same state when nothing new arrived", () => {
    const state = form.editField(form.initialProfileForm(saved(3)), "wardrobe", "coat");
    expect(form.receiveSaved(state, saved(3))).toBe(state);
  });

  it("after its own save, starts from what was saved, whichever arrives first", () => {
    const editing = form.editField(form.initialProfileForm(saved(3)), "appearance", " tall ");
    // The save's answer first, then the page's refresh with the same revision.
    const answered = form.afterSave(editing, saved(4, "tall"));
    expect(answered).toEqual({ base: saved(4, "tall"), draft: { appearance: "tall", wardrobe: "", consistentTraits: "" }, seen: 4 });
    expect(form.receiveSaved(answered, saved(4, "tall"))).toBe(answered);
    // The refresh first (the edits are kept for a moment), then the answer.
    const refreshed = form.receiveSaved(editing, saved(4, "tall"));
    expect(form.afterSave(refreshed, saved(4, "tall"))).toEqual(answered);
  });

  it("takes the newer saved profile once edits made meanwhile are undone by hand (never stuck on the old revision)", () => {
    const newer = { revision: 2, appearance: "silver hair", wardrobe: "long coat", consistentTraits: "scar" };
    let state = form.editField(form.initialProfileForm(saved(1)), "appearance", "look 1, taller");
    state = form.receiveSaved(state, newer);
    expect(form.changedElsewhere(state, newer)).toBe(true);
    state = form.editField(state, "appearance", "look 1"); // back to what it started from: nothing unsaved
    expect(form.isDirty(state)).toBe(false);

    // The next render still shows revision 2: the form takes it (the description, and the revision a save or generation sends).
    const next = form.receiveSaved(state, newer);
    expect(next).toEqual({ base: newer, draft: { appearance: "silver hair", wardrobe: "long coat", consistentTraits: "scar" }, seen: 2 });
    expect(form.changedElsewhere(next, newer)).toBe(false);
    // And then nothing more to take: the same state (the card compares by identity).
    expect(form.receiveSaved(next, newer)).toBe(next);
  });

  it("ignores an older revision than the form started from (a page that hasn't caught up after the form's own save)", () => {
    const answered = form.afterSave(form.initialProfileForm(saved(3)), saved(4, "tall"));
    // Never back to revision 3 (its description, and the revision a generation would send).
    expect(form.receiveSaved(answered, saved(3))).toBe(answered);
    const editing = form.editField(answered, "appearance", "taller");
    expect(form.receiveSaved(editing, saved(3))).toBe(editing);
    // Not "saved somewhere else": revision 3 is older, not another tab's save.
    expect(form.changedElsewhere(editing, saved(3))).toBe(false);
    expect(form.receiveSaved(form.initialProfileForm(saved(4)), saved(4))).toEqual(form.initialProfileForm(saved(4)));
  });

  it("before the first save (revision 0), a profile saved in another tab is recorded while there are edits", () => {
    const editing = form.editField(form.initialProfileForm(saved(0, "")), "appearance", "my edit");
    const next = form.receiveSaved(editing, saved(1));
    expect(next).toEqual({ ...editing, seen: 1 });
    expect(form.changedElsewhere(next, saved(1))).toBe(true);
    // Without edits it's taken.
    expect(form.receiveSaved(form.initialProfileForm(saved(0, "")), saved(1))).toEqual(form.initialProfileForm(saved(1)));
  });
});

// ---------------------------------------------------------------- video shots (P1.3)

const { VideoShots } = await import("@/components/media/video-shots");
const shotLabels = await import("@/components/media/shot-labels");
const shotForm = await import("@/components/media/shot-form");
const { SHOTS_POLL, shotsPollSchedule, startShotsPolling } = await import("@/components/media/shots-processing");
const { sampleEpisodeScript } = await import("@/tests/support/fake-ai");
const { mediaJobCost } = await import("@/lib/config/credits");

type ShotsProps = Parameters<typeof VideoShots>[0];
type ShotMediaEntry = NonNullable<ShotsProps["shots"]>[number];
type ShotJobRow = NonNullable<ShotMediaEntry["keyframeJob"]>;

const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ANCESTOR = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOT1 = "00000000-0000-4000-8000-0000000005a1";
const SHOT2 = "00000000-0000-4000-8000-0000000005b2";
const KF1 = "00000000-0000-4000-8000-0000000006a1";
const KF2 = "00000000-0000-4000-8000-0000000006a2";
const TAKE1 = "00000000-0000-4000-8000-0000000007a1";
const TAKE2 = "00000000-0000-4000-8000-0000000007a2";
const ELIAS = "00000000-0000-4000-8000-0000000000c4";
const KEYFRAME_PRICE = `${MEDIA_CREDIT_COSTS.IMAGE} credits`;

function shotJobOf(kind: "keyframe" | "video_clip", status: ShotJobRow["status"], extra: Partial<ShotJobRow> = {}): ShotJobRow {
  return {
    id: kind === "keyframe" ? "00000000-0000-4000-8000-0000000008a1" : "00000000-0000-4000-8000-0000000008b1",
    shotId: SHOT1,
    kind,
    status,
    creditsCharged: 10,
    creditsRefunded: false,
    submittedAt: null,
    completedAt: null,
    errorCode: null,
    errorRetryable: null,
    outputAssetId: null,
    createdAt: "2026-10-11T10:00:00.000Z",
    updatedAt: "2026-10-11T10:00:00.000Z",
    ...extra,
  };
}

function keyframe(id: string, shotId = SHOT1) {
  return { id, shotId, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-11T10:00:00.000Z" };
}

function take(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    shotId: SHOT1,
    jobId: null,
    mime: "video/mp4",
    width: 720,
    height: 1280,
    durationMs: 5_040,
    hasAudio: true,
    byteSize: 4_000_000,
    createdAt: "2026-10-11T10:00:00.000Z",
    ...extra,
  };
}

function shotEntry(extra: Partial<ShotMediaEntry> = {}, shot: Partial<ShotMediaEntry["shot"]> = {}): ShotMediaEntry {
  return {
    shot: {
      id: SHOT1,
      storyId: STORY,
      episodeId: "00000000-0000-4000-8000-0000000000e1",
      episodeVersionId: VERSION,
      sceneNumber: 1,
      position: 0,
      prompt: "Handheld close-up on Mara's hands turning the ledger page.",
      durationSeconds: 5,
      audioMode: "native",
      keyframeAssetId: null,
      selectedTakeAssetId: null,
      locationId: null,
      revision: 3,
      createdAt: "2026-10-11T10:00:00.000Z",
      updatedAt: "2026-10-11T10:00:00.000Z",
      ...shot,
    },
    characterIds: [],
    keyframes: [],
    takes: [],
    keyframeJob: null,
    clipJob: null,
    keyframesUsed: 0,
    clipsUsed: 0,
    hasJobs: false,
    ...extra,
  };
}

/** The story's profiles: Mara Quinn with an approved reference, Elias Venn without. */
function castMedia(): CharacterMedia[] {
  return [
    entry(MARA, "Mara Quinn", { references: [image(IMG1)] }, { approvedAssetId: IMG1 }),
    entry(ELIAS, "Elias Venn"),
  ];
}

function renderShots(props: Partial<ShotsProps> = {}): string {
  return decode(
    renderToStaticMarkup(
      createElement(VideoShots, {
        storyId: STORY,
        shown: { id: VERSION, versionNumber: 2, kind: "episode" },
        pin: { id: VERSION, versionNumber: 2 },
        script: sampleEpisodeScript(3),
        shots: [],
        characterMedia: castMedia(),
        imageProvider: "gemini",
        videoProvider: "kling",
        balance: 1000,
        creditPath: { kind: "upgrade" },
        ...props,
      }),
    ),
  );
}

/** One shot card (its <li>, whose list items nest), by the shot's title within the first scene shown. */
function shotCard(html: string, title = "Shot 1"): string {
  const start = html.indexOf(`>${title}<span class="sr-only">`);
  expect(start, `${title} card`).toBeGreaterThan(-1);
  const from = html.lastIndexOf("<li", html.lastIndexOf("<h4", start));
  let depth = 0;
  const pattern = /<li\b|<\/li>/g;
  pattern.lastIndex = from;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    depth += match[0] === "</li>" ? -1 : 1;
    if (depth === 0) return html.slice(from, match.index + 5);
  }
  throw new Error("unterminated card");
}

function shotButton(html: string, kind: "keyframe" | "video_clip"): string {
  const match = new RegExp(`<button[^>]*data-shot-focus="generate:${kind}"[^>]*>[\\s\\S]*?</button>`).exec(html);
  expect(match, `generate ${kind} button`).not.toBeNull();
  return match![0];
}

const opening = (button: string) => /^<button[^>]*>/.exec(button)?.[0] ?? "";

/** A radio input's tag, by its name and value. */
function radio(html: string, name: string, value: string): string {
  const tag = [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)]
    .map((match) => match[0])
    .find((candidate) => candidate.includes(`name="${name}"`) && candidate.includes(`value="${value}"`));
  expect(tag, `radio ${name}=${value}`).toBeDefined();
  return tag!;
}

/** The add-shot form, whole. */
function addForm(html: string): string {
  const start = html.indexOf(">Add a shot</h3>");
  expect(start, "add-shot form").toBeGreaterThan(-1);
  const from = html.lastIndexOf("<form", start);
  return html.slice(from, html.indexOf("</form>", start) + 7);
}

describe("video shots section", () => {
  it("starts a fresh add-shot draft for another version: the form is keyed by the pinned version", async () => {
    const { AddShotForm } = await import("@/components/media/add-shot-form");
    type Node = { type?: unknown; key?: string | null; props?: { children?: unknown } } | null | undefined;
    const findForm = (node: unknown): Node => {
      if (Array.isArray(node)) {
        for (const item of node) {
          const found = findForm(item);
          if (found) return found;
        }
        return null;
      }
      if (!node || typeof node !== "object") return null;
      const element = node as NonNullable<Node>;
      if (element.type === AddShotForm) return element;
      return findForm(element.props?.children);
    };
    const tree = (props: Partial<ShotsProps>) =>
      VideoShots({
        storyId: STORY,
        shown: { id: VERSION, versionNumber: 2, kind: "episode" },
        pin: { id: VERSION, versionNumber: 2 },
        script: sampleEpisodeScript(3),
        shots: [],
        characterMedia: castMedia(),
        imageProvider: "gemini",
        videoProvider: "kling",
        balance: 1000,
        creditPath: { kind: "upgrade" },
        ...props,
      });
    // A ?version= link (or a new current version) re-renders the form in place: only a new key resets its draft.
    expect(findForm(tree({}))?.key).toBe(VERSION);
    expect(findForm(tree({ shown: { id: VERSION, versionNumber: 4, kind: "edit" }, pin: { id: ANCESTOR, versionNumber: 2 } }))?.key).toBe(ANCESTOR);
  });

  it("states the costs from config before anything is generated", () => {
    const html = renderShots();
    expect(html).toContain(
      '<h2 id="video-shots-heading" class="text-lg font-semibold outline-none" tabindex="-1" data-shots-focus="section">Video shots</h2>',
    );
    expect(html).toContain(`generate its keyframe (${KEYFRAME_PRICE})`);
    expect(html).toContain(
      `(${MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_SILENT} credits per second silent, ${MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_NATIVE_AUDIO} credits per second with sound)`,
    );
    expect(html).not.toContain("Simulated");
  });

  it.each([
    ["simulated", "simulated", "Simulated images and clips — local development only; no provider is called"],
    ["gemini", "simulated", "Simulated clips — local development only; no provider is called"],
    ["simulated", "kling", "Simulated images — local development only; no provider is called"],
  ] as const)("shows the simulated banner for image provider %s and video provider %s", (imageProvider, videoProvider, title) => {
    const html = renderShots({ imageProvider, videoProvider });
    expect(html).toContain(title);
    expect(html.match(/Simulated (images|clips)/g)).toHaveLength(1);
  });

  it("explains that shots need a generated version when an edit's generated version isn't loaded (nothing else)", () => {
    const html = renderShots({ shown: { id: VERSION, versionNumber: 4, kind: "edit" }, pin: null, script: null, shots: null });
    expect(html).toContain("Shots need a generated script version");
    expect(html).toContain("This version is a text edit, and the generated version it was edited from isn't among this episode's recent versions");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Shots couldn't be loaded");
    expect(html).not.toContain("Checking on your shots");
  });

  it("says when the shots of an edit belong to its generated version, and adds new ones to that version", () => {
    const html = renderShots({ shown: { id: VERSION, versionNumber: 4, kind: "edit" }, pin: { id: ANCESTOR, versionNumber: 2 } });
    expect(html).toContain("You're looking at a text edit. Its shots belong to version 2, the generated version it was edited from");
    expect(addForm(html)).toContain(`<input type="hidden" name="episodeVersionId" value="${ANCESTOR}"/>`);
  });

  it("pins new shots to the shown version itself when it is a generated one", () => {
    const html = renderShots();
    expect(html).not.toContain("You're looking at a text edit");
    expect(addForm(html)).toContain(`<input type="hidden" name="episodeVersionId" value="${VERSION}"/>`);
  });

  it("says when the shots couldn't be read, without cards, a form or polling", () => {
    const html = renderShots({ shots: null });
    expect(html).toContain("Shots couldn't be loaded");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Checking on your shots");
  });

  it("with no shots yet: says so and offers the add-shot form, prefilled from the first scene", () => {
    const html = renderShots();
    expect(html).toContain("No shots yet. Add the first one below.");
    const form = addForm(html);
    const scene = sampleEpisodeScript(3).scenes[0];
    // The scene's visual direction, then its first action lines.
    expect(form).toContain(`>${scene.visualDirection}\nFog presses against the cracked window.</textarea>`);
    expect(form).toContain(`maxLength="${MEDIA_LIMITS.promptMaxChars}"`);
    expect(form).toContain('<option value="1" selected="">Scene 1 · Lighthouse stairwell · Night</option>');
    expect(form).toContain('<option value="2">Scene 2 · Town archive · Day</option>');
    expect(radio(form, "durationSeconds", "5")).toContain('checked=""');
    expect(radio(form, "durationSeconds", "8")).not.toContain("checked");
    expect(radio(form, "audioMode", "native")).toContain('checked=""');
    expect(radio(form, "audioMode", "off")).not.toContain("checked");
    expect(form).toContain(`Adding a shot is free. Its keyframe costs ${KEYFRAME_PRICE}; its clip is priced by length and sound — ${mediaJobCost({ kind: "video_clip", durationSeconds: 5, audioMode: "native" })} credits for 5 seconds with sound.`);
    expect(form).toContain(">Add shot</button>");
  });

  it("offers only the scene's characters with an approved reference, pre-checked, and says why the others can't be chosen", () => {
    const form = addForm(renderShots());
    const mara = /<input[^>]*name="characterIds"[^>]*value="([^"]*)"[^>]*>/.exec(form.slice(form.indexOf("Characters")));
    expect(mara?.[1]).toBe(MARA);
    expect(mara?.[0]).toContain('checked=""');
    expect(mara?.[0]).not.toContain('disabled=""');
    const inputs = [...form.matchAll(/<input[^>]*name="characterIds"[^>]*>/g)].map((match) => match[0]);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toContain(`value="${ELIAS}"`);
    expect(inputs[1]).toContain('disabled=""');
    expect(inputs[1]).not.toContain("checked");
    expect(form).toContain("No approved reference yet: approve one on the story page.");
    expect(form).toContain(`Up to ${MEDIA_LIMITS.maxCharactersPerShot}. Only characters with an approved reference can be chosen`);
  });

  it("pre-checks at most three characters and blocks a fourth until one is unchecked", () => {
    const script = sampleEpisodeScript(2);
    const names = ["Mara Quinn", "Elias Venn", "Juno Park", "Captain Rhee"];
    script.scenes[0] = { ...script.scenes[0], characters: names };
    const media = names.map((name, index) =>
      entry(`00000000-0000-4000-8000-0000000009a${index}`, name, { references: [image(IMG1)] }, { approvedAssetId: IMG1 }),
    );
    const form = addForm(renderShots({ script, characterMedia: media }));
    const inputs = [...form.matchAll(/<input[^>]*name="characterIds"[^>]*>/g)].map((match) => match[0]);
    expect(inputs).toHaveLength(4);
    for (const input of inputs.slice(0, 3)) {
      expect(input).toContain('checked=""');
      expect(input).not.toContain('disabled=""');
    }
    expect(inputs[3]).not.toContain("checked");
    expect(inputs[3]).toContain('disabled=""');
  });

  it("says a character without a visual profile needs one on the story page", () => {
    const form = addForm(renderShots({ characterMedia: [castMedia()[0]] }));
    expect(form).toContain("No visual profile yet: describe this character on the story page and approve a reference.");
    const inputs = [...form.matchAll(/<input[^>]*name="characterIds"[^>]*>/g)].map((match) => match[0]);
    expect(inputs[1]).toContain('value=""');
    expect(inputs[1]).toContain('disabled=""');
  });

  it("when the characters couldn't be read: says so and offers none of them", () => {
    const html = renderShots({ characterMedia: null });
    expect(html).toContain("Characters couldn't be loaded");
    const form = addForm(html);
    for (const input of form.matchAll(/<input[^>]*name="characterIds"[^>]*>/g)) expect(input[0]).toContain('disabled=""');
    expect(form).toContain("Characters couldn't be loaded.");
  });

  it("lists shots when the pinned version's scenes can't be read, but offers no form", () => {
    const html = renderShots({ script: null, shots: [shotEntry({}, { sceneNumber: 2 })] });
    expect(html).toContain("This version's scenes can't be read");
    expect(html).not.toContain(">Add a shot</h3>");
    expect(html).toContain('<h3 id="shots-scene-2-heading" class="text-base font-semibold">Scene 2</h3>');
  });

  it("stops offering the form at the version's shot limit", () => {
    const shots = Array.from({ length: MEDIA_LIMITS.shotsPerVersion }, (_, index) =>
      shotEntry({}, { id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, position: index }),
    );
    const html = renderShots({ shots });
    expect(html).toContain(`This script version has reached its limit of ${MEDIA_LIMITS.shotsPerVersion} shots.`);
    expect(html).not.toContain(">Add a shot</h3>");
  });

  it("groups shots by scene in scene order and numbers them within each scene", () => {
    const html = renderShots({
      shots: [
        shotEntry({}, { id: SHOT1, sceneNumber: 3, position: 0 }),
        shotEntry({}, { id: SHOT2, sceneNumber: 1, position: 0 }),
        shotEntry({}, { id: "00000000-0000-4000-8000-0000000005c3", sceneNumber: 1, position: 1 }),
      ],
    });
    const scene1 = html.indexOf('id="shots-scene-1-heading"');
    const scene3 = html.indexOf('id="shots-scene-3-heading"');
    expect(scene1).toBeGreaterThan(-1);
    expect(scene3).toBeGreaterThan(scene1);
    expect(html).toContain(">Scene 1 · Lighthouse stairwell · Night</h3>");
    const firstScene = html.slice(scene1, scene3);
    expect(firstScene.match(/>Shot \d<span class="sr-only"> of Scene 1/g)).toEqual([">Shot 1<span class=\"sr-only\"> of Scene 1", ">Shot 2<span class=\"sr-only\"> of Scene 1"]);
    // Each card has its own element ids.
    const ids = [...html.matchAll(/ id="(shot-[^"]+-prompt)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it("shows a shot's saved direction in its form, with the revision it was shown at", () => {
    const card = shotCard(renderShots({ shots: [shotEntry({ characterIds: [MARA] }, { durationSeconds: 8, audioMode: "off", revision: 7 })] }));
    expect(card).toContain(`<input type="hidden" name="shotId" value="${SHOT1}"/>`);
    expect(card).toContain('<input type="hidden" name="shotRevision" value="7"/>');
    expect(card).toContain(">Handheld close-up on Mara's hands turning the ledger page.</textarea>");
    expect(radio(card, "durationSeconds", "8")).toContain('checked=""');
    expect(radio(card, "durationSeconds", "5")).not.toContain("checked");
    expect(radio(card, "audioMode", "off")).toContain('checked=""');
    expect(card).toContain("8 s · Silent");
    expect(card).toContain('Characters: <span class="text-foreground">Mara Quinn</span>');
    // Nothing unsaved: Save stays disabled.
    expect(/<button[^>]*type="submit"[^>]*>/.exec(card)?.[0]).toContain('disabled=""');
  });

  it("says a shot without characters makes a scene-only keyframe", () => {
    expect(shotCard(renderShots({ shots: [shotEntry()] }))).toContain("No characters: the keyframe shows the scene only.");
  });

  it("offers Generate keyframe with its cost when the shot's characters have approved references", () => {
    const card = shotCard(renderShots({ shots: [shotEntry({ characterIds: [MARA] })] }));
    const button = shotButton(card, "keyframe");
    expect(opening(button)).not.toContain('disabled=""');
    expect(textOf(button)).toBe(`Generate keyframe for Scene 1 · Lighthouse stairwell · Night, Shot 1 · ${KEYFRAME_PRICE}`);
    expect(card).toContain(`${MEDIA_LIMITS.regenerationsPerSubject} of ${MEDIA_LIMITS.regenerationsPerSubject} keyframe generations left for this shot.`);
    expect(card).toContain("No keyframes yet.");
  });

  it("disables Generate keyframe until every character in the shot has an approved reference, with a link to the story page", () => {
    const card = shotCard(renderShots({ shots: [shotEntry({ characterIds: [MARA, ELIAS] })] }));
    expect(opening(shotButton(card, "keyframe"))).toContain('disabled=""');
    expect(card).toContain("Approve a reference image for Elias Venn on the story page first: keyframes use the approved references.");
    expect(card).toContain(`<a class="font-medium text-foreground underline underline-offset-4" href="/dashboard/stories/${STORY}">Open the story page</a>`);
  });

  it("leaves the reference check to the server when the characters couldn't be read", () => {
    const card = shotCard(renderShots({ characterMedia: null, shots: [shotEntry({ characterIds: [MARA] })] }));
    expect(opening(shotButton(card, "keyframe"))).not.toContain('disabled=""');
    expect(card).toContain("Characters: <span class=\"text-foreground\">A character</span>");
  });

  it.each([
    ["queued", "Queued", true],
    ["running", "Generating…", false],
    ["claimed", "Starting…", false],
  ] as const)("while the keyframe job is %s: '%s', Generate keyframe disabled, cancel only before it was sent", (status, title, cancellable) => {
    const html = renderShots({ shots: [shotEntry({ keyframeJob: shotJobOf("keyframe", status), keyframesUsed: 1, hasJobs: true })] });
    const card = shotCard(html);
    expect(card).toContain(`>${title}</div>`);
    expect(opening(shotButton(card, "keyframe"))).toContain('disabled=""');
    expect(card).toContain("A keyframe is being generated. Wait for it to finish.");
    expect(card.includes(">Cancel keyframe</button>")).toBe(cancellable);
    if (cancellable) expect(card).toContain(shotLabels.SHOT_CANCEL_HINT);
    // A keyframe queued again after a provider hiccup was sent once and can't be cancelled (the server refuses it):
    // the hint promises only "until it's first sent", like P1.2's.
    if (cancellable) expect(card).toContain("You can cancel it until it's first sent to the provider. Cancelled generations are refunded.");
    expect(shotLabels.SHOT_CANCEL_HINT).toBe(labels.CANCEL_HINT);
    expect(card).not.toMatch(/\d+\s?%/);
    expect(html).toContain("Checking on your shots");
    expect(html).toContain("A keyframe is queued or generating.");
  });

  it("disables Generate keyframe at the regeneration limit, and below its cost ends with the server's top-up path", () => {
    const limit = shotCard(renderShots({ shots: [shotEntry({ keyframesUsed: MEDIA_LIMITS.regenerationsPerSubject, hasJobs: true })] }));
    expect(opening(shotButton(limit, "keyframe"))).toContain('disabled=""');
    expect(limit).toContain(`You've generated ${MEDIA_LIMITS.regenerationsPerSubject} keyframes for this shot, the most allowed.`);
    expect(limit).toContain(`0 of ${MEDIA_LIMITS.regenerationsPerSubject} keyframe generations left for this shot.`);

    const poor = shotCard(renderShots({ balance: 4, creditPath: { kind: "unavailable" }, shots: [shotEntry()] }));
    expect(opening(shotButton(poor, "keyframe"))).toContain('disabled=""');
    expect(poor).toContain(
      `Not enough credits: a keyframe costs ${KEYFRAME_PRICE} and you have 4 credits. More credits can't be added right now; your saved work stays available.</span>`,
    );
    const describedBy = /aria-describedby="([^"]+)"/.exec(opening(shotButton(poor, "keyframe")))?.[1];
    expect(describedBy).toMatch(/^shot-[A-Za-z0-9_-]+-keyframe-blocked$/);

    const unknown = shotCard(renderShots({ balance: null, shots: [shotEntry()] }));
    expect(opening(shotButton(unknown, "keyframe"))).not.toContain('disabled=""');
    expect(unknown).not.toContain("Not enough credits");
  });

  it("shows keyframes through the same-origin asset route with approve / use instead / clear approval", () => {
    const none = shotCard(renderShots({ shots: [shotEntry({ keyframes: [keyframe(KF2), keyframe(KF1)], keyframesUsed: 2, hasJobs: true })] }));
    expect(none).toContain(`<img src="/api/media/assets/${KF2}" loading="lazy" alt="Scene 1 · Lighthouse stairwell · Night, Shot 1 — keyframe 2" width="768" height="1376"`);
    expect(none).not.toMatch(/src="https?:/);
    expect(none.match(/>Approve<span class="sr-only">/g)).toHaveLength(2);
    expect(none).toContain("Keyframes use the characters' approved references as a guide; they don't guarantee an identical look.");

    const approved = shotCard(
      renderShots({ shots: [shotEntry({ keyframes: [keyframe(KF2), keyframe(KF1)], keyframesUsed: 2, hasJobs: true }, { keyframeAssetId: KF1 })] }),
    );
    expect(approved).toContain("Keyframe approved");
    expect(approved).toContain(">Approved keyframe</span>");
    expect(approved).toContain('Clear approval<span class="sr-only"> of Scene 1 · Lighthouse stairwell · Night, Shot 1 — keyframe 1</span>');
    expect(approved).toContain('Use this instead<span class="sr-only"> Scene 1 · Lighthouse stairwell · Night, Shot 1 — keyframe 2</span>');
    // One button per image, focus target stable.
    expect(approved.match(/data-shot-focus="keyframe:/g)).toHaveLength(2);
  });

  it("gates Generate clip on an approved keyframe", () => {
    const card = shotCard(renderShots({ shots: [shotEntry({ keyframes: [keyframe(KF1)], keyframesUsed: 1, hasJobs: true })] }));
    expect(opening(shotButton(card, "video_clip"))).toContain('disabled=""');
    expect(card).toContain("Approve a keyframe first: the clip starts from it.");
  });

  it("prices Generate clip from the saved length and sound (the server's function)", () => {
    for (const [durationSeconds, audioMode] of [
      [5, "native"],
      [8, "off"],
      [8, "native"],
    ] as const) {
      const card = shotCard(
        renderShots({ shots: [shotEntry({ keyframes: [keyframe(KF1)], keyframesUsed: 1, hasJobs: true }, { keyframeAssetId: KF1, durationSeconds, audioMode })] }),
      );
      const button = shotButton(card, "video_clip");
      expect(opening(button)).not.toContain('disabled=""');
      expect(textOf(button)).toBe(
        `Generate clip for Scene 1 · Lighthouse stairwell · Night, Shot 1 · ${mediaJobCost({ kind: "video_clip", durationSeconds, audioMode })} credits`,
      );
      expect(card).toContain("Clips usually take a few minutes at the provider, sometimes much longer.");
    }
  });

  it("below a clip's cost: disabled, and the sentence ends with the server's top-up path", () => {
    const card = shotCard(
      renderShots({ balance: 99, shots: [shotEntry({ keyframes: [keyframe(KF1)], keyframesUsed: 1, hasJobs: true }, { keyframeAssetId: KF1 })] }),
    );
    expect(opening(shotButton(card, "video_clip"))).toContain('disabled=""');
    expect(card).toMatch(/Not enough credits: this clip costs 100 credits and you have 99 credits\. Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\.<\/span>/);
  });

  it.each([
    ["queued (never sent)", shotJobOf("video_clip", "queued"), "Waiting for a free generation slot", true],
    ["queued after a send", shotJobOf("video_clip", "queued", { submittedAt: "2026-10-11T10:01:00.000Z" }), "Checking with the provider", false],
    ["running", shotJobOf("video_clip", "running"), "Sending to the provider…", false],
    ["provider_processing", shotJobOf("video_clip", "provider_processing", { submittedAt: "2026-10-11T10:01:00.000Z" }), "Rendering at the provider (can take several minutes)", false],
    ["reconciling", shotJobOf("video_clip", "reconciling", { submittedAt: "2026-10-11T10:01:00.000Z" }), "Checking with the provider", false],
  ])("a clip %s: honest status, Generate clip disabled, cancel only before it was sent", (_label, job, title, cancellable) => {
    const html = renderShots({
      shots: [shotEntry({ keyframes: [keyframe(KF1)], keyframesUsed: 1, clipJob: job, clipsUsed: 1, hasJobs: true }, { keyframeAssetId: KF1 })],
    });
    const card = shotCard(html);
    expect(card).toContain(`>${title}</div>`);
    expect(opening(shotButton(card, "video_clip"))).toContain('disabled=""');
    expect(card).toContain("A clip is being generated. Wait for it to finish.");
    expect(card.includes(">Cancel clip</button>")).toBe(cancellable);
    expect(card.includes("Kling can't cancel a clip once it's submitted")).toBe(!cancellable);
    expect(card).not.toMatch(/\d+\s?%/);
    // The section polls with the long-wait copy for clips.
    expect(html).toContain("A clip is being made. Clips usually take a few minutes at the provider and sometimes much longer");
  });

  it("says the simulator can't cancel a submitted clip either, without naming Kling", () => {
    const card = shotCard(
      renderShots({
        videoProvider: "simulated",
        shots: [shotEntry({ clipJob: shotJobOf("video_clip", "provider_processing", { submittedAt: "2026-10-11T10:01:00.000Z" }), hasJobs: true })],
      }),
    );
    expect(card).toContain("Clips can't be cancelled once they're submitted to the provider.");
    expect(card).not.toContain("Kling");
  });

  it("explains a failed clip (refunded only when it was) and a cancelled one", () => {
    const refunded = shotCard(
      renderShots({ shots: [shotEntry({ clipJob: shotJobOf("video_clip", "failed", { errorCode: "EXPIRED", creditsRefunded: true }), hasJobs: true })] }),
    );
    expect(refunded).toContain("The last clip failed");
    expect(refunded).toContain(describeMediaFailure("EXPIRED", { refunded: true }));
    const pending = shotCard(
      renderShots({ shots: [shotEntry({ clipJob: shotJobOf("video_clip", "failed", { errorCode: "REFUSED", creditsRefunded: false }), hasJobs: true })] }),
    );
    expect(pending).toContain(describeMediaFailure("REFUSED", { refunded: false }));
    expect(pending).not.toContain("were refunded");
    const cancelled = shotCard(
      renderShots({ shots: [shotEntry({ clipJob: shotJobOf("video_clip", "cancelled", { creditsRefunded: true }), hasJobs: true })] }),
    );
    expect(cancelled).toContain(describeMediaFailure("CANCELLED", { refunded: true }));
    const failedKeyframe = shotCard(
      renderShots({ shots: [shotEntry({ keyframeJob: shotJobOf("keyframe", "failed", { errorCode: "TIMEOUT", creditsRefunded: true }), hasJobs: true })] }),
    );
    expect(failedKeyframe).toContain("The last keyframe failed");
    expect(opening(shotButton(failedKeyframe, "keyframe"))).not.toContain('disabled=""');
  });

  it("plays takes from the same-origin asset route (metadata only until played), with download and take selection", () => {
    const card = shotCard(
      renderShots({
        shots: [
          shotEntry(
            { keyframes: [keyframe(KF1)], takes: [take(TAKE2, { hasAudio: false, durationMs: 8_000 }), take(TAKE1)], clipsUsed: 2, keyframesUsed: 1, hasJobs: true },
            { keyframeAssetId: KF1, selectedTakeAssetId: TAKE1 },
          ),
        ],
      }),
    );
    const video = new RegExp(`<video[^>]*src="/api/media/assets/${TAKE1}"[^>]*>`).exec(card)?.[0] ?? "";
    expect(video).toContain('controls=""');
    expect(video).toContain('playsInline=""');
    expect(video).toContain('preload="metadata"');
    expect(video).toContain('aria-label="Scene 1 · Lighthouse stairwell · Night, Shot 1 — take 1"');
    expect(card).not.toMatch(/src="https?:/);
    expect(card).toMatch(new RegExp(`<a href="/api/media/assets/${TAKE1}\\?download=1" download=""[^>]*>[\\s\\S]*?Download<span class="sr-only">`));
    expect(card).toContain("Take 1 · 5.0 s · with sound");
    expect(card).toContain("Take 2 · 8.0 s · silent");
    expect(card).toContain("Take selected");
    expect(card).toContain(">Selected take</span>");
    expect(card).toContain('Clear selection<span class="sr-only"> of Scene 1 · Lighthouse stairwell · Night, Shot 1 — take 1</span>');
    expect(card).toContain('Use this take instead<span class="sr-only"> Scene 1 · Lighthouse stairwell · Night, Shot 1 — take 2</span>');
    expect(card).toContain(`${MEDIA_LIMITS.regenerationsPerSubject - 2} of ${MEDIA_LIMITS.regenerationsPerSubject} clip generations left for this shot.`);

    const unselected = shotCard(renderShots({ shots: [shotEntry({ takes: [take(TAKE1)], clipsUsed: 1, hasJobs: true })] }));
    expect(unselected).toContain(">Select take<span class=\"sr-only\">");
    expect(unselected).not.toContain("Take selected");
  });

  it("ignores a keyframe or take pointer whose file isn't among the ready ones", () => {
    const card = shotCard(
      renderShots({ shots: [shotEntry({ keyframes: [keyframe(KF2)], takes: [take(TAKE2)], hasJobs: true }, { keyframeAssetId: KF1, selectedTakeAssetId: TAKE1 })] }),
    );
    expect(card).not.toContain("Keyframe approved");
    expect(card).not.toContain("Take selected");
    expect(opening(shotButton(card, "video_clip"))).toContain('disabled=""');
  });

  it("disables Generate clip at the regeneration limit", () => {
    const card = shotCard(
      renderShots({
        shots: [shotEntry({ keyframes: [keyframe(KF1)], keyframesUsed: 1, clipsUsed: MEDIA_LIMITS.regenerationsPerSubject, hasJobs: true }, { keyframeAssetId: KF1 })],
      }),
    );
    expect(opening(shotButton(card, "video_clip"))).toContain('disabled=""');
    expect(card).toContain(`You've generated ${MEDIA_LIMITS.regenerationsPerSubject} clips for this shot, the most allowed.`);
  });

  it("offers Remove only for a shot nothing was ever started for", () => {
    expect(shotCard(renderShots({ shots: [shotEntry()] }))).toContain("Remove shot");
    expect(shotCard(renderShots({ shots: [shotEntry({ keyframeJob: shotJobOf("keyframe", "cancelled"), hasJobs: true })] }))).not.toContain(
      "Remove shot",
    );
  });

  it("polls only while a keyframe or clip is queued or generating", () => {
    expect(renderShots({ shots: [shotEntry({ keyframeJob: shotJobOf("keyframe", "completed"), hasJobs: true })] })).not.toContain(
      "Checking on your shots",
    );
    expect(renderShots({ shots: [shotEntry({ clipJob: shotJobOf("video_clip", "failed"), hasJobs: true })] })).not.toContain(
      "Checking on your shots",
    );
    expect(renderShots({ shots: [shotEntry({ clipJob: shotJobOf("video_clip", "queued"), hasJobs: true })] })).toContain(
      "Checking on your shots",
    );
  });

  it("marks where focus goes after an action: the heading (fallback), statuses, the prompt, Save and both Generate buttons", () => {
    const card = shotCard(renderShots({ shots: [shotEntry({ keyframeJob: shotJobOf("keyframe", "queued"), clipJob: shotJobOf("video_clip", "failed"), hasJobs: true })] }));
    expect(card).toMatch(/<h4 id="shot-[^"]+-title" class="[^"]*outline-none[^"]*" tabindex="-1" data-shot-focus="heading">/);
    expect(card).toMatch(/role="status"[^>]*tabindex="-1" data-shot-focus="status:keyframe"/);
    expect(card).toMatch(/role="status"[^>]*tabindex="-1" data-shot-focus="status:video_clip"/);
    expect(card).toMatch(/<textarea[^>]*name="prompt"[^>]*data-shot-focus="prompt"/);
    expect(card).toMatch(/<button[^>]*type="submit"[^>]*data-shot-focus="save"/);
    expect(card.match(/data-shot-focus="generate:/g)).toHaveLength(2);
  });

  it("marks where focus goes after a removal: each card by its shot id, Remove itself, the add-shot heading and the section heading", () => {
    const html = renderShots({ shots: [shotEntry(), shotEntry({}, { id: SHOT2, position: 1 })] });
    expect(shotCard(html)).toMatch(new RegExp(`^<li [^>]*data-shot-id="${SHOT1}"`));
    expect(shotCard(html, "Shot 2")).toMatch(new RegExp(`^<li [^>]*data-shot-id="${SHOT2}"`));
    expect(shotCard(html)).toMatch(/<button[^>]*data-shot-focus="remove"[^>]*>[\s\S]*?Remove shot/);
    expect(html).toMatch(/<h3 id="add-shot-[^"]+-heading" class="[^"]*outline-none[^"]*" tabindex="-1" data-shots-focus="add-shot">Add a shot<\/h3>/);
    expect(html).toContain('tabindex="-1" data-shots-focus="section">Video shots</h2>');
  });
});

describe("video shot labels", () => {
  const scene = sampleEpisodeScript(2).scenes[0];

  it("starts a new shot's prompt from the scene's visual direction and first two action lines, bounded", () => {
    expect(shotLabels.shotPromptDraft(scene)).toBe(`${scene.visualDirection}\nFog presses against the cracked window.`);
    const many = {
      visualDirection: "Wide shot.",
      lines: [
        { kind: "dialogue" as const, character: "Mara Quinn", text: "Hi.", direction: null },
        { kind: "action" as const, character: null, text: "  She waits. ", direction: null },
        { kind: "action" as const, character: null, text: "The bell rings.", direction: null },
        { kind: "action" as const, character: null, text: "Never included.", direction: null },
      ],
    };
    expect(shotLabels.shotPromptDraft(many)).toBe("Wide shot.\nShe waits.\nThe bell rings.");
    expect(shotLabels.shotPromptDraft({ visualDirection: "x".repeat(3000), lines: [] })).toHaveLength(MEDIA_LIMITS.promptMaxChars);
  });

  it("matches a scene's names to profiles like the server does, once each, selectable only with an approved reference", () => {
    const cast = shotLabels.sceneCast(["Mara Quinn", " mara quinn ", "Elias Venn", "Juno Park"], castMedia());
    expect(cast).toEqual([
      { name: "Mara Quinn", characterId: MARA, selectable: true, reason: null },
      { name: "Elias Venn", characterId: ELIAS, selectable: false, reason: "No approved reference yet: approve one on the story page." },
      {
        name: "Juno Park",
        characterId: null,
        selectable: false,
        reason: "No visual profile yet: describe this character on the story page and approve a reference.",
      },
    ]);
    expect(shotLabels.sceneCast(["Mara Quinn"], null)).toEqual([
      { name: "Mara Quinn", characterId: null, selectable: false, reason: "Characters couldn't be loaded." },
    ]);
  });

  it("pre-checks at most the per-shot maximum of selectable characters", () => {
    const members = Array.from({ length: 5 }, (_, index) => ({ name: `C${index}`, characterId: `id-${index}`, selectable: index !== 1, reason: null }));
    expect(shotLabels.defaultCharacters(members)).toEqual(["id-0", "id-2", "id-3"]);
  });

  it("prices clips with the server's function, and refuses combinations it doesn't price", () => {
    expect(shotLabels.clipCost(5, "native")).toBe(mediaJobCost({ kind: "video_clip", durationSeconds: 5, audioMode: "native" }));
    expect(shotLabels.clipCost(8, "off")).toBe(120);
    expect(shotLabels.clipCost(6, "off")).toBeNull();
    expect(shotLabels.KEYFRAME_COST).toBe(MEDIA_CREDIT_COSTS.IMAGE);
  });

  it("gives the first reason Generate keyframe can't be used, in order", () => {
    const base = { dirty: false, missingReferences: [] as string[], job: null, used: 0, balance: 100, cost: 10 };
    expect(shotLabels.keyframeGenerateState(base)).toEqual({ reason: null, insufficient: false });
    expect(shotLabels.keyframeGenerateState({ ...base, dirty: true, missingReferences: ["Mara"], balance: 0 }).reason).toMatch(/^Save your changes first/);
    expect(shotLabels.keyframeGenerateState({ ...base, missingReferences: ["Mara", "Jonah"], job: shotJobOf("keyframe", "queued") }).reason).toBe(
      "Approve a reference image for Mara and Jonah on the story page first: keyframes use the approved references.",
    );
    expect(shotLabels.keyframeGenerateState({ ...base, job: shotJobOf("keyframe", "running"), used: 5 }).reason).toMatch(/being generated/);
    expect(shotLabels.keyframeGenerateState({ ...base, used: 5, balance: 0 })).toEqual({
      reason: `You've generated ${MEDIA_LIMITS.regenerationsPerSubject} keyframes for this shot, the most allowed.`,
      insufficient: false,
    });
    expect(shotLabels.keyframeGenerateState({ ...base, balance: 9 })).toEqual({ reason: null, insufficient: true });
    expect(shotLabels.keyframeGenerateState({ ...base, balance: null })).toEqual({ reason: null, insufficient: false });
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(shotLabels.keyframeGenerateState({ ...base, job: shotJobOf("keyframe", status) }).reason, status).toBeNull();
    }
  });

  it("gives the first reason Generate clip can't be used, in order", () => {
    const base = { dirty: false, keyframeApproved: true, job: null, used: 0, balance: 1000, cost: 100 as number | null };
    expect(shotLabels.clipGenerateState(base)).toEqual({ reason: null, insufficient: false });
    expect(shotLabels.clipGenerateState({ ...base, dirty: true, keyframeApproved: false }).reason).toBe(
      "Save your changes first: the clip is made from the saved direction.",
    );
    expect(shotLabels.clipGenerateState({ ...base, keyframeApproved: false, job: shotJobOf("video_clip", "queued") }).reason).toBe(
      "Approve a keyframe first: the clip starts from it.",
    );
    expect(shotLabels.clipGenerateState({ ...base, job: shotJobOf("video_clip", "provider_processing") }).reason).toBe(
      "A clip is being generated. Wait for it to finish.",
    );
    expect(shotLabels.clipGenerateState({ ...base, used: 5 }).reason).toMatch(/5 clips for this shot/);
    expect(shotLabels.clipGenerateState({ ...base, cost: null }).reason).toMatch(/can't be generated/);
    expect(shotLabels.clipGenerateState({ ...base, balance: 99 })).toEqual({ reason: null, insufficient: true });
    expect(shotLabels.clipGenerateState({ ...base, balance: null })).toEqual({ reason: null, insufficient: false });
  });

  it("never promises a queued keyframe hasn't run, and only lets a never-sent job be cancelled", () => {
    const queued = shotLabels.shotJobStatusCopy(shotJobOf("keyframe", "queued"), "keyframe", "kling");
    expect(queued).toMatchObject({ title: "Queued", cancellable: true, noCancel: null });
    expect(queued?.description).toContain("or for another try after a provider hiccup");
    for (const status of ["claimed", "running", "provider_processing", "reconciling", "failed", "cancelled"] as const) {
      expect(shotLabels.shotJobStatusCopy(shotJobOf("video_clip", status), "video_clip", "kling")?.cancellable, status).toBe(false);
    }
    expect(shotLabels.shotJobStatusCopy(shotJobOf("video_clip", "queued"), "video_clip", "kling")).toMatchObject({
      title: "Waiting for a free generation slot",
      cancellable: true,
      noCancel: null,
    });
    expect(shotLabels.shotJobStatusCopy(shotJobOf("video_clip", "queued", { submittedAt: "2026-10-11T10:00:00.000Z" }), "video_clip", "kling")).toMatchObject({
      title: "Checking with the provider",
      cancellable: false,
      noCancel: shotLabels.noCancelCopy("kling"),
    });
    expect(shotLabels.shotJobStatusCopy(null, "video_clip", "kling")).toBeNull();
    expect(shotLabels.shotJobStatusCopy(shotJobOf("video_clip", "completed"), "video_clip", "kling")).toBeNull();
    expect(shotLabels.noCancelCopy("kling")).toContain("Kling can't cancel a clip once it's submitted");
    expect(shotLabels.noCancelCopy("simulated")).not.toContain("Kling");
  });

  it("sends focus after each action to an element that is still there", () => {
    expect(shotLabels.focusAfterShotAction({ kind: "approve-keyframe", assetId: KF1 })).toBe(`keyframe:${KF1}`);
    expect(shotLabels.focusAfterShotAction({ kind: "select-take", assetId: TAKE1 })).toBe(`take:${TAKE1}`);
    expect(shotLabels.focusAfterShotAction({ kind: "cancel", job: "video_clip" })).toBe("status:video_clip");
    expect(shotLabels.focusAfterShotAction({ kind: "load-saved" })).toBe("prompt");
    expect(shotLabels.focusAfterShotAction({ kind: "save", ok: true })).toBe("save");
    expect(shotLabels.focusAfterShotAction({ kind: "generate", job: "keyframe", ok: true })).toBe("status:keyframe");
    expect(shotLabels.focusAfterShotAction({ kind: "generate", job: "video_clip", ok: false })).toBe("generate:video_clip");
    // A refused or unconfirmed removal: the card stays, focus goes back to Remove (else the heading).
    expect(shotLabels.focusAfterShotAction({ kind: "remove" })).toBe("remove");
  });

  it("moves focus out of a removed card: the next shot of the scene, the previous one, the add-shot form, the section heading", () => {
    const heading = (id: string) => `[data-shot-id="${id}"] [data-shot-focus="heading"]`;
    const tail = ['[data-shots-focus="add-shot"]', '[data-shots-focus="section"]'];
    expect(shotLabels.shotRemovalFocusOrder({ next: SHOT2, previous: SHOT1 })).toEqual([heading(SHOT2), heading(SHOT1), ...tail]);
    expect(shotLabels.shotRemovalFocusOrder({ next: null, previous: SHOT1 })).toEqual([heading(SHOT1), ...tail]);
    expect(shotLabels.shotRemovalFocusOrder({ next: null, previous: null })).toEqual(tail);
    // Never anything but an id in a selector.
    expect(shotLabels.shotRemovalFocusOrder({ next: 'x"] *, [a="', previous: "" })).toEqual(tail);
  });

  it("focuses the first target that is on the page and takes focus", () => {
    const focused: string[] = [];
    const element = (name: string, takesFocus = true) => ({
      name,
      focus() {
        focused.push(name);
        if (takesFocus) root.activeElement = this;
      },
    });
    const elements = new Map<string, ReturnType<typeof element>>([
      ["b", element("b", false)],
      ["c", element("c")],
      ["d", element("d")],
    ]);
    const root: { activeElement: unknown; querySelector(selector: string): unknown } = {
      activeElement: null,
      querySelector: (selector: string) => elements.get(selector) ?? null,
    };
    expect(shotLabels.focusFirst(root, ["a", "b", "c", "d"])).toBe(true);
    expect(focused).toEqual(["b", "c"]);
    expect(root.activeElement).toBe(elements.get("c"));
    expect(shotLabels.focusFirst(root, ["a", "b"])).toBe(false);
  });

  it("formats names, lengths and generations left", () => {
    expect(shotLabels.listNames(["A"])).toBe("A");
    expect(shotLabels.listNames(["A", "B", "C"])).toBe("A, B and C");
    expect(shotLabels.measuredDuration(5_040)).toBe("5.0 s");
    expect(shotLabels.measuredDuration(null)).toBeNull();
    expect(shotLabels.measuredDuration(0)).toBeNull();
    expect(shotLabels.shotGenerationsLeft(7)).toBe(0);
  });

  it("polls clips for longer than keyframes, and asks the worker to run at most every 15 s", () => {
    const image = shotsPollSchedule(false);
    const clip = shotsPollSchedule(true);
    const total = (schedule: typeof image) =>
      schedule.fastAttempts * SHOTS_POLL.fastIntervalMs + (schedule.maxAttempts - schedule.fastAttempts) * schedule.slowIntervalMs;
    expect(total(image)).toBeLessThanOrEqual(8 * 60_000);
    expect(total(clip)).toBeGreaterThan(total(image));
    expect(total(clip)).toBeLessThanOrEqual(35 * 60_000);
    expect(SHOTS_POLL.kickEveryMs).toBe(15_000);
  });
});

describe("shot direction form state", () => {
  const saved = (revision: number, prompt = `p${revision}`) => ({ revision, prompt, durationSeconds: 5, audioMode: "native" as const, locationId: null });

  it("takes a newer saved direction while there are no unsaved edits", () => {
    const next = shotForm.receiveShot(shotForm.initialShotForm(saved(3)), saved(5));
    expect(next.base.revision).toBe(5);
    expect(next.draft.prompt).toBe("p5");
    expect(shotForm.isShotDirty(next)).toBe(false);
  });

  it("keeps unsaved edits (and the revision they started from) when a newer direction arrives, and says so", () => {
    const editing = shotForm.editShot(shotForm.initialShotForm(saved(3)), { durationSeconds: 8 });
    const next = shotForm.receiveShot(editing, saved(5));
    expect(next.draft.durationSeconds).toBe(8);
    // The save and any start go out with revision 3, so the server refuses (SHOT_CHANGED) instead of overwriting 5.
    expect(next.base.revision).toBe(3);
    expect(shotForm.shotChangedElsewhere(next, saved(5))).toBe(true);
    expect(shotForm.receiveShot(next, saved(5))).toBe(next);
  });

  it("takes the newer saved direction once edits made meanwhile are undone by hand (never stuck on the old revision)", () => {
    const newer = { revision: 2, prompt: "p2", durationSeconds: 8, audioMode: "off" as const, locationId: null };
    let state = shotForm.editShot(shotForm.initialShotForm(saved(1)), { prompt: "p1 edited" });
    state = shotForm.receiveShot(state, newer);
    expect(shotForm.shotChangedElsewhere(state, newer)).toBe(true);
    state = shotForm.editShot(state, { prompt: "p1" }); // back to what it started from: nothing unsaved
    expect(shotForm.isShotDirty(state)).toBe(false);

    // The next refresh still shows revision 2: the form takes it (direction, length, sound, and the revision a start sends).
    const next = shotForm.receiveShot(state, newer);
    expect(next).toEqual({ base: newer, draft: { prompt: "p2", durationSeconds: 8, audioMode: "off", locationId: null }, seen: 2 });
    expect(shotForm.shotChangedElsewhere(next, newer)).toBe(false);
    // And then nothing more to take: the same state (callers compare by identity).
    expect(shotForm.receiveShot(next, newer)).toBe(next);
  });

  it("ignores an older revision than the form started from (a page that hasn't caught up after the form's own save)", () => {
    const answered = shotForm.afterShotSave(shotForm.initialShotForm(saved(3)), saved(4, "tall"));
    expect(shotForm.receiveShot(answered, saved(3))).toBe(answered);
    const editing = shotForm.editShot(answered, { prompt: "taller" });
    expect(shotForm.receiveShot(editing, saved(3))).toBe(editing);
    expect(shotForm.shotChangedElsewhere(editing, saved(3))).toBe(false);
    expect(shotForm.receiveShot(shotForm.initialShotForm(saved(4)), saved(4))).toEqual(shotForm.initialShotForm(saved(4)));
  });

  it("after its own save, starts from what was saved", () => {
    const editing = shotForm.editShot(shotForm.initialShotForm(saved(3)), { prompt: " tall " });
    const answered = shotForm.afterShotSave(editing, saved(4, "tall"));
    expect(answered).toEqual({ base: saved(4, "tall"), draft: { prompt: "tall", durationSeconds: 5, audioMode: "native", locationId: null }, seen: 4 });
    expect(shotForm.isShotDirty(answered)).toBe(false);
  });
});

describe("shots polling schedule", () => {
  /** A manual clock and timer queue around startShotsPolling. */
  function poll(clip: boolean, options: { visible?: () => boolean; kick?: () => Promise<void> } = {}) {
    let now = 1_000_000;
    let nextId = 0;
    const timers: { id: number; at: number; callback: () => void }[] = [];
    const kicks: number[] = [];
    const refreshes: number[] = [];
    let exhausted = 0;
    const started = now;
    const stop = startShotsPolling({
      clip,
      now: () => now,
      visible: options.visible ?? (() => true),
      kick: async () => {
        kicks.push(now - started);
        await options.kick?.();
      },
      refresh: () => refreshes.push(now - started),
      setTimer: (callback, ms) => {
        nextId += 1;
        timers.push({ id: nextId, at: now + ms, callback });
        return nextId;
      },
      clearTimer: (id) => {
        const index = timers.findIndex((timer) => timer.id === id);
        if (index >= 0) timers.splice(index, 1);
      },
      onExhausted: () => {
        exhausted += 1;
      },
    });
    async function step() {
      const timer = timers.shift();
      if (!timer) return false;
      now = timer.at;
      timer.callback();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      return true;
    }
    async function runAll() {
      while (await step());
    }
    return { stop, step, runAll, kicks, refreshes, timers, exhausted: () => exhausted };
  }

  it("refreshes on every check and asks the worker to run at most every 15 s (not before the start's own kick is 15 s old)", async () => {
    const poller = poll(false);
    for (let i = 0; i < 6; i += 1) await poller.step();
    expect(poller.refreshes).toEqual([5_000, 10_000, 15_000, 20_000, 25_000, 30_000]);
    expect(poller.kicks).toEqual([15_000, 30_000]);
  });

  it.each([false, true])("stops after the last check of its schedule (clip: %s) and says so once, never kicking more than every 15 s", async (clip) => {
    const poller = poll(clip);
    await poller.runAll();
    const schedule = shotsPollSchedule(clip);
    expect(poller.refreshes).toHaveLength(schedule.maxAttempts);
    expect(poller.exhausted()).toBe(1);
    expect(poller.timers).toHaveLength(0);
    const gaps = poller.kicks.map((at, index) => at - (index === 0 ? 0 : poller.kicks[index - 1]));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(SHOTS_POLL.kickEveryMs);
    const last = poller.refreshes[poller.refreshes.length - 1];
    expect(poller.kicks.length).toBeLessThanOrEqual(Math.floor(last / SHOTS_POLL.kickEveryMs));
    // Clips: every slow check (30 s apart) also asks the worker to run.
    if (clip) expect(poller.kicks.filter((at) => at > SHOTS_POLL.clipFastAttempts * SHOTS_POLL.fastIntervalMs)).toHaveLength(schedule.maxAttempts - schedule.fastAttempts);
  });

  it("neither refreshes nor kicks while the tab is hidden (the checks still count)", async () => {
    const poller = poll(false, { visible: () => false });
    await poller.runAll();
    expect(poller.refreshes).toEqual([]);
    expect(poller.kicks).toEqual([]);
    expect(poller.exhausted()).toBe(1);
  });

  it("stops when the section no longer renders it, even with a kick in flight", async () => {
    let release: () => void = () => {};
    const poller = poll(false, { kick: () => new Promise<void>((resolve) => (release = resolve)) });
    for (let i = 0; i < 2; i += 1) await poller.step();
    // The third check (15 s) waits for its kick; the component unmounts meanwhile.
    const third = poller.step();
    poller.stop();
    release();
    await third;
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(poller.kicks).toEqual([15_000]);
    expect(poller.refreshes).toEqual([5_000, 10_000]);
    expect(poller.timers).toHaveLength(0);

    const idle = poll(true);
    idle.stop();
    expect(idle.timers).toHaveLength(0);
  });
});
