import type { AppMessages } from "@/lib/i18n/messages/en/app";

/**
 * 中文文案：`app.stories`（与 en/app/stories.ts 键名一致）——故事生成的页面和组件。
 * 生成的故事（故事圣经、分集大纲）是 AI 输出，保持原文；这里只翻译它周围的固定标题、标签和提示。
 * 人名、标题等用户数据用「」括起，避免中文与拉丁字母之间的空格问题。版本一律写作「第 N 版」，与分集编剧一致。
 */
export const stories: AppMessages["stories"] = {
  labels: {
    roles: {
      protagonist: "主角",
      antagonist: "反派",
      // PO-REVIEW: "Love interest" 译作「恋爱对象」（感情线上的角色），请确认是否有更习惯的说法。
      love_interest: "恋爱对象",
      ally: "盟友",
      rival: "对手",
      family: "家人",
      mentor: "导师",
      other: "配角",
    },
    state: {
      draft: "草稿",
      generating: "生成中…",
      generated: "已生成",
      generatedVersion: "已生成 · 第 {version} 版",
    },
    // 版本记录里每一行（包括进行中和失败的尝试）都用这一组，所以不写「了」。
    change: {
      storyOriginal: "初版故事",
      storyRegenerated: "重新生成故事",
      outline: "新的分集大纲",
      characterNamed: "重新生成角色「{name}」",
      characterNumbered: "重新生成第 {number} 个角色",
      character: "重新生成角色",
      episodeNumbered: "重新生成第 {number} 集的大纲",
      episode: "重新生成单集大纲",
    },
    // 进行中的标题（processing.title 加上「正在」）和失败说明（failed.body）共用，所以不带「正在」。
    generating: {
      storyRewrite: "重写故事",
      storyWrite: "撰写故事",
      outline: "撰写分集大纲",
      characterNamed: "重写「{name}」",
      character: "重写角色",
      episodeNumbered: "重写第 {number} 集的大纲",
      episode: "重写单集大纲",
    },
    operationNouns: {
      story: "故事",
      outline: "分集大纲",
      character: "角色",
      episode: "单集大纲",
    },
    storyDescription: {
      first: "根据你的创作简报撰写概览、人物、世界观和整季故事弧。下一步是分集大纲。",
      regenerateWithOutline:
        "根据你的创作简报重新撰写概览、人物、世界观和整季故事弧。这会开启一份新的分集大纲，当前的故事和大纲会保留在版本记录中。",
      regenerate: "根据你的创作简报重新撰写概览、人物、世界观和整季故事弧。当前版本会保留在版本记录中。",
    },
    outlineDescription: {
      replace: "为当前故事重新撰写一份 {count} 集的大纲。当前大纲会保留在版本记录中。",
      new: "根据当前故事和你的创作简报规划 {count} 集，每集包含钩子、冲突、关键事件、揭示和悬念。",
    },
    retry: {
      // PO-REVIEW: 扣费与自动退还积分的说法（新的一次生成，开始时扣除积分，失败时自动退还）。
      note: "这是一次新的生成：开始时扣除积分，失败时自动退还；开始前可以先修改创作方向。",
      withNote: "{description}{note}",
      storyRegenerateTitle: "重新生成故事，再试一次？",
      storyGenerateTitle: "生成故事，再试一次？",
      outlineTitle: "生成分集大纲，再试一次？",
      characterNamedTitle: "重新生成「{name}」，再试一次？",
      characterTitle: "重新生成这个角色，再试一次？",
      characterDescription: "重写这个角色，使其与故事的其余部分保持一致。",
      episodeNumberedTitle: "重新生成第 {number} 集的大纲，再试一次？",
      episodeTitle: "重新生成这一集的大纲，再试一次？",
      episodeDescription: "重写这一集的大纲，使其与前后几集衔接（不会改动这一集的剧本）。",
    },
    credit: {
      // PO-REVIEW: 「未扣积分」标签（失败的尝试：已退还或从未扣除），三款工具统一。
      notCharged: "未扣积分",
      // PO-REVIEW: 失败尝试不收费，如有扣除的积分均已退还。
      notChargedDescription: "这次尝试不收费，如有扣除的积分，均已退还。",
      // PO-REVIEW: "Refund pending" 译作「退还处理中」，三款工具统一。
      refundPending: "退还处理中",
      // PO-REVIEW: 待退还积分及自动重试的说法。
      refundPendingDescription: "这次尝试的 {amount}正在退还，系统会自动重试。",
      // PO-REVIEW: 进行中的生成已扣费、未完成会自动退还积分的说法。
      processingDescription: "已扣除 {amount}。如果生成没有完成，积分会自动退还。",
      // PO-REVIEW: 已扣费的说法。
      chargedDescription: "已扣除 {amount}。",
    },
  },

  actions: {
    generateStory: "生成故事",
    regenerateStory: "重新生成故事",
    generateOutline: "生成大纲",
    regenerateOutline: "重新生成大纲",
    regenerate: "重新生成",
    regenerateCharacter: "重新生成角色",
    // PO-REVIEW: "outline entry"（大纲中的一集）全文译作「单集大纲」，按钮上写「本集大纲」。
    regenerateOutlineEntry: "重新生成本集大纲",
    tryAgain: "重试",
  },

  // 意译的示例，而非逐字翻译。
  directionPlaceholders: {
    default: "例如：把矛盾再升级，让情敌更值得同情",
    storyRegenerate: "例如：基调更暗黑一些，把故事背景搬到上海",
    storyGenerate: "例如：走现实路线，不要超自然反转",
    outlineGenerate: "例如：第 3 集就揭开第一个大秘密",
    outlineRegenerate: "例如：节奏再快一点，第 1 集就谈妥契约婚姻",
    character: "例如：让 TA 更值得同情，并藏着一个与主角有关的秘密",
    episode: "例如：结尾的悬念再狠一点",
  },

  brief: {
    errors: {
      title: "请给故事起一个暂定标题。",
      premiseShort: "请用至少 {min} 字描述你的创意。",
      premiseLong: "核心设定请控制在 {max} 字以内。",
    },
    currentProject: "当前项目",
    currentInspiration: "当前灵感来源",
  },

  fields: {
    withOptional: "{label}<o>（选填）</o>",
    notSpecified: "未指定",
    idea: "创意",
    titleLabel: "暂定标题",
    titlePlaceholder: "例如：契约新娘",
    premiseLabel: "核心设定",
    premiseHint: "用自己的话写下创意：主角是谁、想要什么、被什么阻挡。至少 {min} 字。",
    premisePlaceholder: "例如：落魄的小提琴手和冷漠的豪门继承人签下一年契约婚姻，却发现正是他的家族毁了她的家…",
    style: "风格",
    genre: "题材",
    platform: "平台",
    tone: "基调",
    tonePlaceholder: "例如：紧张、苦中带甜",
    audience: "目标观众",
    audiencePlaceholder: "例如：25–40 岁、爱看情感反转的女性观众",
    // PO-REVIEW: "Format"（集数与每集时长）译作「篇幅」。
    format: "篇幅",
    episodes: "集数",
    episodeCountOption: "{count} 集",
    episodeLength: "每集时长",
    connections: "关联",
    project: "项目",
    noProject: "不关联项目",
    projectHint: "把这个故事归入你的某个项目。",
    noProjectsHint: "你还没有任何项目。<link>新建项目</link>，把作品集中管理；也可以不关联项目，直接继续。",
    inspiration: "灵感来源",
    noInspiration: "不使用灵感来源",
    inspirationHint: "借鉴你某份已完成拆解报告的钩子、节奏和结构，但绝不沿用它的人物或情节。",
    noAnalysesHint: "还没有已完成的拆解报告。<link>拆解一部短剧</link>，借鉴它的结构；也可以不用，直接继续。",
    premiseCounter: "{length} / {max} 字",
    premiseCounterOver: "{length} / {max} 字 · 超出 {count} 字",
    premiseCounterShort: "{length} / {max} 字 · 还差 {count} 字",
    premiseOverAnnouncement: "核心设定超出了字数上限。",
    premiseOkAnnouncement: "核心设定的长度已足够。",
  },

  newForm: {
    // PO-REVIEW: 重新提交不会重复创建或重复扣费的说法。
    connectionError:
      "无法确认故事是否已保存，可能是网络连接中断了。请重试：重新提交同一份创作简报，不会重复创建，也不会重复扣费。",
    unavailableTitle: "当前环境无法使用故事生成",
    // PO-REVIEW: 「不会扣除任何积分」（英文：Nothing will be charged）。
    unavailableBody: "当前环境没有配置 AI 服务，所以无法生成故事。你仍然可以先保存创作简报，以后再生成。不会扣除任何积分。",
    insufficientTitle: "积分不足，无法生成",
    // PO-REVIEW: 积分不足时的费用与余额说法。
    insufficientBody: "生成故事需要 {cost}，你目前有 {balance}。可以先保存创作简报，以后再到故事页面生成。<hint></hint>",
    // PO-REVIEW: 生成故事的费用说法。
    costGenerates: "生成故事需要 <b>{cost}</b>，包括概览、人物、世界观和整季故事弧。",
    // PO-REVIEW: 「保存创作简报免费」及生成故事的费用。
    costSaves: "保存创作简报免费。生成故事需要 <b>{cost}</b>。",
    costAndBalance: "<cost></cost><balance></balance>",
    balance: "你目前有 <b>{balance}</b>。",
    balanceUnavailable: "暂时无法显示余额。",
    // PO-REVIEW: 分集大纲的费用和失败自动退还积分的说法。
    outlineNote: "分集大纲需在故事页面单独生成：{count} 集需要 {cost}。生成失败会自动退还积分。",
    cancel: "取消",
    writing: "正在撰写故事…",
    saving: "正在保存…",
    // PO-REVIEW: 带费用的按钮（创建并立即生成、扣除积分）。
    createAndGenerate: "创建并生成 · {cost}",
    saveBrief: "保存创作简报",
    saveWithoutGenerating: "只保存创作简报，暂不生成",
    writingStatus: "正在撰写故事，通常不到一分钟。离开页面也不影响生成，完成后会出现在「故事」列表中。",
  },

  editBrief: {
    trigger: "编辑创作简报",
    title: "编辑创作简报",
    // PO-REVIEW: 「保存免费」的说法。
    description: "创作简报会用于下一次生成。保存免费，不会改动已经生成的内容。",
    connectionError: "无法确认修改是否已保存，可能是网络连接中断了。请重试。",
    saved: "创作简报已保存。",
    episodesChanged: "新的集数会在你下次生成或重新生成分集大纲时生效。",
    cancel: "取消",
    saving: "正在保存…",
    save: "保存创作简报",
  },

  briefCard: {
    heading: "你的创作简报",
    editable: "可编辑",
    // PO-REVIEW: 「编辑免费」的说法。
    description: "这是你提出的要求，会用于下一次生成，点击「编辑创作简报」即可修改。编辑免费，不会改动已经生成的内容。",
    workingTitle: "暂定标题",
    premise: "核心设定",
    genre: "题材",
    tone: "基调",
    audience: "目标观众",
    platform: "平台",
    format: "篇幅",
    formatValue: "{count} 集 · 每集{length}",
    project: "项目",
    inspiration: "灵感来源",
    inspirationLink: "<sr>拆解报告：</sr><title></title>",
    notSpecified: "未指定",
    none: "无",
  },

  dialog: {
    // PO-REVIEW: 重试同一请求不会重复扣费的说法。
    connectionError: "无法确认生成是否已开始，可能是网络连接中断了。请查看版本记录，或重试：重试同一个请求不会重复扣费。",
    fallbackError: "生成时出了点问题，请再试一次。",
    generated: "已生成。",
    generating: "生成中…",
    generatingContext: "生成中（{context}）…",
    withCost: "{label} · {cost}",
    withContextAndCost: "{label}（{context}）· {cost}",
    direction: "创作方向<o>（选填）</o>",
    directionHint: "说明想改哪里。生成时始终会参考你的创作简报。",
    directionCount: "{count} / {max} 字",
    // PO-REVIEW: 费用的说法。
    cost: "费用：<b>{cost}</b>",
    balanceUnavailable: "暂时无法显示余额",
    balance: "余额：<b>{balance}</b>",
    runningTitle: "生成中…通常不到一分钟。",
    // PO-REVIEW: 生成失败自动退还积分的说法。
    runningBody: "你可以关闭这个窗口，或离开页面稍后再回来，结果会出现在版本记录中。如果生成失败，积分会自动退还。",
    close: "关闭",
    cancel: "取消",
    elapsed: "已用时 {time}",
    insufficientTitle: "积分不足",
    // PO-REVIEW: 积分不足时的费用与余额说法。
    insufficientBody: "本次需要 {cost}，你目前有 {balance}。<hint></hint>",
  },

  processing: {
    title: "正在{label}…",
    slowTitle: "这次用时比平常长",
    description: "通常不到一分钟。页面会自动更新，你也可以先离开，稍后再回来。完成之前，这个故事的其他生成会暂停。",
    // PO-REVIEW: 未完成的生成标记为失败、自动退还积分、不会重复扣费的说法。
    slowDescription: "如果生成没有完成，会被标记为失败，积分会自动退还。不会重复扣费。",
    checking: "正在检查…",
    checkAgain: "重新检查",
  },

  failed: {
    title: "上一次生成没有完成",
    body: "{attempted}：{failure}{outcome}你的故事没有变化，可以再试一次。",
  },

  restore: {
    failed: "无法恢复这个版本，请再试一次。",
    restored: "第 {number} 版已设为当前版本。",
    restoring: "正在恢复…",
    makeCurrent: "设为当前版本",
  },

  history: {
    heading: "版本记录",
    // PO-REVIEW: 「免费」恢复较早版本的说法。
    description: "每次生成都会保留。打开较早的版本，即可把它重新设为当前版本（免费）。",
    empty: "还没有生成记录。",
    listLabel: "生成记录，最新的在前",
    limit: "仅显示最近 {count} 次生成。",
    version: "第 {number} 版",
    inProgress: "进行中",
    failedAttempt: "失败的尝试",
    current: "当前",
    viewing: "正在查看",
    generating: "生成中",
    failed: "失败",
    direction: "<sr>你的创作方向：</sr>“<direction></direction>”",
    view: "查看",
    viewLabel: "查看{name}",
  },

  scripts: {
    heading: "分集剧本",
    descriptions: {
      "no-outline":
        "这个版本的故事没有分集大纲，所以这些剧本没有列在大纲里。剧本都还在：打开即可阅读，也可以生成一份大纲继续写剧本。",
      "not-in-outline": "这些集不在当前大纲里，所以没有列在那里。它们的剧本都还在，打开即可阅读。",
      "read-only": "剧本属于整个故事，而不属于某一个版本，所以查看较早的版本时，剧本会列在这里。打开即可阅读。",
      unreadable: "故事的当前版本无法显示，但你的分集剧本都还在，打开即可阅读。",
    },
    episode: "第 {number} 集",
    episodeTitled: "第 {number} 集：{title}",
    // 这里的日期是带 UTC 的绝对时间，所以用「更新于」（工作台和项目里的相对时间用「{date}更新」）。
    updated: "更新于 <time>{date}</time>",
    writingScript: "剧本撰写中",
    script: "剧本",
  },

  content: {
    sections: {
      "story-overview": "概览",
      "story-characters": "人物",
      "story-world": "世界观",
      "story-arc": "整季故事弧",
      "story-episodes": "分集大纲",
    },
    heading: "生成的故事",
    aiGenerated: "AI 生成",
    readOnlyNote: "只读。想修改某一部分，请重新生成该部分。每次生成都会保留在版本记录中。",
    regenerateStoryTitle: "重新生成整个故事？",
    sectionsLabel: "故事各部分",
    overview: {
      logline: "一句话梗概",
      title: "标题",
      genre: "题材",
      tone: "基调",
      audience: "目标观众",
      premise: "核心设定",
      coreConflict: "核心冲突",
      centralQuestion: "中心戏剧问题",
    },
    characters: {
      description: "推动故事的人物，以及他们如何改变。",
      personality: "性格",
      motivation: "动机",
      goal: "目标",
      weakness: "恐惧 / 弱点",
      arc: "成长弧线",
      relationships: "人物关系",
      noRelationships: "没有关键人物关系。",
      regenerateTitle: "重新生成「{name}」？",
      regenerateDescription: "重写这个角色，使其与故事的其余部分保持一致。其他内容不变，当前版本会保留在版本记录中。",
    },
    world: {
      description: "故事发生在哪里，又受到哪些因素影响。",
      setting: "故事背景",
      socialEnvironment: "社会环境",
      context: "重要背景信息",
      rules: "这个世界的规则",
      noRules: "没有特殊规则。",
    },
    arc: {
      description: "整季的走向，从开场处境到最终结局。",
      beginning: "开端",
      turningPoints: "主要转折点",
      escalation: "冲突升级",
      midpoint: "中点",
      majorReversal: "重大反转",
      climax: "高潮",
      resolution: "结局",
      unresolvedThreads: "未收尾的线索",
      noUnresolvedThreads: "这一季的线索都已收尾。",
    },
    episodes: {
      keptScripts: {
        // 中文只用 other（含 1 份），所以不用「都」。
        one: "你的分集剧本仍保留着，列在下方「分集剧本」中。",
        other: "你的 {count} 份分集剧本仍保留着，列在下方「分集剧本」中。",
      },
      emptyTitle: "还没有分集大纲",
      // PO-REVIEW: 每集剧本的费用说法。
      emptyEditable: "根据这个故事规划 {count} 集，每集包含钩子、冲突、关键事件、揭示和悬念。然后根据大纲逐集写剧本（每集 {scriptCost}）。",
      emptyReadOnly: "这个版本没有分集大纲。",
      generateTitle: "生成分集大纲",
      // PO-REVIEW: 每集剧本的费用说法；"beats" 译作「剧情节拍」。
      descriptionEditable: "共 {count} 集。可以在这里逐集写剧本（每集 {scriptCost}）；展开一集即可查看它的剧情节拍。",
      descriptionReadOnly: "共 {count} 集。展开一集即可查看它的剧情节拍。",
      regenerateTitle: "重新生成分集大纲？",
      mismatch: "你的创作简报现在要求 {asked} 集，而这份大纲有 {count} 集。重新生成大纲即可保持一致。",
      listLabel: "分集",
    },
    episode: {
      title: "<sr>第 {number} 集：</sr><title></title>",
      writingScript: "剧本撰写中",
      script: "剧本",
      hook: "钩子",
      conflict: "冲突",
      turningPoint: "转折点",
      reveal: "揭示",
      emotionalObjective: "情绪目标",
      cliffhanger: "悬念",
      majorEvents: "主要事件",
      noMajorEvents: "没有列出主要事件。",
      regenerateNote: "只重写这一集的大纲，不会改动这一集的剧本。",
      regenerateTitle: "重新生成第 {number} 集的大纲？",
      regenerateDescription:
        "重写这一集的大纲（摘要、事件和剧情节拍），使其与前后几集衔接。不会改动它的剧本。其他各集保持不变，当前版本会保留在版本记录中。",
      regenerateContext: "第 {number} 集",
      writing: "撰写中…",
      openScript: "打开剧本",
      writeScript: "写剧本",
      forEpisode: "<sr>（第 {number} 集）</sr>",
    },
  },

  list: {
    label: "故事列表，最新的在前",
    loadMoreFailed: "无法加载更多故事，请重试。",
    noMore: "没有更多故事了。",
    loadedMore: { one: "又加载了 {count} 个故事。", other: "又加载了 {count} 个故事。" },
    loading: "加载中…",
    loadMore: "加载更多",
    everything: "已全部显示。",
    noProject: "未关联项目",
    episodes: { one: "{count} 集", other: "{count} 集" },
    // 这里的日期是带 UTC 的绝对时间，所以用「更新于」（工作台和项目里的相对时间用「{date}更新」）。
    updated: "更新于 <time>{date}</time>",
  },

  listPage: {
    title: "故事",
    // PO-REVIEW: 每集剧本的费用说法。
    description:
      "把一个创意变成结构完整的系列短剧：概览、人物、世界观、整季故事弧和分集大纲。分集剧本根据故事的大纲来写：打开一个故事，选择一集即可（每集 {scriptCost}）。",
    newStory: "新建故事",
    loadFailed: "无法加载你的故事，请刷新页面重试。",
    emptyTitle: "还没有故事",
    // PO-REVIEW: 每集剧本的费用说法。
    emptyDescription:
      "从一个核心设定（或你的一份拆解报告）开始，生成一个可以逐部分打磨的故事。然后规划分集大纲，再根据大纲逐集写剧本（每集 {scriptCost}）。",
    listHeading: "你的故事",
  },

  newPage: {
    title: "新建故事",
    description: "描述你的创意和想要的讲述方式。之后可以随时编辑创作简报，并重新生成任何部分。",
    briefHeading: "你的创作简报",
    briefDescription: "只有标题和核心设定是必填项。这里填写的所有内容之后都可以修改。",
    inspiration: "以「<title></title>」为灵感：故事只借鉴它的结构和节奏，不沿用它的人物或情节。",
    youGetHeading: "你会得到",
    youGet: {
      overview: { title: "概览", description: "一句话梗概、核心设定、核心冲突和中心戏剧问题。" },
      characters: { title: "人物", description: "角色定位、动机、目标、恐惧、人物关系和成长弧线。" },
      world: { title: "世界观", description: "故事背景、社会环境，以及重要的规则。" },
      arc: { title: "整季故事弧", description: "转折点、中点、反转、高潮，以及留待后续的线索。" },
    },
    // PO-REVIEW: 大纲、剧本、单个角色和单集大纲的费用说法。
    thenFromStory:
      "之后在故事页面中，还可以：生成逐集的分集大纲（每 {outlineEpisodes} 集 {outlineCost}）、根据大纲逐集写剧本（每集 {scriptCost}），以及单独重新生成某个角色（{characterCost}）或某一集的大纲（{entryCost}）。",
    // PO-REVIEW: 生成失败自动退还积分的说法。
    aiDraft: "生成的故事是 AI 草稿，供你继续打磨。如果生成失败，积分会自动退还。",
  },

  storyPage: {
    notFoundTitle: "找不到这个故事",
    // PO-REVIEW: 「不会扣除任何积分」（英文：Nothing will be charged）。
    unavailableReason: "当前环境没有配置 AI 服务，无法使用故事生成。不会扣除任何积分。",
    runningReason: "这个故事已有一项生成正在进行。请等它完成后再试。",
    announcement: {
      processing: "正在生成。",
      failed: "上一次生成没有完成。",
      current: "当前版本为第 {number} 版。",
      draft: "草稿，还没有生成任何内容。",
    },
    project: "项目：<link></link>",
    // 这里的日期是带 UTC 的绝对时间，所以用「更新于」（工作台和项目里的相对时间用「{date}更新」）。
    updated: "更新于 <time>{date}</time>",
    versionMissing: "这个版本无法查看，可能没有完成。现在显示的是当前版本。",
    viewing: "你正在查看第 {number} 版",
    viewingWithCurrent: "你正在查看第 {number} 版（当前版本为第 {current} 版）",
    // PO-REVIEW: 「免费」设为当前版本、不会删除任何内容的说法。
    viewingBody: "此版本为只读。把它设为当前版本，就能在此基础上继续修改，免费且不会删除任何内容。",
    backToCurrent: "返回当前版本",
    unavailableTitle: "当前环境无法生成故事",
    // PO-REVIEW: 「不会扣除任何积分」（英文：Nothing will be charged）。
    unavailableBody: "当前环境没有配置 AI 服务，所以无法生成任何内容。你仍然可以编辑创作简报、浏览各个版本。不会扣除任何积分。",
    metaCurrent: "第 {number} 版 · 当前版本",
    metaReadOnly: "第 {number} 版（只读）",
    unreadableTitle: "这个版本无法显示",
    unreadableBody: "当前应用版本无法读取它的保存格式。你的其他版本不受影响。",
    draftTitle: "还没有生成内容",
    // PO-REVIEW: 生成故事和每集剧本的费用说法。
    draftBody:
      "创作简报已保存。生成故事即可得到概览、人物、世界观和整季故事弧（{cost}）；下一步是分集大纲，每集剧本都根据大纲中对应的一集来写（每集 {scriptCost}）。",
    generateTitle: "生成故事",
  },

  notFound: {
    title: "找不到这个故事",
    description: "它可能已被删除，或者你没有访问权限。",
    back: "返回故事列表",
  },
};
