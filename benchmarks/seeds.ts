import type { StoryBrief } from "@/lib/ai/prompts/story";
import type { BenchGenre } from "@/benchmarks/config";

/**
 * The benchmark's fixed story briefs: one per genre, written in Chinese (the
 * product's main market). Fixed text, so every run — and every model — gets
 * the same prompts and runs stay comparable. Change a seed only together with
 * SEEDS_VERSION: the report refuses to compare runs of different seed versions.
 * Every character is an adult; none is a real person.
 */

export const SEEDS_VERSION = "seeds-v1";

type Seed = Omit<StoryBrief, "episodeCount" | "episodeLengthSeconds">;

const SEEDS: Record<BenchGenre, Seed> = {
  romance: {
    title: "合约到期那天",
    premise:
      "28岁的建筑设计师林知夏为了保住父亲留下的老工作室，和投资人顾沉签下一年的合约婚姻。合约最后一个月，她在顾沉的书房里发现一份七年前的设计图——上面是她亲手画的、早已被人剽窃的毕业作品，签名却是顾沉已故的哥哥。她必须在合约到期前弄清：顾沉接近她，是为了赎罪，还是为了掩盖真相。",
    genre: "Romance",
    tone: "甜虐交织，克制而有张力",
    targetAudience: "喜欢契约婚姻和身份反转的都市女性观众",
    platform: "Short-drama app",
  },
  revenge: {
    title: "回到董事会",
    premise:
      "35岁的财务总监沈砚被丈夫和闺蜜联手做假账陷害，背上挪用公款的罪名入狱三年。出狱当天，她用狱中结识的老会计留给她的一本旧账册，化名应聘进了前夫公司的审计部。她要在年度股东大会之前，一笔一笔查清当年的账，让所有人在董事会上亲口认罪。",
    genre: "Revenge",
    tone: "冷静、爽快、层层反转",
    targetAudience: "喜欢逆袭复仇和职场博弈的观众",
    platform: "Short-drama app",
  },
  suspense: {
    title: "第七个房客",
    premise:
      "暴雨封山的夜里，退休刑警出身的民宿老板周屿收留了六位迷路的房客。午夜停电后，二楼的客人死在反锁的房间里，登记簿上却多出了第七个房客的签名，笔迹和周屿十年前没破的悬案嫌疑人一模一样。天亮前道路不会通，凶手就在剩下的人当中——也可能就在周屿自己的记忆里。",
    genre: "Suspense",
    tone: "压抑、紧凑、每集一个新线索",
    targetAudience: "喜欢密室推理和悬疑反转的观众",
    platform: "Short-drama app",
  },
  comedy: {
    title: "我的老板是我妈的相亲对象",
    premise:
      "26岁的社畜程小满好不容易进了梦想中的广告公司，第一天就发现严厉的新老板陆远舟，正是她妈妈在相亲网站上热聊的对象。为了保住工作又不让妈妈受伤，她一边在公司装作不认识，一边偷偷替妈妈回消息，结果越帮越乱，连陆远舟也开始怀疑这位“网友”就在自己身边。",
    genre: "Comedy",
    tone: "轻松、误会不断、温情收尾",
    targetAudience: "喜欢职场喜剧和家庭温情的年轻观众",
    platform: "Short-drama app",
  },
  fantasy: {
    title: "借命师",
    premise:
      "古城里有一种隐秘的职业叫借命师，可以替人向天借来三天阳寿，代价是借命师自己的一段记忆。30岁的借命师温砚每借一次就忘掉一个人。某天，一位陌生女子拿着一张写满他字迹的纸条来求他借命，纸条上写着：“不要相信你忘记的人。”温砚发现，他忘掉的第一个人，正是要害死全城的幕后之人。",
    genre: "Fantasy",
    tone: "奇幻、宿命感、悬念递进",
    targetAudience: "喜欢东方奇幻和悬疑设定的观众",
    platform: "Short-drama app",
  },
};

/** The brief of a genre's seed, with the run's episode count and length. */
export function seedBrief(genre: BenchGenre, episodeCount: number, episodeLengthSeconds: number): StoryBrief {
  return { ...SEEDS[genre], episodeCount, episodeLengthSeconds };
}
