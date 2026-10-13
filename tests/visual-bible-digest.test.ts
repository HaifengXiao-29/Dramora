import { describe, expect, it } from "vitest";

import type { EpisodeScript, Scene } from "@/lib/ai/schemas/episode";
import type { StoryBible } from "@/lib/ai/schemas/story";
import { EPISODE_LIMITS, TIMES_OF_DAY } from "@/lib/config/episodes";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { STORY_LIMITS } from "@/lib/config/stories";
import { VISUAL_BIBLE_DIGEST, VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";
import {
  buildLookDigest,
  castForRun,
  clip,
  collapse,
  lookNameKey,
  normalizeLocation,
  savedLooksDigest,
  scriptDigest,
  selectDigestScripts,
  storyDigest,
  type DigestScript,
  type SavedLook,
} from "@/lib/visual-bible/digest";
import { cjkStoryBible, sampleEpisodeScript, sampleScene, sampleStoryBible } from "@/tests/support/fake-ai";

/**
 * The visual bible's digest (lib/visual-bible/digest.ts): what a look draft
 * reads from the bible, the episode scripts and the saved looks — selected,
 * bounded and deterministic.
 */

const size = (value: unknown) => JSON.stringify(value).length;

/** A scene of sampleStoryBible()'s cast with chosen parts. */
function scene(number: number, overrides: Partial<Scene> = {}): Scene {
  return { ...sampleScene(number), ...overrides };
}

function script(scenes: Scene[]): EpisodeScript {
  return { ...sampleEpisodeScript(2), scenes };
}

const saved = (nameKey: string, fields: Partial<SavedLook> = {}): SavedLook => ({
  nameKey,
  displayName: nameKey,
  appearance: "",
  wardrobe: "",
  consistentTraits: "",
  ...fields,
});

describe("small helpers", () => {
  it("keys names as the database does", () => {
    expect(lookNameKey(" Mara Quinn ")).toBe("mara quinn");
  });

  it("normalizes a location: NFKC, whitespace collapsed and trimmed, lower-cased", () => {
    expect(normalizeLocation("  Town   Archive\n")).toBe("town archive");
    expect(normalizeLocation("ＴＯＷＮ　ARCHIVE")).toBe("town archive");
    expect(normalizeLocation("苏家 宴会厅")).toBe("苏家 宴会厅");
  });

  it("collapses whitespace to single spaces", () => {
    expect(collapse(" a\n\tb  c ")).toBe("a b c");
  });

  it("clips to a length in code units, never inside a surrogate pair, marking the cut", () => {
    expect(clip("short", 10)).toBe("short");
    expect(clip("abcdefghij", 10)).toBe("abcdefghij");
    expect(clip("abcdefghijk", 10)).toBe("abcdefghi…");
    const emoji = clip("ab😀😀😀", 5);
    expect(emoji).toBe("ab😀…");
    expect(emoji.isWellFormed()).toBe(true);
    expect(clip("a😀😀", 3)).toBe("a…");
  });
});

describe("castForRun", () => {
  const bible = sampleStoryBible();

  it("numbers the whole bible 1…n in bible order, keeping each name and its key", () => {
    expect(castForRun(bible, null)?.map(({ number, name, nameKey }) => ({ number, name, nameKey }))).toEqual([
      { number: 1, name: "Mara Quinn", nameKey: "mara quinn" },
      { number: 2, name: "Elias Venn", nameKey: "elias venn" },
      { number: 3, name: "Juno Park", nameKey: "juno park" },
    ]);
  });

  it("gives a redraft's one character the number 1, matched by name key", () => {
    const cast = castForRun(bible, "  juno PARK ");
    expect(cast).toHaveLength(1);
    expect(cast?.[0]).toMatchObject({ number: 1, name: "Juno Park", nameKey: "juno park" });
    expect(cast?.[0].character).toBe(bible.characters[2]);
  });

  it("is null for a name the bible doesn't have", () => {
    expect(castForRun(bible, "Nobody")).toBeNull();
  });
});

describe("storyDigest", () => {
  it("keeps the whole overview, world and season arc (an age may be stated anywhere)", () => {
    const bible = sampleStoryBible();
    expect(storyDigest(bible)).toEqual({ overview: bible.overview, world: bible.world, arc: bible.arc });
  });

  it("carries every bible field, so an age stated anywhere reaches the minors rule", () => {
    const bible = sampleStoryBible();
    const text = JSON.stringify(buildLookDigest({ bible, target: null, scripts: [], savedLooks: [] })?.digest);
    for (const value of [
      bible.arc.climax,
      bible.arc.beginning,
      bible.overview.centralQuestion,
      bible.overview.coreConflict,
      bible.overview.targetAudience,
      bible.characters[0].motivation,
      bible.characters[0].goal,
      bible.characters[0].weakness,
      bible.characters[0].personality,
      bible.characters[0].arc,
      bible.characters[0].relationships[0].relationship,
    ]) {
      expect(text).toContain(JSON.stringify(value).slice(1, -1));
    }
  });

  it("carries a minor's age even when only the core conflict, a goal or the season arc states it", () => {
    const bible = sampleStoryBible();
    const minor = {
      ...bible,
      overview: { ...bible.overview, coreConflict: "Mara must keep custody of her 12-year-old son Theo." },
      characters: bible.characters.map((character, index) => (index === 1 ? { ...character, goal: "Finish seventh grade." } : character)),
      arc: { ...bible.arc, beginning: "Her twelve-year-old son runs away." },
    };
    const text = JSON.stringify(buildLookDigest({ bible: minor, target: null, scripts: [], savedLooks: [] })?.digest);
    expect(text).toContain("12-year-old son Theo");
    expect(text).toContain("Finish seventh grade.");
    expect(text).toContain("twelve-year-old son runs away");
  });
});

describe("savedLooksDigest", () => {
  const cast = castForRun(sampleStoryBible(), null)!;

  it("lists the non-empty fields of each saved look by number, matched by key or display name", () => {
    const looks = savedLooksDigest(cast, [
      saved("juno park", { appearance: "Round glasses.", consistentTraits: "  " }),
      saved("stale key", { displayName: " MARA QUINN", wardrobe: "Oilskin coat." }),
      saved("elias venn"),
      saved("someone else", { appearance: "Not in the cast." }),
    ]);
    expect(looks).toEqual([
      { number: 1, wardrobe: "Oilskin coat." },
      { number: 3, appearance: "Round glasses." },
    ]);
  });

  it("keeps each field within its profile limit", () => {
    const [look] = savedLooksDigest(cast, [saved("mara quinn", { appearance: "x".repeat(MEDIA_LIMITS.appearanceMaxChars + 50) })]);
    expect(look.appearance).toHaveLength(MEDIA_LIMITS.appearanceMaxChars);
  });
});

describe("selectDigestScripts", () => {
  it("orders by episode, keeps one script per episode and at most the outline's largest episode count", () => {
    const entries = [5, 2, 2, 9, 1].map((episodeNumber, index) => ({ episodeNumber, index }));
    expect(selectDigestScripts(entries).map((entry) => [entry.episodeNumber, entry.index])).toEqual([
      [1, 4],
      [2, 1],
      [5, 0],
      [9, 3],
    ]);
    const many = Array.from({ length: 30 }, (_, index) => ({ episodeNumber: 30 - index }));
    const selected = selectDigestScripts(many);
    expect(VISUAL_BIBLE_LIMITS.episodesMax).toBe(STORY_LIMITS.episodesMax);
    expect(selected.map((entry) => entry.episodeNumber)).toEqual(Array.from({ length: VISUAL_BIBLE_LIMITS.episodesMax }, (_, i) => i + 1));
  });
});

describe("scriptDigest", () => {
  const bible = sampleStoryBible();
  const cast = castForRun(bible, null)!;

  it("is null when no script was read", () => {
    expect(scriptDigest(bible, cast, [])).toBeNull();
  });

  it("counts each character's episodes and scenes from scene.characters, by full name or distinct first name", () => {
    const scripts: DigestScript[] = [
      { episodeNumber: 2, script: script([scene(1, { characters: ["Mara"] }), scene(2, { characters: ["JUNO PARK", "Elias Venn"] })]) },
      { episodeNumber: 1, script: script([scene(1, { characters: ["Mara Quinn", "Elias Venn"] }), scene(2, { characters: ["Elias"] })]) },
    ];
    const digest = scriptDigest(bible, cast, scripts)!;
    expect(digest.episodes).toEqual([1, 2]);
    const byNumber = Object.fromEntries(digest.characters.map((entry) => [entry.number, entry]));
    expect(byNumber[1]).toMatchObject({ inEpisodes: [1, 2], scenes: 2 });
    expect(byNumber[2]).toMatchObject({ inEpisodes: [1, 2], scenes: 3 });
    expect(byNumber[3]).toMatchObject({ inEpisodes: [2], scenes: 1 });
  });

  it("lists the distinct places (first spelling) and the times of day in their fixed order", () => {
    const scripts: DigestScript[] = [
      {
        episodeNumber: 1,
        script: script([
          scene(1, { location: "Town  Archive", timeOfDay: "night" }),
          scene(2, { location: "town archive", timeOfDay: "dawn" }),
          scene(3, { location: "Lighthouse\nstairwell", timeOfDay: "night" }),
        ]),
      },
    ];
    const mara = scriptDigest(bible, cast, scripts)!.characters.find((entry) => entry.number === 1)!;
    expect(mara.locations).toEqual(["Town Archive", "Lighthouse stairwell"]);
    // TIMES_OF_DAY's order (day, night, dawn, dusk, continuous), not the scripts'.
    expect(mara.times).toEqual(["night", "dawn"]);
  });

  it("leaves out characters who appear in no scene", () => {
    const scripts: DigestScript[] = [{ episodeNumber: 1, script: script([scene(1, { characters: ["Mara Quinn"] })]) }];
    expect(scriptDigest(bible, cast, scripts)!.characters.map((entry) => entry.number)).toEqual([1]);
  });

  it("excerpts action lines and visual directions that name the character (never dialogue), with their scene", () => {
    const lines: Scene["lines"] = [
      { kind: "action", character: null, text: "Mara pulls her\nhood up against the rain.", direction: null },
      { kind: "dialogue", character: "Mara Quinn", text: "Mara never lies.", direction: null },
      { kind: "action", character: null, text: "The Marathon poster peels off the wall.", direction: null },
      { kind: "action", character: null, text: "Elias straightens his cufflinks.", direction: null },
    ];
    const scripts: DigestScript[] = [
      {
        episodeNumber: 3,
        script: script([scene(2, { lines, visualDirection: "Close on MARA's wet braid.", characters: ["Mara Quinn", "Elias Venn"] })]),
      },
    ];
    const digest = scriptDigest(bible, cast, scripts)!;
    const mara = digest.characters.find((entry) => entry.number === 1)!;
    expect(mara.excerpts).toEqual(["E3S2: Mara pulls her hood up against the rain.", "E3S2: Close on MARA's wet braid."]);
    const elias = digest.characters.find((entry) => entry.number === 2)!;
    expect(elias.excerpts).toEqual(["E3S2: Elias straightens his cufflinks."]);
  });

  it("matches CJK names as substrings, and uses no first name for them", () => {
    const zh: StoryBible = {
      ...sampleStoryBible(),
      characters: [
        { ...sampleStoryBible().characters[0], name: "苏晴" },
        { ...sampleStoryBible().characters[1], name: "顾言" },
      ],
    };
    const lines: Scene["lines"] = [
      { kind: "action", character: null, text: "苏晴推开宴会厅的门，婚纱拖在地上。", direction: null },
      { kind: "action", character: null, text: "顾言站在窗边。", direction: null },
    ];
    const scripts: DigestScript[] = [
      { episodeNumber: 1, script: script([scene(1, { characters: ["苏晴", "顾言"], lines, location: "苏家宴会厅", timeOfDay: "day" })]) },
    ];
    const digest = scriptDigest(zh, castForRun(zh, null)!, scripts)!;
    expect(digest.characters).toEqual([
      { number: 1, inEpisodes: [1], scenes: 1, times: ["day"], locations: ["苏家宴会厅"], excerpts: ["E1S1: 苏晴推开宴会厅的门，婚纱拖在地上。"] },
      { number: 2, inEpisodes: [1], scenes: 1, times: ["day"], locations: ["苏家宴会厅"], excerpts: ["E1S1: 顾言站在窗边。"] },
    ]);
  });

  it("never counts a CJK family name alone", () => {
    const family: StoryBible = {
      ...sampleStoryBible(),
      characters: [
        { ...sampleStoryBible().characters[0], name: "欧阳 娜娜" },
        { ...sampleStoryBible().characters[1], name: "欧阳峰" },
      ],
    };
    const lines: Scene["lines"] = [{ kind: "action", character: null, text: "欧阳峰推门而入。", direction: null }];
    const scripts: DigestScript[] = [
      { episodeNumber: 1, script: script([scene(1, { characters: ["欧阳", "欧阳 娜娜", "欧阳峰"], lines, visualDirection: "全景。" })]) },
    ];
    const digest = scriptDigest(family, castForRun(family, null)!, scripts)!;
    expect(digest.characters.map((entry) => [entry.number, entry.excerpts])).toEqual([
      [1, []],
      [2, ["E1S1: 欧阳峰推门而入。"]],
    ]);
  });

  it("doesn't use a first name two characters share", () => {
    const shared: StoryBible = {
      ...sampleStoryBible(),
      characters: [
        { ...sampleStoryBible().characters[0], name: "Mara Quinn" },
        { ...sampleStoryBible().characters[1], name: "Mara Venn" },
      ],
    };
    const scripts: DigestScript[] = [{ episodeNumber: 1, script: script([scene(1, { characters: ["Mara"] })]) }];
    expect(scriptDigest(shared, castForRun(shared, null)!, scripts)!.characters).toEqual([]);
  });

  it("spreads at most the configured number of excerpts over the season, each clipped", () => {
    const scenes = (episode: number) =>
      Array.from({ length: EPISODE_LIMITS.scenesMax }, (_, index) =>
        scene(index + 1, {
          characters: ["Mara Quinn"],
          lines: [{ kind: "action", character: null, text: `Mara, episode ${episode} scene ${index + 1}. ${"x".repeat(300)}`, direction: null }],
          visualDirection: "Wide on the harbour.",
        }),
      );
    const scripts = Array.from({ length: 4 }, (_, index) => ({ episodeNumber: index + 1, script: script(scenes(index + 1)) }));
    const mara = scriptDigest(bible, cast, scripts)!.characters[0];
    expect(mara.excerpts).toHaveLength(VISUAL_BIBLE_DIGEST.excerptsPerCharacter);
    expect(mara.excerpts.map((excerpt) => excerpt.slice(0, excerpt.indexOf(":")))).toEqual(["E1S1", "E1S9", "E2S5", "E3S1", "E3S9", "E4S5"]);
    for (const excerpt of mara.excerpts) {
      expect(excerpt.length).toBeLessThanOrEqual(VISUAL_BIBLE_DIGEST.excerptMaxChars);
      expect(excerpt.endsWith("…")).toBe(true);
    }
  });

  it("is deterministic and independent of the order the scripts come in", () => {
    const scripts: DigestScript[] = [
      { episodeNumber: 2, script: sampleEpisodeScript(3) },
      { episodeNumber: 1, script: sampleEpisodeScript(2) },
    ];
    expect(scriptDigest(bible, cast, scripts)).toEqual(scriptDigest(bible, cast, [...scripts].reverse()));
    expect(JSON.stringify(scriptDigest(bible, cast, scripts))).toBe(JSON.stringify(scriptDigest(bible, cast, scripts)));
  });
});

describe("buildLookDigest", () => {
  const bible = sampleStoryBible();
  const savedLooks = [
    saved("mara quinn", { appearance: "Dark braid." }),
    saved("elias venn", { wardrobe: "Charcoal three-piece suit." }),
  ];
  const scripts: DigestScript[] = [{ episodeNumber: 1, script: sampleEpisodeScript(2) }];

  it("for the whole cast: every character numbered, their saved looks and where they appear", () => {
    const built = buildLookDigest({ bible, target: null, scripts, savedLooks })!;
    expect(built.cast.map((member) => member.number)).toEqual([1, 2, 3]);
    expect(built.digest.story).not.toHaveProperty("otherCharacters");
    expect(built.digest.cast.map((entry) => entry.name)).toEqual(["Mara Quinn", "Elias Venn", "Juno Park"]);
    expect(built.digest.looks).toEqual([
      { number: 1, appearance: "Dark braid." },
      { number: 2, wardrobe: "Charcoal three-piece suit." },
    ]);
    expect(built.digest.scripts?.characters.map((entry) => entry.number)).toEqual([1, 2]);
  });

  it("for a redraft: only the target, as number 1, with the rest of the cast (and their saved looks) to stay distinct from", () => {
    const built = buildLookDigest({ bible, target: "Elias Venn", scripts, savedLooks })!;
    expect(built.cast.map(({ number, name }) => ({ number, name }))).toEqual([{ number: 1, name: "Elias Venn" }]);
    expect(built.digest.cast).toHaveLength(1);
    expect(built.digest.cast[0]).toMatchObject({ number: 1, name: "Elias Venn", role: "antagonist" });
    expect(built.digest.looks).toEqual([{ number: 1, wardrobe: "Charcoal three-piece suit." }]);
    expect(built.digest.story.otherCharacters).toEqual([
      { name: "Mara Quinn", role: "protagonist", look: { appearance: "Dark braid." } },
      { name: "Juno Park", role: "ally" },
    ]);
    expect(built.digest.scripts?.characters.map((entry) => entry.number)).toEqual([1]);
  });

  it("puts names on one line", () => {
    const multiline: StoryBible = { ...bible, characters: [{ ...bible.characters[0], name: "Mara\nQuinn" }, ...bible.characters.slice(1)] };
    const built = buildLookDigest({ bible: multiline, target: null, scripts: [], savedLooks: [] })!;
    expect(built.digest.cast[0].name).toBe("Mara Quinn");
    // The stored result keeps the bible's own name.
    expect(built.cast[0].name).toBe("Mara\nQuinn");
  });

  it("is null for a redraft of a name the bible doesn't have", () => {
    expect(buildLookDigest({ bible, target: "Nobody", scripts, savedLooks })).toBeNull();
  });
});

describe("the digest's budgets, worst case (a maximal CJK bible and 20 maximal scripts)", () => {
  const bible = cjkStoryBible(1);
  const names = bible.characters.map((character) => character.name);

  /** As many distinct, maximal places, excerpts and times as a script holds, every scene with the whole cast. */
  function maximalScript(episode: number): EpisodeScript {
    return {
      ...sampleEpisodeScript(2),
      scenes: Array.from({ length: EPISODE_LIMITS.scenesMax }, (_, index) => ({
        ...sampleScene(index + 1),
        // Every place distinct, at the scene schema's 120 characters.
        location: `${episode}-${index}`.padEnd(120, "场"),
        timeOfDay: TIMES_OF_DAY[index % TIMES_OF_DAY.length].value,
        characters: names,
        lines: Array.from({ length: EPISODE_LIMITS.linesPerSceneMax }, (_, line) => ({
          kind: "action" as const,
          character: null,
          text: `${names[line % names.length]}${episode}-${index}-${line}`.padEnd(400, "动"),
          direction: null,
        })),
        visualDirection: names.join("").padEnd(400, "镜").slice(0, 400),
      })),
    };
  }

  const scripts = Array.from({ length: STORY_LIMITS.episodesMax }, (_, index) => ({ episodeNumber: index + 1, script: maximalScript(index + 1) }));

  it("keeps every character within its share and the cast within the total", () => {
    const digest = scriptDigest(bible, castForRun(bible, null)!, scripts)!;
    expect(digest.characters).toHaveLength(VISUAL_BIBLE_LIMITS.castMax);
    for (const entry of digest.characters) {
      expect(size(entry)).toBeLessThanOrEqual(VISUAL_BIBLE_DIGEST.scriptCharsPerCharacter);
      expect(size(entry.locations)).toBeLessThanOrEqual(VISUAL_BIBLE_DIGEST.locationCharsPerCharacter);
      expect(entry.locations.length).toBeGreaterThan(0);
      expect(entry.excerpts.length).toBeGreaterThan(0);
      expect(entry.scenes).toBe(STORY_LIMITS.episodesMax * EPISODE_LIMITS.scenesMax);
    }
    expect(digest.characters.reduce((total, entry) => total + size(entry), 0)).toBeLessThanOrEqual(VISUAL_BIBLE_DIGEST.scriptCharsTotal);
  });

  it("gives a redraft's one character the per-character share, not the whole total", () => {
    const digest = scriptDigest(bible, castForRun(bible, names[3])!, scripts)!;
    expect(digest.characters).toHaveLength(1);
    expect(size(digest.characters[0])).toBeLessThanOrEqual(VISUAL_BIBLE_DIGEST.scriptCharsPerCharacter);
  });

  it("fits the configured shares together: a whole cast at its share stays within the total", () => {
    expect(VISUAL_BIBLE_LIMITS.castMax * VISUAL_BIBLE_DIGEST.scriptCharsPerCharacter).toBeLessThanOrEqual(VISUAL_BIBLE_DIGEST.scriptCharsTotal);
    expect(VISUAL_BIBLE_DIGEST.locationCharsPerCharacter).toBeLessThan(VISUAL_BIBLE_DIGEST.scriptCharsPerCharacter);
  });
});
