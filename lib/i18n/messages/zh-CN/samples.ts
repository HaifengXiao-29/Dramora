import type { Messages } from "@/lib/i18n/messages/en";

/**
 * 中文文案：`samples` 命名空间（与英文键名一致）——营销页示意图里的虚构示例剧
 * （components/marketing/sample-production.ts），以及展示它的各个版块。
 *
 * 示例剧按中文短剧重新写过（人名、地点、情节），不是逐句翻译；结构、场次数量、
 * 类型 / 状态 / 时间 / 节拍类型等枚举值与英文完全一致。剧本格式自身的标记
 * （[VISUAL]、[ACTION]、[AUDIO]、[HOOK]、“SCENE 3 — … — NIGHT” 式场景标题、
 * “Characters:”、日夜词）沿用产品存储的英文格式，不在词典里
 * （components/marketing/kit/screenplay.tsx）。
 */
export const samples: Messages["samples"] = {
  // PO-REVIEW: 示例剧整体（剧名《错嫁》、人物名、情节）为中文改写，请确认风格与题材是否合适。
  production: {
    series: {
      title: "错嫁",
      logline:
        "婚礼当天，新娘被递上一份离婚协议。她只有一夜时间查出是谁伪造了它——天亮之前，一个陌生男人找上门来，说她嫁错了人。",
      cast: {
        elena: { name: "林晚", short: "林晚", role: "新娘", want: "查明真相" },
        harlow: { name: "顾夫人", short: "顾夫人", role: "新郎的母亲", want: "把她赶出顾家" },
        mira: { name: "许蔓", short: "许蔓", role: "伴娘", want: "得到原谅" },
        adrian: { name: "陆沉", short: "陆沉", role: "陌生男人" },
      },
      episodes: {
        e1: {
          title: "离婚协议",
          hook: "婚礼宣誓到一半，准婆婆把离婚协议递到林晚面前。",
          cliffhanger: "一个陌生男人自称才是真正的新郎。",
        },
        e2: {
          title: "陌生人",
          hook: "陆沉拿出一本结婚证，上面写着她的名字。",
          cliffhanger: "他叫出了她的乳名。",
        },
        e3: {
          title: "账本",
          hook: "林晚潜入顾家书房，寻找家族账本。",
          cliffhanger: "伪造的协议上，竟有伴娘的签名。",
        },
      },
      // PO-REVIEW: 整季故事弧的节点名（开端 / 中点 / 高潮）需与第二阶段应用内故事页的用词一致。
      arc: {
        beginning: { label: "开端", beat: "林晚在自己的婚礼上被递上离婚协议。" },
        midpoint: { label: "中点", beat: "伪造者是她信任的人。" },
        climax: { label: "高潮", beat: "林晚拿着家族账本，与顾家当面对质。" },
      },
    },
    scenes: {
      s1: {
        location: "婚礼大厅",
        beats: { HOOK: "婚礼宣誓到一半，准婆婆把离婚协议递到林晚面前。" },
        visual: "全景拍婚礼台，推近信封",
        audio: "婚礼进行曲戛然而止",
      },
      s2: {
        location: "新娘化妆间",
        beats: { SETUP: "顾家给她最后期限：天亮前签字走人。" },
        visual: "镜中双人镜头，婚纱还穿在身上",
        audio: "隔墙传来闷闷的喜宴音乐",
      },
      s3: {
        location: "婚礼大厅",
        beats: { CONFLICT: "签名对不上。" },
        visual: "水晶灯下，特写墨迹",
        audio: "空荡的大厅里，烛火噼啪轻响",
      },
      s4: {
        location: "酒店走廊",
        beats: {
          ESCALATION: "伴娘早就知情。",
          "TURNING POINT": "协议是她信任的人伪造的。",
        },
        visual: "手持跟拍，许蔓不敢看她的眼睛",
        audio: "脚步落在地毯上，电梯“叮”的一声",
      },
      s5: {
        location: "酒店台阶",
        beats: { CLIFFHANGER: "陌生男人：“我才是你该嫁的人。”" },
        visual: "台阶全景，缓缓推向陆沉",
        audio: "雨打石阶，音乐骤停",
      },
    },
    scene3: {
      visual: "椅子已经叠起，烛火将熄。林晚还穿着婚纱，那支笔她碰都没碰。",
      harlowLine: "今晚签了字，你还能体面地走。",
      action: "林晚把那页纸举向水晶灯。",
      elenaLine: "这不是他的签名。",
      emotion: "屈辱 → 怀疑",
      transition: "切至",
    },
    episode1: {
      objective: "毁掉林晚的婚礼，并埋下疑问：离婚协议是谁伪造的？",
    },
    scene5: {
      summary: "林晚独自站在酒店台阶上，遇见一个自称是她真正新郎的陌生人。",
      lines: {
        rain: "雨夜。林晚独自站在台阶上，手里的协议被雨水浸透。",
        arrival: "车门一响。一个穿深色西装的男人从雨里走来，停在比她低一级的台阶上。",
        name: "你是林晚。",
        question: "你是谁？",
        claim: "我才是你该嫁的人。",
      },
      directions: { name: "低声，笃定", question: "戒备" },
      transition: "切至黑场",
      sceneHook: "一句她无从反驳的话。",
    },
    reference: {
      title: "雨夜契约（示例）",
      transcript: {
        curb: "雨夜。一个快递员被人从黑色轿车里推到路边。",
        offer: "沈砚：签了它，你父亲的债一笔勾销。",
        refusal: "苏念：结婚协议？我根本不认识你。",
        signing: "她在湿漉漉的引擎盖上签了字。",
        office: "办公室。沈砚又向律师解释了一遍那笔债。",
        window: "后车窗降下，车里坐着的是她的前未婚夫周牧。",
        greeting: "周牧：苏念，好久不见。",
      },
      premise: "快递员为了替父亲还债，签下陌生男人的结婚协议——却发现前未婚夫就坐在那辆车里。",
      hook: "开场似乎靠第一句台词里的强迫交易抓人：观众还不知道她叫什么，她就已经被逼到了绝路。",
      // PO-REVIEW: 故事结构节点名需与第二阶段应用内拆解报告的用词一致。
      structure: {
        setup: "铺垫",
        incitingIncident: "激励事件",
        risingAction: "冲突升级",
        turningPoint: "转折点",
        climax: "高潮",
        ending: "结局",
      },
      characters: {
        nora: "苏念 — 主角 — 想让父亲摆脱债务",
        vance: "沈砚 — 对手 — 想要她的签名，原因暂未交代",
        theo: "周牧 — 她的前未婚夫 — 立场不明",
      },
      pacing: "开场节奏快；办公室那场戏拖慢了中段；最后几秒加速推向揭晓。",
      retention: "一个可能的留存机制，是最后一个镜头留下的疑问：这份协议究竟是为谁签的？",
      emotionalBeats: {
        sympathy: "同情",
        curiosity: "好奇",
        anger: "愤怒",
        anticipation: "期待",
      },
      weakSpot: "办公室那场戏似乎重复了开场已经交代过的信息。",
    },
    projects: {
      secondWife: "二婚嫁给初恋",
      quietInheritance: "老宅遗嘱",
    },
  },

  // PO-REVIEW: 项目题材的中文名（尤其 historical → 古装）需与第二阶段应用内的题材标签一致。
  genres: {
    romance: "爱情",
    revenge: "复仇",
    family: "家庭",
    mystery: "悬疑",
    thriller: "惊悚",
    comedy: "喜剧",
    fantasy: "奇幻",
    sci_fi: "科幻",
    crime: "犯罪",
    historical: "古装",
    other: "其他",
  },
  projectStatuses: {
    draft: "草稿",
    in_progress: "进行中",
    completed: "已完成",
    archived: "已归档",
  },
  // PO-REVIEW: 拍摄分解里的时间用“日 / 夜”；剧本纸面上的场景标题仍是产品存储格式的英文（NIGHT）。
  timeOfDay: { day: "日", night: "夜" },
  beatKinds: {
    HOOK: "钩子",
    SETUP: "铺垫",
    CONFLICT: "冲突",
    ESCALATION: "冲突升级",
    "TURNING POINT": "转折点",
    CLIFFHANGER: "悬念",
  },

  common: {
    simplifiedView: "简化视图",
    spec: { input: "输入", output: "输出", cost: "费用" },
    currentVersion: "第 {version} 版 · 当前",
    episodeShort: "第 {number} 集",
    episodeCount: { one: "{count} 集", other: "{count} 集" },
    sceneCount: { one: "{count} 场", other: "{count} 场" },
    sceneOf: "第 {number} 场 / 共 {count} 场",
    hook: "钩子",
    cliffhanger: "悬念",
    characters: "人物",
    transition: "转场",
  },

  heroBoard: {
    meta: "示例剧集 · 虚构",
    caption: {
      live: "工作台的设计概念图，当前打开的是一场戏。项目、故事、分集大纲、分集剧本和拍摄分解现已全部上线；在应用里，它们分属不同页面。示例剧集为虚构内容。",
    },
    breadcrumb: "项目 / {title} / 第 {season} 季 /",
    breadcrumbEpisode: "第 {number} 集 /",
    scene: "第 {number} 场",
    episodeOf: "第 {number} 集 / 共 {count} 集 · {scenes}",
    project: "项目",
    season: "第 {season} 季 · {episodes}",
    moreEpisodes: "+ 另有 {count} 集",
    episodeTitle: "第 {number} 集 — {title}",
    structure: "第 {number} 集 — 结构",
    sceneShort: "第 {number} 场",
    fields: { emotion: "情绪", visual: "画面" },
    seasonStrip: "第 {season} 季",
    cliffhangers: "每一集都以悬念收尾",
  },

  liveToday: {
    slug: "现已上线",
    heading: "今天就能新建项目。",
    // PO-REVIEW: Promises every credit added or spent appears in the credit history.
    body: "项目功能已上线：每部剧建一个项目，填写简介、题材和状态，还能在积分记录里查看每一笔积分的增加和使用。拆解报告和故事可以归入所属项目，每个项目都会列出旗下故事的分集剧本。",
    genres: "题材",
    statuses: "状态",
    caption: "已上线的项目页和积分页的简化示意。项目名称仅为示例。",
    projects: "项目",
    columns: { name: "名称", genre: "题材", status: "状态" },
    credits: "积分",
    // PO-REVIEW: 积分记录里注册赠送那一笔的名称（英文 Welcome credits），与应用内积分记录的类型标签（app.credits）一致。
    ledger: { initial_grant: "注册赠送积分" },
  },

  analyzer: {
    heading: "看懂一部短剧为什么能留住观众。",
    intro: {
      live: "粘贴你正在研究的短剧剧本、台词转写稿或剧情梗概——也可以是你自己的草稿。{tool}能把它拆成钩子、核心设定、人物、冲突、结构、反转、悬念、情绪节拍、节奏，以及可能的留存机制。",
    },
    // PO-REVIEW: 产品承诺（只给解读、不给评分或爆款指数），请确认措辞与英文一致。
    note: "它给出的是解读，而不是评分——会说“一个可能的留存机制是……”，绝不给出爆款指数。每份拆解报告都会保存在你的拆解记录里；如果选了项目，也会保存到该项目中。",
    spec: {
      input: "粘贴文本，{min}–{max} 字——不支持链接、网页抓取或视频上传。",
      output: "概览 · 结构 · 人物 · 留存 · 节奏 · 短剧元素 · 情绪节拍 · 套路 · 薄弱之处",
      // PO-REVIEW: 计费与退还积分的说法（开始前显示费用；拆解失败退还积分），请核对与英文完全一致。
      cost: "{cost}，开始前会显示。拆解失败会退还积分。",
    },
    caption: "已上线的{tool}报告的简化示意。示例短剧及其拆解报告均为虚构。",
    meta: "{source} · {genre} · {credits} 积分",
    completed: "已完成",
    labels: {
      overview: "概览",
      openingHook: "开场钩子",
      structure: "故事结构",
      retention: "留存",
      emotionalBeats: "情绪节拍",
    },
    more: "+ <phone>故事结构 · </phone>人物 · 节奏 · 短剧元素 · 可复用的套路 · 薄弱之处",
  },

  story: {
    slug: "{story}与{episodes}",
    heading: "把一个设定，写成一整季。",
    intro: {
      live: "写一份简短的创作简报，或者从你的某份拆解报告出发——借用的是它的叙事套路，而不是剧情。{tool}能起草故事圣经（一句话梗概、核心设定、人物与人物关系、世界观和整季故事弧），再写出分集大纲，每一集都有钩子、冲突、主要事件和悬念。",
    },
    body: "可以重新生成整个故事、单个角色、整份大纲或单独一集，愿意的话再附上一句简短的创作方向。每次完成的生成都会保存为一个版本，在版本记录里可以恢复近期的任意版本。",
    spec: {
      input: "你的核心设定、题材、基调、目标观众、平台和 {min}–{max} 集——还可以选一份拆解报告作为灵感。",
      output: "一句话梗概 · 核心设定 · 人物 · 世界观 · 整季故事弧 · 分集大纲",
      // PO-REVIEW: 计费与退还积分的说法（开始前显示费用；生成失败退还积分），请核对与英文完全一致。
      cost: "{story} · {outline} · {regeneration}。开始前会显示费用；生成失败会退还积分。",
    },
    // PO-REVIEW: 大纲按每 {block} 集一组计费（不足一组按一组计，全站统一），中文比英文多写了“积分”单位，请核对。
    outlineCost: {
      single: "大纲每份 {cost} 积分",
      twoBlocks: "大纲 {block} 集以内 {cost} 积分，{next}–{max} 集 {maxCost} 积分",
      blocks: "大纲按每 {block} 集一组计费，每组 {cost} 积分，不足一组按一组计",
    },
    // PO-REVIEW: 重新生成的计费说法，中文比英文多写了“积分”单位，请核对。
    regenerationCost: {
      same: "重新生成单个角色或单集 {cost} 积分",
      different: "重新生成单个角色 {character} 积分，单集 {episode} 积分",
    },
    castLine: {
      known: "{role} — 想{want}",
      unknown: "{role} — 动机：尚未揭晓",
    },
    caption: "已上线的{tool}工作区的简化示意。示例故事为虚构。",
    labels: {
      logline: "一句话梗概",
      seasonArc: "整季故事弧",
      outline: "分集大纲",
    },
    moreEpisodes: { one: "还有 {count} 集", other: "还有 {count} 集" },
    more: "+ <phone>整季故事弧 · {phoneMore} · </phone><wide>{wideMore} · </wide>核心设定 · 核心冲突 · 世界观 · 版本记录",
  },

  episodes: {
    slug: "{scenes}与{production}",
    heading: "每一集，都细化到每一场。",
    intro: {
      live: "从故事大纲里任选一集。{tool}能把它写成短剧剧本：开场钩子；一场场短戏，包含地点、时间、人物、动作、附表演提示的对白、画面与声音指示、转场和场尾钩子；最后以悬念收尾。可以按剧本阅读，也可以按场查看拍摄分解，交给你的剧组。",
    },
    body: "可以重写整集或单独一场，愿意的话再附上一句简短的创作方向，也可以自己动手改剧本。每次完成的修改都会保存为一个版本（在版本记录里可以恢复近期的任意版本）；剧本还能复制，或导出为 .txt 或 .json。",
    spec: {
      input: "故事当前大纲中的一集，以及一条不超过 {max} 字的创作方向（选填）。",
      output: "本集目标 · 开场钩子 · {min}–{max} 场 · 附表演提示的对白 · 画面与声音指示 · 悬念 · 拍摄分解",
      // PO-REVIEW: 计费与退还积分的说法（手动编辑免费；开始前显示费用；生成失败退还积分），请核对与英文完全一致。
      cost: "{cost} · 重新生成单场 {sceneCost} 积分 · 手动编辑免费。开始前会显示费用；生成失败会退还积分。",
    },
    caption: "已上线的{tool}的简化示意：一场戏的剧本，旁边是它的各项字段。示例剧本为虚构。",
    breakdownLabel: "拍摄分解",
    // PO-REVIEW: 产品范围的说法（只写剧本，不生成视频、配音或图片）；邀请制的媒体功能上线后需要一起更新中英文。
    breakdownCaption: "拍摄分解的简化示意，每份分集剧本都附带。{brand}只写剧本，不生成视频、配音或图片。",
    episodeTitle: "第 {number} 集 — {title}",
    labels: {
      objective: "本集目标",
      openingHook: "开场钩子",
      endingCliffhanger: "结尾悬念",
    },
    screenplay: "剧本",
    sceneBreakdown: "第 {number} 场 — 拍摄分解",
    fields: {
      location: "地点",
      time: "时间",
      visual: "画面指示",
      audio: "声音指示",
      sceneHook: "场尾钩子",
    },
    more: "+ 第 {first}–{last} 场 · 重写整集或单场 · 编辑 · 复制 · 导出 .txt / .json · 版本记录",
    breakdownMeta: "· 拍摄分解 · {scenes}",
    scene: "场次",
  },
};
