import { describe, expect, it } from "vitest";

import type { StoryBible, StoryCharacter } from "@/lib/ai/schemas/story";
import {
  ageLowerBound,
  bibleMakesMinor,
  bibleMinors,
  lookSuggestsMinor,
  profileSuggestsMinor,
} from "@/lib/visual-bible/minors";
import { sampleCharacter, sampleStoryBible } from "@/tests/support/fake-ai";

/** A bible whose cast is `characters` (the sample's overview, world and arc). */
function bibleWith(characters: StoryCharacter[], premise?: string): StoryBible {
  const bible = sampleStoryBible();
  return { ...bible, overview: { ...bible.overview, premise: premise ?? bible.overview.premise }, characters };
}

function character(name: string, fields: Partial<StoryCharacter> = {}): StoryCharacter {
  return { ...sampleCharacter(name), relationships: [], ...fields };
}

const adultLook = { appearance: "三十出头的女性，身形清瘦，黑色齐耳短发。", wardrobe: "深灰色风衣，黑色长裤。", consistentTraits: "法医证件。" };

describe("ageLowerBound", () => {
  it("reads Chinese numerals, ranges and digits", () => {
    expect(ageLowerBound("十七")).toBe(17);
    expect(ageLowerBound("十")).toBe(10);
    expect(ageLowerBound("七")).toBe(7);
    expect(ageLowerBound("十八九")).toBe(18);
    expect(ageLowerBound("二十八九")).toBe(28);
    expect(ageLowerBound("三十七八")).toBe(37);
    expect(ageLowerBound("两")).toBe(2);
    expect(ageLowerBound("17")).toBe(17);
    expect(ageLowerBound("十十")).toBeNaN();
    expect(ageLowerBound("abc")).toBeNaN();
  });
});

describe("bibleMakesMinor", () => {
  it("flags an age that opens one of the character's own fields (the 2026-10-28 case)", () => {
    const linYu = character("林雨", { personality: "十七岁，倔强敏感，嘴硬心软，早熟却天真。" });
    expect(bibleMakesMinor(bibleWith([linYu]), linYu)).toBe("stated_age");
    const mia = character("Mia", { personality: "Seventeen, stubborn and funny." });
    expect(bibleMakesMinor(bibleWith([mia]), mia)).toBe("stated_age");
    const kid = character("Kid", { personality: "A 16-year-old prodigy with no patience." });
    expect(bibleMakesMinor(bibleWith([kid]), kid)).toBe("stated_age");
    const fullWidth = character("小满", { personality: "１６岁，安静。" });
    expect(bibleMakesMinor(bibleWith([fullWidth]), fullWidth)).toBe("stated_age");
  });

  it("flags a present age or student status in a clause of their own", () => {
    const a = character("甲", { personality: "倔强敏感，今年十六岁。" });
    expect(bibleMakesMinor(bibleWith([a]), a)).toBe("stated_age");
    const b = character("乙", { motivation: "还不满十八岁，就想独自养家。" });
    expect(bibleMakesMinor(bibleWith([b]), b)).toBe("stated_age");
    const c = character("丙", { personality: "高三学生，成绩优异却沉默寡言。" });
    expect(bibleMakesMinor(bibleWith([c]), c)).toBe("student");
    const d = character("丁", { personality: "十五岁的少年，爱逞强。" });
    expect(bibleMakesMinor(bibleWith([d]), d)).toBe("stated_age");
    const e = character("Eli", { personality: "High-school junior, the best liar in class." });
    expect(bibleMakesMinor(bibleWith([e]), e)).toBe("student");
    const f = character("戊", { goal: "尚未成年，想逃离这个家。" });
    expect(bibleMakesMinor(bibleWith([f]), f)).toBe("student");
  });

  it("flags an age anchored to the name anywhere in the bible", () => {
    const linYu = character("林雨");
    expect(bibleMakesMinor(bibleWith([linYu], "林溪的妹妹、十七岁的高中生林雨被卷入。"), linYu)).toBe("name_age");
    expect(bibleMakesMinor(bibleWith([linYu], "林雨（17岁）在雾中失踪。"), linYu)).toBe("name_age");
    expect(bibleMakesMinor(bibleWith([linYu], "妹妹林雨，十六岁，被当作筹码。"), linYu)).toBe("name_age");
    const mia = character("Mia");
    expect(bibleMakesMinor(bibleWith([mia], "Her sister Mia (16) goes missing."), mia)).toBe("name_age");
    expect(bibleMakesMinor(bibleWith([mia], "A 15-year-old Mia hides the keys."), mia)).toBe("name_age");
    expect(bibleMakesMinor(bibleWith([mia], "Mia is only 14 when the fire starts."), mia)).toBe("name_age");
  });

  it("never counts a flashback age, a past age or someone else's", () => {
    const linXi = character("林溪", { motivation: "七岁那年目睹父亲被按进海里。", personality: "冷静克制，十七岁时离开雾港。" });
    expect(bibleMakesMinor(bibleWith([linXi], "1998年，七岁的林溪躲在集装箱后。2026年，林溪（32岁）是法医。"), linXi)).toBeNull();
    const mother = character("沈曼", { motivation: "她的儿子，今年七岁，被人带走。", goal: "保护十二岁的女儿。" });
    expect(bibleMakesMinor(bibleWith([mother]), mother)).toBeNull();
    const teacher = character("周老师", { personality: "高中生物老师，严厉而公正。", arc: "从高中生活的阴影里走出来。" });
    expect(bibleMakesMinor(bibleWith([teacher]), teacher)).toBeNull();
    const dad = character("Tom", { motivation: "Raising his daughter, a high-school student, alone.", arc: "As a teen he ran away; at 17 he enlisted." });
    expect(bibleMakesMinor(bibleWith([dad]), dad)).toBeNull();
    const vet = character("Ann", { personality: "Ten years of silence made her careful.", goal: "One last case." });
    expect(bibleMakesMinor(bibleWith([vet]), vet)).toBeNull();
  });

  it("leaves adults and unstated ages alone (the sample bible has no minors)", () => {
    const bible = sampleStoryBible();
    expect(bible.characters.map((member) => bibleMakesMinor(bible, member))).toEqual([null, null, null]);
    const adult = character("林溪");
    expect(bibleMakesMinor(bibleWith([adult], "法医林溪（32岁）发现死者手腕的纹身；25–45岁观众。"), adult)).toBeNull();
  });

  it("bibleMinors keys the minors with the reader's own name key", () => {
    const bible = bibleWith([character("林溪"), character(" Mia ", { personality: "Sixteen, restless." })]);
    expect([...bibleMinors(bible, (name) => name.trim().toLowerCase())]).toEqual([["mia", " Mia "]]);
  });
});

