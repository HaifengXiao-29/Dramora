import type { EpisodeScript, Scene, ScriptLine } from "@/lib/ai/schemas/episode";
import type { StoryBible } from "@/lib/ai/schemas/story";
import type { Season } from "@/lib/continuity/season";

/**
 * A small, consistent Chinese season for the Script Doctor's tests: four
 * episodes that state the same facts more than once (三百万 missing, the
 * shell company 恒远泰丰, 秦伯's 账册, 三年前, 城北仓库), so a test can break
 * one of them and know exactly where the truth is.
 */

const action = (text: string): ScriptLine => ({ kind: "action", character: null, text, direction: null });
const say = (character: string, text: string, direction: string | null = null): ScriptLine => ({ kind: "dialogue", character, text, direction });

function scene(number: number, location: string, characters: string[], summary: string, lines: ScriptLine[]): Scene {
  return {
    number,
    location,
    timeOfDay: number % 2 === 1 ? "day" : "night",
    characters,
    summary,
    lines,
    visualDirection: `${location}，冷色调，手持镜头。`,
    audioDirection: "低沉的弦乐。",
    transition: null,
    sceneHook: null,
  };
}

export function continuityBible(): StoryBible {
  const person = (name: string, role: StoryBible["characters"][number]["role"], personality: string, relationships: { name: string; relationship: string }[]) => ({
    name,
    role,
    personality,
    motivation: "查清三年前的假账。",
    goal: "在股东大会前拿到证据。",
    weakness: "太相信账本。",
    relationships,
    arc: "从受害者到揭发者。",
  });
  return {
    overview: {
      title: "回到董事会",
      logline: "35岁的财务总监沈砚出狱后潜回前夫的公司，查清三百万假账。",
      genre: "复仇",
      tone: "冷静、层层反转",
      targetAudience: "喜欢职场复仇的观众",
      premise: "沈砚三年前被前夫陆承川和闺蜜苏蔓陷害，背上挪用三百万的罪名入狱。",
      coreConflict: "沈砚要证明三百万流进了空壳公司恒远泰丰。",
      centralQuestion: "沈砚能否在股东大会前拿到证据？",
    },
    characters: [
      person("沈砚", "protagonist", "冷静、隐忍，35岁。", [{ name: "陆承川", relationship: "前夫" }, { name: "秦伯", relationship: "狱中结识的老会计" }]),
      person("陆承川", "antagonist", "体面、多疑。", [{ name: "沈砚", relationship: "前妻" }, { name: "苏蔓", relationship: "现任妻子" }]),
      person("苏蔓", "antagonist", "精明、善变。", [{ name: "沈砚", relationship: "昔日闺蜜" }]),
      person("秦伯", "mentor", "沉默、可靠。", [{ name: "沈砚", relationship: "忘年交" }]),
    ],
    world: { setting: "当代上海，一家上市地产公司。", socialEnvironment: "职场等级森严。", rules: [], context: null },
    arc: {
      beginning: "沈砚出狱。",
      turningPoints: ["沈砚拿到秦伯的账册。"],
      escalation: "陆承川察觉。",
      midpoint: "账册指向恒远泰丰。",
      majorReversal: "苏蔓倒戈。",
      climax: "股东大会。",
      resolution: "真相大白。",
      unresolvedThreads: [],
    },
  };
}

function episode(number: number, title: string, scenes: Scene[], hooks: { opening: string; ending: string }): EpisodeScript {
  return { title, objective: `第${number}集推进调查。`, openingHook: hooks.opening, scenes, endingCliffhanger: hooks.ending };
}

export function continuitySeason(): Season {
  const scripts: EpisodeScript[] = [
    episode(
      1,
      "出狱",
      [
        scene(1, "监狱门口", ["沈砚", "秦伯"], "沈砚出狱，秦伯把账册交给她。", [
          action("铁门打开，沈砚走出来，三年前的那个冬天仿佛就在昨天。"),
          say("秦伯", "这本账册你收好，三百万的去向都在里面。", "压低声音"),
          say("沈砚", "三百万，一分都不会少算。"),
        ]),
        scene(2, "城北仓库", ["沈砚"], "沈砚在城北仓库翻开账册。", [
          action("沈砚在城北仓库的灯下翻开秦伯的账册。"),
          action("她发现了一张写着恒远泰丰的转账单。"),
        ]),
      ],
      { opening: "铁门打开的一瞬间，沈砚回头看了一眼。", ending: "转账单上的签名是陆承川。" },
    ),
    episode(
      2,
      "应聘",
      [
        scene(1, "公司大堂", ["沈砚", "苏蔓"], "沈砚化名应聘，撞见苏蔓。", [
          action("沈砚化名走进公司大堂。"),
          say("苏蔓", "你长得真像我一个老朋友。", "试探"),
          say("沈砚", "苏总认错人了。"),
        ]),
        scene(2, "审计部", ["沈砚", "陆承川"], "陆承川视察审计部。", [
          say("陆承川", "三年前那笔三百万，审计部不用再查了。"),
          action("沈砚低头，手指压住秦伯的账册。"),
        ]),
      ],
      { opening: "沈砚把转账单收进口袋，走进公司大堂。", ending: "陆承川盯着她的背影。" },
    ),
    episode(
      3,
      "空壳",
      [
        scene(1, "城北仓库", ["沈砚", "秦伯"], "沈砚和秦伯核对恒远泰丰。", [
          say("秦伯", "恒远泰丰是个空壳，三百万转进去就没了。"),
          say("沈砚", "那就从恒远泰丰的法人查起。"),
        ]),
        scene(2, "审计部", ["沈砚", "苏蔓"], "苏蔓警告沈砚。", [
          say("苏蔓", "有些账，翻出来对谁都不好。", "冷笑"),
          action("沈砚合上秦伯的账册。"),
        ]),
      ],
      { opening: "仓库里，秦伯把灯调暗。", ending: "苏蔓拨通了陆承川的电话。" },
    ),
    episode(
      4,
      "董事会",
      [
        scene(1, "董事会会议室", ["沈砚", "陆承川", "苏蔓"], "沈砚在董事会上摊牌。", [
          say("沈砚", "三年前，三百万从公司账上转进了恒远泰丰。"),
          say("陆承川", "证据呢？", "镇定"),
          action("沈砚把秦伯的账册放在桌上。"),
        ]),
        scene(2, "公司天台", ["沈砚", "苏蔓"], "苏蔓倒戈。", [
          say("苏蔓", "转账是我经手的，我愿意作证。"),
          say("沈砚", "谢谢你，苏蔓。"),
        ]),
      ],
      { opening: "董事会会议室的门被推开。", ending: "陆承川的手机亮了起来。" },
    ),
  ];
  return { bible: continuityBible(), episodes: scripts.map((script, index) => ({ number: index + 1, script, userText: null })) };
}
