import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CHARACTER_ROLES,
  characterRegenerationSchema,
  episodeOutlineSchema,
  episodeRegenerationSchema,
  parseCharacterRegeneration,
  parseEpisodeOutline,
  parseEpisodeRegeneration,
  parseStoryBible,
  parseStoryContent,
  storyBibleSchema,
  storyContentSchema,
  type StoryBible,
} from "@/lib/ai/schemas/story";
import { STORY_CONTENT_MAX_BYTES, STORY_LIMITS } from "@/lib/config/stories";
import {
  cjkEpisodeOutline,
  cjkStoryBible,
  sampleCharacter,
  sampleEpisodeOutline,
  sampleOutlineEpisode,
  sampleStoryBible,
} from "@/tests/support/fake-ai";

type Loose = Record<string, unknown>;

/** A sample bible with one change applied (the sample is a fresh object every call). */
function bibleWith(change: (bible: StoryBible & Loose) => void): unknown {
  const bible = sampleStoryBible() as StoryBible & Loose;
  change(bible);
  return bible;
}

function pathsOf(result: { success: boolean; error?: z.ZodError }): string[] {
  expect(result.success).toBe(false);
  return result.error?.issues.map((issue) => issue.path.join(".")) ?? [];
}

const repeat = (count: number, item: string) => Array.from({ length: count }, (_, index) => `${item} ${index + 1}`);

/** Every string and array in a JSON schema has an upper bound. */
function unboundedNodes(node: unknown, path = "$"): string[] {
  if (!node || typeof node !== "object") return [];
  const schema = node as Loose;
  const found: string[] = [];
  if (schema.type === "string" && typeof schema.maxLength !== "number" && !Array.isArray(schema.enum)) found.push(path);
  if (schema.type === "array" && typeof schema.maxItems !== "number" && !Array.isArray(schema.prefixItems)) found.push(path);
  for (const [key, value] of Object.entries(schema)) {
    if (Array.isArray(value)) value.forEach((item, index) => found.push(...unboundedNodes(item, `${path}.${key}[${index}]`)));
    else if (value && typeof value === "object") found.push(...unboundedNodes(value, `${path}.${key}`));
  }
  return found;
}

describe("story output schemas are bounded", () => {
  it("detects unbounded strings and lists (the check itself works)", () => {
    const loose = z.object({ a: z.string(), b: z.array(z.string().max(2)), c: z.string().max(3).nullable() });
    expect(unboundedNodes(z.toJSONSchema(loose))).toEqual(["$.properties.a", "$.properties.b"]);
  });

  it.each([
    ["storyBibleSchema", storyBibleSchema],
    ["episodeOutlineSchema", episodeOutlineSchema],
    ["characterRegenerationSchema", characterRegenerationSchema],
    ["episodeRegenerationSchema", episodeRegenerationSchema],
    ["storyContentSchema", storyContentSchema],
  ] as const)("%s bounds every string and list", (_name, schema) => {
    const json = z.toJSONSchema(schema);
    expect(unboundedNodes(json)).toEqual([]);
  });

  it("caps an outline at the server's maximum episode count", () => {
    expect(STORY_LIMITS.episodesMax).toBe(20);
    expect(episodeOutlineSchema.safeParse(sampleEpisodeOutline(20)).success).toBe(true);
    expect(pathsOf(episodeOutlineSchema.safeParse(sampleEpisodeOutline(21)))).toContain("episodes");
    expect(pathsOf(episodeOutlineSchema.safeParse({ episodes: [] }))).toContain("episodes");
  });
});

