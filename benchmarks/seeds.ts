import type { StoryBrief } from "@/lib/ai/prompts/story";
import type { BenchGenre } from "@/benchmarks/config";

/**
 * The benchmark's fixed story briefs: one per genre, written in Chinese (the
 * product's main market). Fixed text, so every run — and every model — gets
 * the same prompts and runs stay comparable. Change a seed only together with
 * SEEDS_VERSION: the report refuses to compare runs of different seed versions.
 * Every character is an adult; none is a real person.
 */

export const SEEDS_VERSION = "seeds-v1" as const;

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

/**
 * A second, independent set (2026-10-30): new premises no earlier run used, so
 * seasons generated from them are unseen by every prompt, guard and case built
 * so far — the blind natural-script benchmark and the long-context season
 * (docs/continuity/next-stage-adversarial-evaluation-plan.md). Same rules:
 * fixed text, adults only, no real person.
 */
const SEEDS_V2: Record<BenchGenre, Seed> = {
  romance: {
    title: "错位的婚礼请柬",
    premise:
      "31岁的婚礼策划师许清禾接下一单天价婚礼，新郎竟是她五年前不告而别的前男友江屿。婚礼只剩三十天，新娘家族要求一切完美，江屿却在每次彩排时故意出错。许清禾在旧仓库找到一箱当年寄错地址的信，才发现当年离开的人另有隐情，而这场婚礼本身就是一个局。",
    genre: "Romance",
    tone: "虐中带甜，节奏紧凑",
    targetAudience: "喜欢破镜重圆和职场情感的女性观众",
    platform: "Short-drama app",
  },
  revenge: {
    title: "拍卖槌落下之前",
    premise:
      "42岁的古董修复师梁砚秋被合伙人做局，用一件赝品青花瓷让她倾家荡产、名誉扫地。八年后她以匿名买家的身份重回拍卖行，手里握着当年那件瓷器的修复记录。她要在年度春拍落槌之前，让做局的三个人一个接一个在众人面前露出马脚。",
    genre: "Revenge",
    tone: "冷峻、步步为营、反转不断",
    targetAudience: "喜欢复仇和行业秘闻的观众",
    platform: "Short-drama app",
  },
  suspense: {
    title: "末班地铁",
    premise:
      "地铁调度员周远舟在夜班监控里看见一个早已去世的同事走进末班车车厢。第二天，那节车厢的一名乘客失踪，监控却显示没有任何人下车。警方认定是设备故障，周远舟却在同事的遗物里找到一张写有下一个失踪日期的车票。他必须在那一天到来之前，弄清末班车上到底发生了什么。",
    genre: "Suspense",
    tone: "幽闭、紧张、线索层层递进",
    targetAudience: "喜欢都市悬疑和心理惊悚的观众",
    platform: "Short-drama app",
  },
  comedy: {
    title: "我在相亲角替老板摆摊",
    premise:
      "28岁的程序员唐小鱼为了凑够首付，周末接了个怪活：替身价过亿却社恐的老板顾北辰去公园相亲角挂简历、筛对象。她把老板的条件写得天花乱坠，结果引来一群阿姨抢人，其中一位竟是老板失散多年的亲姨妈。为了不穿帮，唐小鱼只能假扮老板的“经纪人”，越演越真。",
    genre: "Comedy",
    tone: "轻快、误会叠加、温情收尾",
    targetAudience: "喜欢职场喜剧和家庭温情的年轻观众",
    platform: "Short-drama app",
  },
  fantasy: {
    title: "当铺收的是记忆",
    premise:
      "城南有一家只在雨夜开门的当铺，掌柜沈不言收的不是金银，而是客人最珍贵的一段记忆，换来一个心愿。35岁的沈不言每收一段记忆，自己就会多出一段别人的人生。某夜，一位女子来当的记忆里，出现了沈不言自己的脸——那是他从未经历过的一生，而女子说，她要来赎回的正是他。",
    genre: "Fantasy",
    tone: "东方奇幻、宿命、悬念递进",
    targetAudience: "喜欢东方奇幻和情感悬疑的观众",
    platform: "Short-drama app",
  },
};

export const SEED_SETS = { "seeds-v1": SEEDS, "seeds-v2": SEEDS_V2 } as const;
export type SeedSet = keyof typeof SEED_SETS;

/** The brief of a genre's seed (from `set`, default the original set), with the run's episode count and length. */
export function seedBrief(genre: BenchGenre, episodeCount: number, episodeLengthSeconds: number, set: SeedSet = SEEDS_VERSION): StoryBrief {
  return { ...SEED_SETS[set][genre], episodeCount, episodeLengthSeconds };
}
