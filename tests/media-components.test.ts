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
    expect(html).toContain('<h2 id="character-references-heading" class="text-lg font-semibold">Character references</h2>');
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
        entry(MARA, "Mara", { latestJob: jobOf("succeeded"), references: [image(IMG1)], generationsUsed: 1 }),
        entry(OLD, "Elder Wynn", { latestJob: jobOf("failed", { characterId: OLD, errorCode: "TIMEOUT", creditsRefunded: true }) }),
      ],
    });
    expect(html).not.toContain("Checking for new reference images");
    expect(card(html, "Mara")).not.toContain("Generating…");
  });

  it("polls for, and shows, a job still running for a character no longer in the current bible (e.g. a restored version)", () => {
    const html = render({
      media: [
        entry(MARA, "Mara", { latestJob: jobOf("succeeded"), references: [image(IMG1)], generationsUsed: 1 }),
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
    for (const status of ["succeeded", "failed", "cancelled"] as const) {
      expect(labels.generateState({ ...base, job: jobOf(status) }).reason, status).toBeNull();
    }
  });

  it("knows which jobs are still running", () => {
    for (const status of ["claimed", "queued", "running", "provider_processing", "reconciling"] as const) {
      expect(labels.isActiveJob(jobOf(status)), status).toBe(true);
    }
    for (const status of ["succeeded", "failed", "cancelled"] as const) expect(labels.isActiveJob(jobOf(status)), status).toBe(false);
    expect(labels.isActiveJob(null)).toBe(false);
  });

  it("says nothing about a succeeded job or none", () => {
    expect(labels.jobStatusCopy(null)).toBeNull();
    expect(labels.jobStatusCopy(jobOf("succeeded"))).toBeNull();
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
});