describe("parseStoryBible", () => {
  it("accepts the sample bible unchanged", () => {
    const result = parseStoryBible(sampleStoryBible());
    expect(result.success).toBe(true);
    expect(result.data).toEqual(sampleStoryBible());
  });

  it("trims strings", () => {
    const result = parseStoryBible(
      bibleWith((bible) => {
        bible.overview.title = "  The Lighthouse Ledger \n";
        bible.arc.turningPoints = ["  A turn.  "];
      }),
    );
    expect(result.data?.overview.title).toBe("The Lighthouse Ledger");
    expect(result.data?.arc.turningPoints).toEqual(["A turn."]);
  });

  it("accepts every character role and a null world context, but not a missing one", () => {
    const roles = bibleWith((bible) => {
      bible.characters = CHARACTER_ROLES.map((role, index) => ({ ...sampleCharacter(`Character ${index}`), role }));
    });
    expect(parseStoryBible(roles).success).toBe(true);

    const withContext = parseStoryBible(bibleWith((bible) => (bible.world.context = "Winter, off-season.")));
    expect(withContext.data?.world.context).toBe("Winter, off-season.");

    expect(
      pathsOf(
        parseStoryBible(
          bibleWith((bible) => {
            delete (bible.world as Partial<StoryBible["world"]>).context;
          }),
        ),
      ),
    ).toContain("world.context");
  });

  it("allows empty rules, relationships and unresolved threads", () => {
    const empty = bibleWith((bible) => {
      bible.world.rules = [];
      bible.arc.unresolvedThreads = [];
      bible.characters[2].relationships = [];
    });
    expect(parseStoryBible(empty).success).toBe(true);
  });

  it("rejects values that are not a bible", () => {
    for (const value of [null, undefined, "{}", 42, [], [sampleStoryBible()], { bible: sampleStoryBible() }]) {
      expect(parseStoryBible(value).success).toBe(false);
    }
  });

  it("rejects missing sections and required fields", () => {
    for (const section of ["overview", "characters", "world", "arc"]) {
      expect(pathsOf(parseStoryBible(bibleWith((bible) => delete bible[section])))).toContain(section);
    }
    expect(
      pathsOf(
        parseStoryBible(
          bibleWith((bible) => {
            delete (bible.overview as Partial<StoryBible["overview"]>).centralQuestion;
          }),
        ),
      ),
    ).toContain("overview.centralQuestion");
    expect(
      pathsOf(
        parseStoryBible(
          bibleWith((bible) => {
            delete (bible.characters[1] as Partial<StoryBible["characters"][number]>).weakness;
          }),
        ),
      ),
    ).toContain("characters.1.weakness");
    expect(
      pathsOf(
        parseStoryBible(
          bibleWith((bible) => {
            delete (bible.arc as Partial<StoryBible["arc"]>).climax;
          }),
        ),
      ),
    ).toContain("arc.climax");
  });

  it("rejects empty or whitespace-only text, unknown roles and wrong types", () => {
    const cases: Array<[string, (bible: StoryBible & Loose) => void]> = [
      ["overview.logline", (bible) => (bible.overview.logline = "   ")],
      ["characters.0.name", (bible) => (bible.characters[0].name = "")],
      ["arc.turningPoints.0", (bible) => (bible.arc.turningPoints = [" "])],
      ["characters.0.role", (bible) => ((bible.characters[0] as Loose).role = "villain")],
      ["characters.0.role", (bible) => ((bible.characters[0] as Loose).role = "Protagonist")],
      ["overview.title", (bible) => ((bible.overview as Loose).title = 7)],
      ["world.rules", (bible) => ((bible.world as Loose).rules = "No rules.")],
      ["characters.0.relationships.0.name", (bible) => (bible.characters[0].relationships[0] = { name: "", relationship: "x" })],
      ["arc.unresolvedThreads.0", (bible) => ((bible.arc as Loose).unresolvedThreads = [["nested"]])],
    ];
    for (const [path, change] of cases) expect(pathsOf(parseStoryBible(bibleWith(change)))).toContain(path);
  });

  it("rejects oversized strings and accepts them at the limit", () => {
    const cases: Array<[string, (bible: StoryBible) => void]> = [
      ["overview.title", (bible) => (bible.overview.title = "x".repeat(121))],
      ["overview.logline", (bible) => (bible.overview.logline = "x".repeat(301))],
      ["overview.premise", (bible) => (bible.overview.premise = "x".repeat(1001))],
      ["characters.0.name", (bible) => (bible.characters[0].name = "x".repeat(81))],
      ["characters.0.arc", (bible) => (bible.characters[0].arc = "x".repeat(401))],
      ["characters.0.relationships.0.relationship", (bible) => (bible.characters[0].relationships[0].relationship = "x".repeat(201))],
      ["world.setting", (bible) => (bible.world.setting = "x".repeat(601))],
      ["world.context", (bible) => (bible.world.context = "x".repeat(601))],
      ["arc.beginning", (bible) => (bible.arc.beginning = "x".repeat(801))],
      ["arc.turningPoints.0", (bible) => (bible.arc.turningPoints = ["x".repeat(401)])],
    ];
    for (const [path, change] of cases) expect(pathsOf(parseStoryBible(bibleWith(change)))).toContain(path);

    const atLimit = bibleWith((bible) => {
      bible.overview.title = "x".repeat(120);
      bible.overview.premise = "x".repeat(1000);
      bible.arc.beginning = "x".repeat(800);
      bible.world.context = "x".repeat(600);
    });
    expect(parseStoryBible(atLimit).success).toBe(true);
  });

  it("requires 2–8 characters and bounds every list", () => {
    const characters = (count: number) => Array.from({ length: count }, (_, index) => sampleCharacter(`Character ${index}`));
    const cases: Array<[string, (bible: StoryBible) => void]> = [
      ["characters", (bible) => (bible.characters = characters(1))],
      ["characters", (bible) => (bible.characters = characters(9))],
      ["characters.0.relationships", (bible) => (bible.characters[0].relationships = repeat(7, "Rel").map((name) => ({ name, relationship: "Friend" })))],
      ["world.rules", (bible) => (bible.world.rules = repeat(6, "Rule"))],
      ["arc.turningPoints", (bible) => (bible.arc.turningPoints = [])],
      ["arc.turningPoints", (bible) => (bible.arc.turningPoints = repeat(6, "Turn"))],
      ["arc.unresolvedThreads", (bible) => (bible.arc.unresolvedThreads = repeat(6, "Thread"))],
    ];
    for (const [path, change] of cases) expect(pathsOf(parseStoryBible(bibleWith(change)))).toContain(path);

    const atLimit = bibleWith((bible) => {
      bible.characters = characters(8);
      bible.world.rules = repeat(5, "Rule");
      bible.arc.turningPoints = repeat(5, "Turn");
      bible.arc.unresolvedThreads = repeat(5, "Thread");
    });
    expect(parseStoryBible(atLimit).success).toBe(true);
    expect(parseStoryBible(bibleWith((bible) => (bible.characters = characters(2)))).success).toBe(true);
  });

  it("rejects duplicate character names, case-insensitively", () => {
    const exact = bibleWith((bible) => (bible.characters[2].name = "Mara Quinn"));
    expect(pathsOf(parseStoryBible(exact))).toEqual(["characters.2.name"]);

    const differentCase = bibleWith((bible) => (bible.characters[1].name = "MARA quinn"));
    expect(pathsOf(parseStoryBible(differentCase))).toEqual(["characters.1.name"]);

    // Names are compared after trimming.
    const padded = bibleWith((bible) => (bible.characters[1].name = "  mara quinn "));
    expect(pathsOf(parseStoryBible(padded))).toEqual(["characters.1.name"]);
  });

  it("strips unknown keys instead of storing them", () => {
    const result = parseStoryBible(
      bibleWith((bible) => {
        bible.score = 97;
        (bible.overview as Loose).predictedViews = "10M";
      }),
    );
    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty("score");
    expect(result.data?.overview).not.toHaveProperty("predictedViews");
  });
});

