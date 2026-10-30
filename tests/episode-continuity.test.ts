import { describe, expect, it } from "vitest";

import type { EpisodeOutline, StoryBible, StoryCharacter } from "@/lib/ai/schemas/story";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { establishedNames, nearMissNames, previousEpisodeEnding, storyNames } from "@/lib/episodes/continuity";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { sampleCharacter, sampleEpisodeOutline, sampleEpisodeScript, sampleStoryBible } from "@/tests/support/fake-ai";

/** The 2026-10-29 season: the outline names the father 许建山, episode 8 calls him 许建国. */
function nightShift(): { bible: StoryBible; outline: EpisodeOutline } {
  const character = (name: string, fields: Partial<StoryCharacter> = {}): StoryCharacter => ({ ...sampleCharacter(name), relationships: [], ...fields });
  const bible = {
    ...sampleStoryBible(),
    characters: [
      character("许棠", { motivation: "许棠总在夜里想起父亲，许棠决定查清真相。" }),
      character("顾承泽", { relationships: [{ name: "许棠", relationship: "他雇的司机。" }] }),
      character("周巍"),
    ],
  };
  const outline = sampleEpisodeOutline(2);
  outline.episodes[0].summary = "深夜代驾，许棠听见他在梦里喊出父亲许建山的名字。许多年后她仍记得。";
  return { bible, outline };
}

describe("previousEpisodeEnding", () => {
  it("takes the tail of the screenplay the user sees and everyone who appears", () => {
    const script = sampleEpisodeScript(3);
    const edited = `EPISODE 2\n\n${"x".repeat(EPISODE_LIMITS.previousEndingMax)}\n\nENDING: the user's own words.`;
    const ending = previousEpisodeEnding({ number: 2, script, scriptText: edited });
    expect(ending.number).toBe(2);
    expect(ending.title).toBe(script.title);
    expect(ending.writtenEnding.startsWith("…")).toBe(true);
    expect(ending.writtenEnding.endsWith("ENDING: the user's own words.")).toBe(true);
    expect(ending.writtenEnding.length).toBe(EPISODE_LIMITS.previousEndingMax + 1);
    expect(ending.writtenCharacters).toEqual(["Mara Quinn", "Elias Venn"]);
  });

  it("renders the stored script when there is no text, whole when it fits", () => {
    const script = sampleEpisodeScript(2);
    const ending = previousEpisodeEnding({ number: 1, script, scriptText: null });
    expect(ending.writtenEnding).toBe(renderScreenplay(script, { episodeNumber: 1 }));
  });
});

describe("near-miss names", () => {
  it("knows the cast, the people relationships name and three-character names the story uses", () => {
    const { bible, outline } = nightShift();
    const names = storyNames(bible, outline);
    expect(names).toEqual(expect.arrayContaining(["许棠", "顾承泽", "周巍", "许建山"]));
    // Common words that start with a surname, and the cast's own names with a following character, are not names.
    expect(names).not.toContain("许多年");
    expect(names.some((name) => name.startsWith("许棠") && name !== "许棠")).toBe(false);
  });

  it("hands the script prompt the people named beyond the cast — never a prefix name's phrases", () => {
    const { bible, outline } = nightShift();
    expect(establishedNames(bible, outline)).toEqual(["许建山"]);
    const prefixed = { ...bible, characters: [...bible.characters, sampleCharacter("老周"), sampleCharacter("小敏")] };
    const city = { ...outline, episodes: outline.episodes.map((e, i) => (i === 1 ? { ...e, summary: "老城区的小仓库里，周叔叔仅存的照片。" } : e)) };
    expect(establishedNames(prefixed, city)).toEqual(["许建山"]);
  });

  it("flags a name one character away from an established one (许建国 for 许建山), once", () => {
    const { bible, outline } = nightShift();
    const script = "顾承泽：从你第一次坐上我的车，我就知道。你是许建国的女儿。\n许棠：许建国？我爸叫许建山。";
    expect(nearMissNames(bible, outline, script)).toEqual([{ written: "许建国", known: "许建山" }]);
  });

  it("leaves established names, common words and other text alone", () => {
    const { bible, outline } = nightShift();
    const script = "许棠沉默了许久。许多年过去，许建山的名字还刻在钥匙扣上。顾承泽说：许棠，走吧。";
    expect(nearMissNames(bible, outline, script)).toEqual([]);
  });

  it("flags a Latin name one letter away from a character's (Mira for Mara), not the sample script", () => {
    const bible = sampleStoryBible();
    expect(nearMissNames(bible, null, "Elias signed it, and Mira found the deed. Mara Quinn never saw it.")).toEqual([{ written: "Mira", known: "Mara" }]);
    // A capital that opens a sentence is an ordinary word ("Cold neon…" is not "Cole").
    expect(nearMissNames(bible, null, "Cold neon. Mara waits.\nMira? No.")).toEqual([]);
    expect(nearMissNames(bible, sampleEpisodeOutline(3), renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 3 }))).toEqual([]);
  });
});
