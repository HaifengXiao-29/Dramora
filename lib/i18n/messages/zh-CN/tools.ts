import type { Messages } from "@/lib/i18n/messages/en";

/**
 * 中文文案：`tools` 命名空间（与英文键名一致）——公开的工具页、工具页各区块和工具总览页。
 * 费用、限制和数量都是占位符，由 lib/config/* 填入；工具名和环节名来自 lib/config/release.ts。
 * 用词遵循 docs/i18n-glossary.md。
 */
export const tools: Messages["tools"] = {
  common: {
    creditsAmount: "{amount} 积分",
    range: "{min}–{max}",
    // PO-REVIEW: 退还积分规则（失败自动退还、积分不足不扣、重复请求不重复扣），请确认与英文完全一致、没有多承诺。
    refundRule:
      "如果某次任务因任何原因失败（超时、服务商出错，或输出未通过校验），扣除的积分会自动退还，扣除和退还都会显示在你的积分记录里。积分不足时不会扣除任何积分。重复点击或重试的请求会被识别，不会重复扣费。",
    outlineBand: "生成 {from}–{to} 集的分集大纲",
    stageLabel: "{numbers} · {names}",
    stagePair: "{first}与{second}",
  },

  analyzer: {
    seoTitle: "AI {tool}：看懂短剧剧本的钩子、结构与节奏",
    // PO-REVIEW: Search snippet states the price per analysis ({cost}).
    seoDescription:
      "粘贴短剧的剧本、台词转写稿或剧情梗概，得到一份拆解报告，分析它的钩子、结构、人物、节奏和可能的留存机制。每次拆解 {cost}。",
    headline: "看懂一部短剧，凭什么抓住观众。",
    lead: "粘贴你正在研究的短剧的剧本、台词转写稿或剧情梗概，也可以是你自己的草稿，就能得到一份结构化的拆解报告，涵盖钩子、结构、人物、冲突、反转、悬念、情绪节拍、节奏和可能的留存机制。它给出的是解读，从不打分，也不预测能不能爆。",
    bring: {
      text: "以文本形式粘贴的剧本、台词转写稿或剧情梗概：{range} 字。",
      titleAndKind: "标题（不超过 {titleMax} 字）和文本类型：{kinds}。",
      optional: "选填：题材，以及用来归档这份拆解报告的项目。",
    },
    get: {
      overview: "概览：题材、核心设定、可能的目标观众和内容摘要。",
      structure: "故事结构：开场钩子、铺垫、激励事件、核心冲突及其升级；文本写到的话，还包括中点、反转、高潮、结局和悬念。",
      characters: "人物：每个主要角色的定位、目标、动机、冲突、人物关系和成长弧线。",
      retention: "留存：开场机制、好奇点、情绪高点、揭示、反转、悬念和集尾钩子。",
      // PO-REVIEW: R-15 第二阶段起「场景」专指 location，scene 用「场 / 场次」：原「场景和信息密度」改为「场次和信息密度」。
      pacing: "节奏：场次和信息密度、冲突频率、情绪推进，以及拖沓或薄弱的段落。",
      elements: "短剧元素与情绪节拍：例如身份反转或一个秘密，以及每个关键时刻想调动的情绪。",
      patterns: "可复用的套路、薄弱之处，以及这份拆解本身的局限（例如节选在高潮之前就结束了）。",
    },
    steps: {
      paste: {
        title: "粘贴文本",
        detail: "粘贴剧本、台词转写稿或剧情梗概，起个标题；愿意的话，再选上题材和项目。只接受文本，不支持链接、视频和音频。",
      },
      cost: {
        title: "确认费用",
        // PO-REVIEW: 扣费时机（开始前显示、拆解开始时扣除）。
        detail: "开始前会显示所需的 {cost}，拆解开始时扣除。",
      },
      read: {
        title: "阅读报告",
        detail: "拆解完成后报告随即打开，并保存在你的拆解记录里；如果选了项目，也会保存到该项目中。",
      },
      build: {
        title: "继续创作",
        detail: "以这份拆解报告为灵感，在{storyTool}里新建故事。传过去的只有它的套路和方法，生成时也会要求不要沿用它的人物、情节或对白。",
      },
    },
    costs: {
      analyze: "拆解一部短剧",
    },
    // PO-REVIEW: 注册即得积分可完成的拆解次数，以及前面的退还积分规则。
    costNote: {
      one: "{refundRule}每个账号注册即得的 {signupCredits}，可完成 {count} 次拆解。",
      other: "{refundRule}每个账号注册即得的 {signupCredits}，可完成 {count} 次拆解。",
    },
    limits: {
      source: "源文本：每次拆解 {range} 字。",
      textOnly: "仅支持文本：不会打开链接、抓取网页或观看视频，也没有接入 TikTok、YouTube 或 Instagram。",
      interpretation: "只做解读，不做预测：没有评分、排名或播放量预估。",
      fixed: "每份拆解报告生成后就不再变化；草稿改过之后，请重新拆解一次。",
      private: "拆解报告仅你自己可见。",
    },
    faqs: {
      input: {
        question: "{tool}支持粘贴哪些内容？",
        answer:
          "文本：短剧的剧本、台词转写稿或剧情梗概，或者你自己的草稿，长度 {range} 字。它不会打开链接，不会下载或观看视频，也不会连接 TikTok、YouTube Shorts 或 Instagram Reels。",
      },
      viral: {
        question: "它能预测一部短剧会不会爆吗？",
        // PO-REVIEW: “没有任何工具能保证效果”属于不作保证的表述，请确认措辞。
        answer:
          "不能。它给出的是解读（例如“一个可能的留存机制是……”），而不是评分、排名或播放量预估。没有任何工具能保证效果；拆解报告帮你看清结构，再把它用到你自己的创意上。",
      },
      credits: {
        question: "拆解失败的话，积分怎么办？",
        // PO-REVIEW: 扣费时机和退还积分规则。
        answer: "每次拆解 {cost}，在拆解开始时扣除。{refundRule}",
      },
      inspiration: {
        question: "写自己的故事时，能用上拆解报告吗？",
        answer:
          "可以。在{storyTool}里新建故事时，你可以选一份自己的拆解报告作为灵感。传过去的只有它的套路和方法，比如题材、开场方式、节奏、可复用的套路和要避开的弱点；不包括它的标题、核心设定、摘要、人物列表或结构分析，也不包括你粘贴的原文本身（不过拆解报告的笔记里可能引用了原文的台词）。生成时会明确要求不要沿用它的人物、情节或对白。",
      },
    },
  },

  story: {
    seoTitle: "AI {tool}：把短剧创意变成故事圣经和分集大纲",
    // PO-REVIEW: Search snippet states the price per story ({cost}).
    seoDescription:
      "把系列短剧的创意变成故事圣经（一句话梗概、人物、世界观和整季故事弧），再生成带钩子和悬念的分集大纲。每个故事 {cost}。",
    headline: "把一个设定，写成一整季。",
    lead: "写一份简短的创作简报，就能得到一份故事圣经：一句话梗概、核心设定、人物与人物关系、世界观和整季故事弧；再生成 {episodes} 集的分集大纲，每集都有钩子、冲突、主要事件和悬念。你可以重新生成整份故事圣经、整份大纲、单个角色或大纲中的单集，愿意的话再附上创作方向；每次完成的生成都会保存为一个版本。",
    summary: "{storyGet}，再加一份逐集的分集大纲。",
    bring: {
      premise: "标题和核心设定（{range} 字）。",
      format: "集数（{episodes} 集）和每集的大致时长（{shortest}到 {longest}）。",
      optional: "选填：题材、基调、目标观众和平台（{platforms}）、所属项目，以及一份作为灵感的拆解报告。",
    },
    get: {
      overview: "故事概览：一句话梗概、核心设定、核心冲突和中心戏剧问题。",
      characters: "人物：每个角色的性格、动机、目标、恐惧或弱点、人物关系和成长弧线。",
      world: "世界观：故事背景，以及对情节有影响的规则。",
      arc: "整季故事弧：开端、转折点、中点、反转、高潮、结局和留待后续的线索。",
      outline: "分集大纲：每一集的摘要、钩子、冲突、主要事件、转折点、揭示、情绪目标和悬念。",
    },
    steps: {
      brief: {
        // PO-REVIEW: "brief" 译作「创作简报」（全站统一），请确认用词（备选：故事信息、创作需求）。
        title: "填写创作简报",
        // PO-REVIEW: “保存简报免费”。
        detail: "描述核心设定和形式。保存简报免费，在生成任何内容之前，你都可以随时回来接着改。",
      },
      bible: {
        title: "生成故事圣经",
        // PO-REVIEW: 费用在开始前显示。
        detail: "{cost}，开始前会显示：生成概览、人物、世界观和整季故事弧。",
      },
      outline: {
        title: "规划整季大纲",
        // PO-REVIEW: 英文 “per started block of 10 episodes” 译作「按每 10 集一组计费，不足一组按一组计」（全站统一），请确认计费表述。
        detail: "为每一集写出钩子、冲突、事件和悬念。按每 {block} 集一组计费，每组 {cost}，不足一组按一组计。",
      },
      refine: {
        title: "继续打磨",
        detail:
          "重新生成整份故事圣经、整份大纲、单个角色或大纲中的单集，可附上不超过 {directionMax} 字的创作方向。新的故事圣经会开启一份新的大纲，之前的大纲留在较早的版本里。每次完成的生成都会保存为一个版本；版本记录列出最近 {historyLimit} 次生成，其中任何已完成的版本都可以恢复。",
      },
    },
    costs: {
      bible: "生成或重新生成故事圣经",
      character: "重新生成单个角色",
      episode: "重新生成大纲中的单集",
      brief: "保存或编辑创作简报",
    },
    // PO-REVIEW: 示例整季费用（10 集）和前面的退还积分规则。
    costNote:
      "{refundRule}一份故事圣经加一份 10 集大纲共 {bibleAndOutline}；再用{episodeTool}写完全部 10 集剧本，整季合计 {season}。",
    limits: {
      size: "每个故事 {episodes} 集；核心设定不超过 {premiseMax} 字；创作方向不超过 {directionMax} 字。",
      order: "必须先有故事圣经，才能生成大纲；每个故事同一时间只能进行一项生成。",
      copy: "重新生成大纲、单个角色或大纲中的单集时，其余内容都从你开始时所在的版本复制过来；新的故事圣经会开启一份新的大纲。",
      inspiration:
        "作为灵感的拆解报告只提供它的套路和方法，不包括标题、核心设定、人物列表或结构分析；生成时也会要求不要沿用它的人物、情节或对白。",
      private: "故事仅你自己可见。",
    },
    faqs: {
      start: {
        question: "在{tool}里新建故事，需要准备什么？",
        // PO-REVIEW: “保存简报免费”。
        answer:
          "标题和核心设定（{premise} 字）、集数（{episodes} 集）和每集的大致时长。题材、基调、目标观众、平台、所属项目和用作参考的拆解报告都是选填。保存简报免费。",
      },
      cost: {
        question: "故事圣经和整季大纲要花多少积分？",
        // PO-REVIEW: 计费说明（按组计费、10 集示例、整季合计），请确认与英文一致。
        answer:
          "故事圣经 {bible}；大纲按每 {block} 集一组计费，每组 {outline}，不足一组按一组计。所以一个 10 集故事的故事圣经加大纲共 {tenEpisodes}，{maxEpisodes} 集的故事共 {maxEpisodesCost}。在{episodeTool}里写分集剧本，每集另需 {script}；一季 10 集、每集都写成剧本，合计 {season}。每项费用都会在开始前显示。",
      },
      character: {
        question: "能只改一个角色，而不全部重新生成吗？",
        // PO-REVIEW: 单个角色 / 单集的重新生成费用；示例创作方向是意译（英文：make the rival more sympathetic）。
        answerSameCost:
          "可以。重新生成单个角色或大纲中的单集需要 {cost}，你还可以附上一条简短的创作方向，比如“让情敌更值得同情一点”。其余内容都从你开始时所在的版本复制过来。",
        // PO-REVIEW: 单个角色与单集价格不同时的说法。
        answerDifferentCost:
          "可以。重新生成单个角色需要 {cost}，重新生成大纲中的单集需要 {episodeCost}，你还可以附上一条简短的创作方向，比如“让情敌更值得同情一点”。其余内容都从你开始时所在的版本复制过来。",
      },
      versions: {
        question: "之前的版本会怎样？",
        answer:
          "每次完成的生成都会保存为故事的一个新版本，已完成的版本不会再改变。版本记录列出最近 {historyLimit} 次生成，包括失败的尝试；其中任何已完成的版本都可以恢复，恢复后即成为当前版本。",
      },
      scripts: {
        question: "{tool}会写分集剧本吗？",
        answer: "它负责写大纲。{episodeTool}可以把大纲中的任意一集写成逐场的分集剧本，并附带拍摄分解。",
      },
    },
  },

  episode: {
    seoTitle: "AI {tool}：逐场写出短剧分集剧本",
    // PO-REVIEW: Search snippet states the price per episode script ({cost}).
    seoDescription:
      "为大纲中的任意一集写剧本：{scenes} 个短场次，含对白、表演提示、画面与声音指示，并附拍摄分解。每集 {cost}。",
    headline: "每一集，都细化到每一场。",
    lead: "从故事大纲中任选一集，就能得到一份短剧剧本：有开场钩子，有包含动作、对白和表演提示的短场次，有画面与声音指示，结尾留下悬念；另附逐场的拍摄分解，方便交给剧组。它只写剧本，不生成视频、配音或图片。",
    bring: {
      story: "一个已在{storyTool}里做好分集大纲的故事：从它当前的大纲中任选一集。",
      direction: "选填：不超过 {directionMax} 字的创作方向，例如“对峙戏再冷一点”。",
    },
    get: {
      frame: "本集的目标、开场钩子和结尾悬念。",
      scenes: "{scenes} 个短场次，每场都有地点、时间、出场人物、摘要，以及带情绪和表演提示的动作与对白。",
      direction: "每一场的画面与声音指示、转场和场尾钩子。",
      formats: "按剧本格式排好的剧本，以及逐场的拍摄分解。",
      export: "复制剧本，或连同拍摄分解一起导出为 .txt 或 .json。",
    },
    steps: {
      pick: {
        title: "选择一集",
        // PO-REVIEW: “打开分集页面不会扣除任何积分”。
        detail: "打开一个已有大纲的故事，选择其中任意一集。打开分集页面不会扣除任何积分。",
      },
      direction: {
        title: "添加创作方向",
        detail: "选填：不超过 {directionMax} 字，说明基调、节奏或想要突出的内容。",
      },
      generate: {
        title: "生成剧本",
        // PO-REVIEW: 费用在开始前显示。
        detail: "{cost}，开始前会显示：生成全部场次、剧本和拍摄分解。",
      },
      revise: {
        title: "修改并交付",
        // PO-REVIEW: 英文 “({sceneCost} each)”（目前 3 积分）的范围有歧义；中文只把单场费用用于“重新生成某一场 / 只重写对白”（重写整集按剧本价计费），请确认。
        detail:
          "可以重写整集；也可以重新生成某一场，或只重写它的对白（每次 {sceneCost}）；还可以免费自己编辑剧本。你可以恢复任意一个最近已完成的版本（版本记录列出最近 {historyLimit} 次改动），然后复制或导出。",
      },
    },
    costs: {
      script: "写分集剧本，附拍摄分解（或重写整集）",
      scene: "重新生成单场",
      dialogue: "只重写单场的对白",
      edit: "自己编辑剧本",
      export: "复制或导出 .txt / .json",
    },
    // PO-REVIEW: 10 集剧本的示例费用和前面的退还积分规则。
    costNote: "{refundRule}10 集分集剧本共 {tenScripts}。",
    limits: {
      scenes: "每份剧本 {scenes} 场，每场最多 {linesMax} 行动作和对白。",
      text: "剧本正文不超过 {scriptMax} 字；创作方向不超过 {directionMax} 字。",
      versions:
        "每集最多 {versionsMax} 个版本：每次生成和编辑都计入，失败的尝试不计；达到上限后，这一集不再接受新的改动（仍可恢复版本）。每集同一时间只能进行一项改动。",
      history: "版本记录列出最近 {historyLimit} 次改动，包括失败的尝试。",
      outline: "这一集必须在故事当前的大纲里。",
      scriptsOnly: "只写剧本：不生成视频、配音、图片或音乐。",
    },
    faqs: {
      needs: {
        question: "使用{tool}需要准备什么？",
        answer: "一个已在{storyTool}里做好分集大纲的故事。从它当前的大纲中任选一集；愿意的话，再附上不超过 {directionMax} 字的创作方向。",
      },
      contents: {
        question: "分集剧本里有什么？",
        answer:
          "本集的目标、开场钩子和结尾悬念，以及 {scenes} 个短场次：每场都有地点、时间、出场人物、动作、带表演提示的对白、画面与声音指示、转场和场尾钩子。拍摄分解按同样的场次列出，方便剧组使用。",
      },
      edit: {
        question: "我可以自己修改剧本吗？",
        // PO-REVIEW: “自己编辑免费”、重写 / 重新生成单场的费用和版本上限。
        answer:
          "可以，而且免费。每次编辑都会保存为一个新版本，每次重写（{scriptCost}）或重新生成某一场（{sceneCost}）也一样。你可以恢复任意一个最近已完成的版本：版本记录列出最近 {historyLimit} 次改动，包括失败的尝试。每集最多 {versionsMax} 个版本，每次编辑和生成都计入（失败的尝试不计）；达到上限后就不再接受新的改动。",
      },
      media: {
        question: "它能生成视频、配音或图片吗？",
        // PO-REVIEW: 与英文一致地说明“视频、配音、图片和音乐生成不属于本产品”；M11 媒体功能上线时需与英文一起修改。
        answer:
          "不能。它只写剧本和拍摄分解（地点、人物、对白，以及画面与声音指示），你可以复制，或导出为 .txt 或 .json，交给剧组或其他工具使用。视频、配音、图片和音乐生成都不属于本产品的功能。",
      },
      failure: {
        question: "生成失败了怎么办？",
      },
    },
  },

  index: {
    seoTitle: "短剧制作 AI 工具：拆解、故事与分集剧本",
    seoDescription:
      "三款面向系列短剧的 AI 工具：先拆解一部成功的短剧，再把故事创意变成故事圣经和分集大纲，最后逐场写出每一集的分集剧本。",
    headline: "一个创意，贯穿三款工具。",
    // PO-REVIEW: “项目免费”。
    lead: "每款工具都承接上一款的成果：拆解报告可以为故事提供灵感，故事的分集大纲驱动每一集的剧本，每份剧本再按场拆分，用于拍摄制作。串起这些工具的项目本身免费。",
  },

  page: {
    breadcrumbLabel: "面包屑导航",
    openTool: "打开{tool}",
    heroLabel: "AI {tool}<sr>：</sr>",
    inputsSlug: "输入与输出",
    inputsHeading: "你提供什么，得到什么。",
    youBring: "你提供",
    youGet: "你得到",
    stepsSlug: "使用流程",
    stepsHeading: { one: "{count} 步，从头到尾。", other: "{count} 步，从头到尾。" },
    costsAndLimitsLabel: "费用与限制",
    creditsSlug: "积分",
    costsHeading: "需要多少积分。",
    // PO-REVIEW: "免费" on 0-credit cost rows: a price claim.
    free: "免费",
    limitsSlug: "限制",
    limitsHeading: "能力边界。",
    questionsSlug: "常见问题",
    faqHeading: "关于{tool}。",
    moreToolsSlug: "更多工具",
    allTools: "全部工具",
    relatedHeading: "流程中的其他环节。",
    howItWorksLink: "了解{tool}怎么用",
  },

  indexPage: {
    slug: "工具",
    heroLabel: "短剧 AI 工具<sr>：</sr>",
    listLabel: "工具列表",
    notInScriptLabel: "剧本之外",
    // PO-REVIEW: “项目免费”和“任何工具都无法保证播放量”（不作保证的表述）。
    notInScript: "项目（每部剧一个）免费。{brand}不提供成片视频、AI 配音、图片或自动发布，任何工具都无法保证播放量。",
  },
};