describe("parseEpisodeOutline", () => {
  it("accepts exactly the requested number of episodes, numbered 1…n", () => {
    for (const count of [STORY_LIMITS.episodesMin, 10, 11, STORY_LIMITS.episodesMax]) {
      const result = parseEpisodeOutline(sampleEpisodeOutline(count), count);
      expect(result.success).toBe(true);
      expect(result.data?.episodes.map((episode) => episode.number)).toEqual(
        Array.from({ length: count }, (_, index) => index + 1),
      );
    }
  });

  it("rejects too few or too many episodes for the brief", () => {
    expect(pathsOf(parseEpisodeOutline(sampleEpisodeOutline(9), 10))).toContain("episodes");
    expect(pathsOf(parseEpisodeOutline(sampleEpisodeOutline(11), 10))).toContain("episodes");
    expect(pathsOf(parseEpisodeOutline({ episodes: [] }, 3))).toContain("episodes");
  });

  it("never accepts more than the server maximum, whatever count is asked for", () => {
    const tooMany = sampleEpisodeOutline(21);
    expect(pathsOf(parseEpisodeOutline(tooMany, 21))).toContain("episodes");
    const numberedTooHigh = { episodes: [sampleOutlineEpisode(21)] };
    expect(pathsOf(parseEpisodeOutline(numberedTooHigh, 1))).toContain("episodes.0.number");
  });

  it("rejects episodes out of order, duplicated, skipped or not starting at 1", () => {
    const reorder = (numbers: number[]) => ({ episodes: numbers.map((number) => sampleOutlineEpisode(number)) });
    expect(pathsOf(parseEpisodeOutline(reorder([2, 1, 3]), 3))).toEqual(["episodes.0.number", "episodes.1.number"]);
    expect(pathsOf(parseEpisodeOutline(reorder([1, 1, 2]), 3))).toEqual(["episodes.1.number", "episodes.2.number"]);
    expect(pathsOf(parseEpisodeOutline(reorder([1, 2, 4]), 3))).toEqual(["episodes.2.number"]);
    expect(pathsOf(parseEpisodeOutline(reorder([2, 3, 4]), 3))).toContain("episodes.0.number");
    expect(pathsOf(parseEpisodeOutline({ episodes: [{ ...sampleOutlineEpisode(1), number: 0 }] }, 1))).toContain(
      "episodes.0.number",
    );
    expect(pathsOf(parseEpisodeOutline({ episodes: [{ ...sampleOutlineEpisode(1), number: 1.5 }] }, 1))).toContain(
      "episodes.0.number",
    );
    expect(pathsOf(parseEpisodeOutline({ episodes: [{ ...sampleOutlineEpisode(1), number: "1" }] }, 1))).toContain(
      "episodes.0.number",
    );
  });

  it("validates each episode's fields and bounds", () => {
    const outline = (change: (episode: Loose) => void) => {
      const value = sampleEpisodeOutline(3);
      change(value.episodes[1] as unknown as Loose);
      return value;
    };
    const cases: Array<[string, (episode: Loose) => void]> = [
      ["episodes.1.title", (episode) => (episode.title = "x".repeat(121))],
      ["episodes.1.summary", (episode) => (episode.summary = "x".repeat(601))],
      ["episodes.1.hook", (episode) => (episode.hook = "  ")],
      ["episodes.1.majorEvents", (episode) => (episode.majorEvents = [])],
      ["episodes.1.majorEvents", (episode) => (episode.majorEvents = repeat(5, "Event"))],
      ["episodes.1.majorEvents.0", (episode) => (episode.majorEvents = ["x".repeat(241)])],
      ["episodes.1.reveal", (episode) => delete episode.reveal],
      ["episodes.1.turningPoint", (episode) => (episode.turningPoint = "x".repeat(301))],
      ["episodes.1.cliffhanger", (episode) => delete episode.cliffhanger],
      ["episodes.1.emotionalObjective", (episode) => (episode.emotionalObjective = "x".repeat(201))],
    ];
    for (const [path, change] of cases) expect(pathsOf(parseEpisodeOutline(outline(change), 3))).toContain(path);

    const nullable = outline((episode) => {
      episode.reveal = null;
      episode.turningPoint = null;
    });
    expect(parseEpisodeOutline(nullable, 3).success).toBe(true);
  });

  it("rejects values that are not an outline", () => {
    for (const value of [null, undefined, [], sampleEpisodeOutline(3).episodes, { episodes: "three" }]) {
      expect(parseEpisodeOutline(value, 3).success).toBe(false);
    }
  });
});