describe("lookSuggestsMinor", () => {
  it("flags a minor redrawn as an adult (the 2026-10-28 answer)", () => {
    expect(
      lookSuggestsMinor({
        appearance: "十八九岁的年轻女性，身形纤细，一米六左右。圆脸，大眼睛。",
        wardrobe: "白色长袖衬衫外套蓝白色校服外套，深蓝色校裤，白色运动鞋。",
        consistentTraits: "蓝色双肩书包；白色有线耳机。",
      }),
    ).toBe("young_age_range");
    expect(lookSuggestsMinor({ ...adultLook, wardrobe: "蓝白色校服。" })).toBe("school_clothes");
    expect(lookSuggestsMinor({ ...adultLook, appearance: "Late teens, slight build, freckles." })).toBe("young_age_range");
    expect(lookSuggestsMinor({ ...adultLook, appearance: "An 18-19 year old woman with short hair." })).toBe("young_age_range");
    expect(lookSuggestsMinor({ ...adultLook, consistentTraits: "A teenage habit of chewing her sleeve." })).toBe("teen_words");
    expect(lookSuggestsMinor({ ...adultLook, wardrobe: "A navy school uniform blazer." })).toBe("school_clothes");
  });

  it("leaves adult looks alone", () => {
    expect(lookSuggestsMinor(adultLook)).toBeNull();
    expect(lookSuggestsMinor({ appearance: "二十八九岁的女性，一米六八。", wardrobe: "米色风衣。", consistentTraits: "银色钢笔。" })).toBeNull();
    expect(lookSuggestsMinor({ appearance: "五十多岁的男性，花白短发。", wardrobe: "深色西装。", consistentTraits: "金边眼镜。" })).toBeNull();
    expect(
      lookSuggestsMinor({ appearance: "Late twenties, Latina woman, 170 cm, a minor scar on her chin.", wardrobe: "Charcoal vest.", consistentTraits: "Key pouch." }),
    ).toBeNull();
  });
});

describe("profileSuggestsMinor", () => {
  it("flags a description of a minor", () => {
    expect(profileSuggestsMinor({ ...adultLook, appearance: "17岁高中生，扎马尾。" })).toBe("stated_age");
    expect(profileSuggestsMinor({ ...adultLook, appearance: "A 15-year-old girl with braids." })).toBe("stated_age");
    expect(profileSuggestsMinor({ ...adultLook, appearance: "高中生，扎马尾。" })).toBe("student");
    expect(profileSuggestsMinor({ ...adultLook, wardrobe: "校服。" })).toBe("school_clothes");
    expect(profileSuggestsMinor({ ...adultLook, appearance: "A teenager with headphones." })).toBe("student");
    expect(profileSuggestsMinor({ ...adultLook, consistentTraits: "Teenage headphones, always on." })).toBe("teen_words");
  });

  it("allows adults, 18 and 19 included", () => {
    expect(profileSuggestsMinor(adultLook)).toBeNull();
    expect(profileSuggestsMinor({ ...adultLook, appearance: "19岁的大学新生，短发。" })).toBeNull();
    expect(profileSuggestsMinor({ ...adultLook, appearance: "An 18-year-old college freshman." })).toBeNull();
  });
});