describe("parseCharacterRegeneration", () => {
  const others = ["Elias Venn", "Juno Park"];

  it("accepts a character that keeps its own name or takes a new one", () => {
    expect(parseCharacterRegeneration({ character: sampleCharacter("Mara Quinn") }, others).success).toBe(true);
    expect(parseCharacterRegeneration({ character: sampleCharacter("Mara Holt") }, others).success).toBe(true);
  });

  it("rejects a name another character already uses, case-insensitively", () => {
    expect(pathsOf(parseCharacterRegeneration({ character: sampleCharacter("Elias Venn") }, others))).toEqual([
      "character.name",
    ]);
    expect(pathsOf(parseCharacterRegeneration({ character: sampleCharacter("juno PARK") }, others))).toEqual([
      "character.name",
    ]);
    expect(pathsOf(parseCharacterRegeneration({ character: sampleCharacter(" Juno Park ") }, others))).toEqual([
      "character.name",
    ]);
  });

  it("validates the character itself", () => {
    const invalid = { character: { ...sampleCharacter(), role: "villain", goal: "" } };
    expect(pathsOf(parseCharacterRegeneration(invalid, others)).sort()).toEqual(["character.goal", "character.role"]);
    expect(pathsOf(parseCharacterRegeneration(sampleCharacter(), others))).toContain("character");
    expect(parseCharacterRegeneration(null, others).success).toBe(false);
  });
});

describe("parseEpisodeRegeneration", () => {
  it("accepts the episode with the requested number", () => {
    const result = parseEpisodeRegeneration({ episode: sampleOutlineEpisode(4) }, 4);
    expect(result.success).toBe(true);
    expect(result.data?.episode.number).toBe(4);
  });

  it("rejects an episode that changes its number", () => {
    expect(pathsOf(parseEpisodeRegeneration({ episode: sampleOutlineEpisode(5) }, 4))).toEqual(["episode.number"]);
  });

  it("validates the episode itself", () => {
    expect(pathsOf(parseEpisodeRegeneration({ episode: { ...sampleOutlineEpisode(2), cliffhanger: "" } }, 2))).toContain(
      "episode.cliffhanger",
    );
    expect(pathsOf(parseEpisodeRegeneration(sampleOutlineEpisode(2), 2))).toContain("episode");
  });
});

describe("parseStoryContent", () => {
  it("accepts a bible with or without an outline", () => {
    expect(parseStoryContent({ bible: sampleStoryBible(), outline: null }).success).toBe(true);
    const full = parseStoryContent({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(5) });
    expect(full.success).toBe(true);
    expect(full.data).toEqual({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(5) });
  });

  it("rejects stored content that no longer matches the schema", () => {
    expect(pathsOf(parseStoryContent({ bible: sampleStoryBible() }))).toContain("outline");
    expect(pathsOf(parseStoryContent({ bible: { overview: {} }, outline: null }))).toContain("bible.overview.title");
    expect(pathsOf(parseStoryContent({ bible: sampleStoryBible(), outline: { episodes: [] } }))).toContain(
      "outline.episodes",
    );
    for (const value of [null, "text", [], {}]) expect(parseStoryContent(value).success).toBe(false);
  });
});

describe("the stored size of a story (STORY_CONTENT_MAX_BYTES)", () => {
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

  it("stays below the database's size check, with room for jsonb's overhead over the JSON text (~2 KB measured)", () => {
    const migration = readFileSync("supabase/migrations/20261006120000_stories.sql", "utf8");
    const check = Number(/story_versions_content_size\s+check \(content is null or pg_column_size\(content\) <= (\d+)\)/.exec(migration)?.[1]);
    expect(check).toBe(300_000);
    expect(STORY_CONTENT_MAX_BYTES).toBeLessThanOrEqual(check - 8_000);
  });

  it("is smaller than what the schema's per-field limits allow, so the Story Generator must check every snapshot", () => {
    const maximal = { bible: cjkStoryBible(), outline: cjkEpisodeOutline(STORY_LIMITS.episodesMax) };

    expect(parseStoryContent(maximal).success).toBe(true);
    expect(parseStoryBible(maximal.bible).success).toBe(true);
    expect(parseEpisodeOutline(maximal.outline, STORY_LIMITS.episodesMax).success).toBe(true);
    expect(bytes(maximal)).toBeGreaterThan(STORY_CONTENT_MAX_BYTES);
  });

  it("is never reached by a bible alone (a new bible starts without an outline)", () => {
    expect(bytes({ bible: cjkStoryBible(), outline: null })).toBeLessThan(STORY_CONTENT_MAX_BYTES / 2);
  });
});
