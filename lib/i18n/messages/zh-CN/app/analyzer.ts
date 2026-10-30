import type { AppMessages } from "@/lib/i18n/messages/en/app";

/**
 * 中文文案：`app.analyzer`（与 en/app/analyzer.ts 键名一致）。拆解报告正文、标题和原文是数据，按存储内容显示。
 * 用词与公开站点（tools.ts）一致：人物、成长弧线、留存机制、揭示、情绪推进、可复用套路、薄弱之处、身份反转。
 */
export const analyzer: AppMessages["analyzer"] = {
  statuses: {
    processing: "拆解中",
    completed: "已完成",
    failed: "失败",
  },
  commercialElements: {
    high_concept: "高概念设定",
    emotional_trigger: "情绪触发点",
    // PO-REVIEW: "Wish fulfillment" 译作「愿望满足」（备选「爽感代入」），请确认短剧创作者的习惯说法。
    wish_fulfillment: "愿望满足",
    revenge: "复仇 / 打脸",
    romance_tension: "感情拉扯",
    // PO-REVIEW: "Status reversal" 译作「身份反转」，与公开工具页一致（备选「地位反转」）。
    status_reversal: "身份反转",
    secret: "秘密",
    misunderstanding: "误会",
    family_conflict: "家庭冲突",
    cliffhanger_potential: "悬念潜力",
  },
  emotions: {
    curiosity: "好奇",
    surprise: "惊讶",
    anger: "愤怒",
    sympathy: "同情",
    anticipation: "期待",
    // PO-REVIEW: "Satisfaction" 译作短剧常用的「爽感」，而非字面的「满足」。
    satisfaction: "爽感",
    tension: "紧张",
    fear: "恐惧",
    joy: "喜悦",
    sadness: "悲伤",
    relief: "释然",
  },
  creditOutcome: {
    // PO-REVIEW: 失败的拆解「未扣积分」（英文 "Not charged"），三款工具统一。
    notChargedLabel: "未扣积分",
    // PO-REVIEW: 不收费 + 如有扣除的积分均已退还，与英文一致，没有增加承诺。
    notChargedDescription: "这次拆解不收费，如有扣除的积分，均已退还。",
    // PO-REVIEW: "Refund pending" 译作「退还处理中」，三款工具统一。
    refundPendingLabel: "退还处理中",
    // PO-REVIEW: 退还待处理、系统自动重试。
    refundPendingDescription: "这次拆解的 {amount}正在退还，系统会自动重试。",
    // PO-REVIEW: 已扣除；拆解未完成时自动退还。
    processingDescription: "已扣除 {amount}。如果拆解未能完成，积分会自动退还。",
    // PO-REVIEW: 已扣除的积分。
    chargedDescription: "已扣除 {amount}。",
  },

  page: {
    title: "剧集拆解",
    heading: "剧集拆解",
    description: "粘贴一部短剧的文本，看看它怎样抓住观众、结构如何搭建，以及观众为什么会一直看下去。",
    newTitle: "新建拆解",
    newDescription: "粘贴剧本、台词转写稿或剧情梗概。拆解报告会保存到你的历史记录中。",
    retryNotice: "已恢复上次拆解失败时提交的文本。检查后再试一次。",
    // PO-REVIEW: 重新拆解是一次新的拆解，需要 {cost}；之前的报告保留。
    rerunNotice: "已复制「{title}」的信息和文本。重新拆解会生成一份新的拆解报告，需要 {cost}；原来的报告仍保留在历史记录中。",
    coversHeading: "你会得到",
    covers: {
      hook: { title: "钩子与核心设定", description: "开头几秒靠什么抓住注意力，为什么有效。" },
      structure: { title: "故事结构", description: "从铺垫到悬念，按时间线排列，并标出缺失的节拍。" },
      characters: { title: "人物", description: "角色定位、目标、动机、冲突和成长弧线。" },
      retention: { title: "观众留存", description: "好奇点、揭示、反转和集尾钩子。" },
      pacing: { title: "节奏与情绪", description: "哪里加速、哪里拖沓，以及它想调动的情绪。" },
      // PO-REVIEW: "patterns" 译作「套路」，与公开工具页一致（备选「写法」）。
      patterns: { title: "可复用套路", description: "把观察提炼成可以直接拿来写的套路。" },
    },
    // PO-REVIEW: 不保证作品表现；拆解失败时积分自动退还。
    coversNote: "拆解报告是 AI 的解读，不保证作品的表现。如果拆解失败，积分会自动退还。",
    historyTitle: "历史记录",
    historyDescription: "你之前的拆解报告，最新的在前。",
    historyLoadFailed: "无法加载你的拆解报告，请刷新页面重试。",
  },

  detail: {
    statusAnnouncements: {
      processing: "拆解进行中。",
      completed: "拆解已完成。",
      failed: "拆解失败。",
    },
    writeStory: "以此为灵感写故事",
    // PO-REVIEW: 按钮上的费用，重新拆解是一次新的拆解，另行扣费。
    runAgain: "重新拆解 · {cost}",
    runAgainNew: "（新的一次拆解）",
    newAnalysis: "新建拆解",
    // PO-REVIEW: "interpretations, not guarantees" 译作「仅为解读，不作保证」。
    aiNote: "AI 拆解：仅为解读，不作保证。",
    unreadableTitle: "这份拆解报告无法显示",
    unreadableDescription: "当前应用版本无法读取它的保存格式。你的其他拆解报告不受影响。",
    asideLabel: "拆解详情",
    contentsHeading: "本页内容",
    failedTitle: "这次拆解未能完成",
    tryAgain: "重试",
    details: {
      title: "详情",
      created: "创建时间",
      source: "原文类型",
      genre: "题材",
      genreNone: "未指定",
      project: "项目",
      projectNone: "无",
      credits: "积分",
    },
  },

  notFound: {
    title: "找不到这份拆解报告",
    description: "它可能已被删除，或者你没有访问权限。",
    back: "返回剧集拆解",
  },

  report: {
    sections: {
      overview: "概览",
      structure: "故事结构",
      characters: "人物",
      retention: "观众留存",
      pacing: "节奏",
      commercial: "商业元素",
      emotionalBeats: "情绪节拍",
      patterns: "套路与薄弱之处",
      limitations: "关于这份拆解报告",
    },
    noneIdentified: "未识别到相关内容。",
    overview: {
      title: "标题",
      genre: "题材",
      premise: "核心设定",
      targetAudience: "目标观众",
      summary: "内容摘要",
    },
    structure: {
      description: "按顺序列出故事的节拍，原文没有写到的节拍会标注出来。",
      notPresent: "原文中没有这一节拍",
      steps: {
        openingHook: "开场钩子",
        setup: "铺垫",
        incitingIncident: "激励事件",
        centralConflict: "核心冲突",
        escalation: "冲突升级",
        midpoint: "中点",
        majorReversal: "重大反转",
        climax: "高潮",
        ending: "结局",
        cliffhanger: "悬念",
      },
    },
    characters: {
      description: "推动故事发展的人物。",
      goal: "目标",
      motivation: "动机",
      conflict: "冲突",
      relationships: "人物关系",
      arc: "成长弧线",
    },
    retention: {
      description: "观众为什么可能继续看下去。",
      openingMechanism: "开场留存机制",
      lists: {
        curiosityGaps: "好奇点",
        emotionalPeaks: "情绪高点",
        conflictEscalation: "冲突升级",
        reveals: "揭示",
        reversals: "反转",
        cliffhangers: "悬念",
        episodeEndingHooks: "集尾钩子",
      },
    },
    pacing: {
      description: "故事在哪里加速，又在哪里放缓。",
      // PO-REVIEW: R-15 第二阶段起「场景」专指 location，scene 用「场 / 场次」：原「场景密度」改为「场次密度」。
      sceneDensity: "场次密度",
      informationDensity: "信息密度",
      conflictFrequency: "冲突频率",
      emotionalProgression: "情绪推进",
      slowSections: "节奏拖沓的段落",
      weakSections: "可能薄弱的段落",
    },
    commercial: {
      description: "这个故事似乎用到的短剧特征。",
      none: "未识别到明显的短剧商业元素。",
    },
    emotionalBeats: {
      description: "按故事顺序排列的关键时刻，以及每个时刻可能想调动的情绪。",
      none: "未识别到明显的情绪节拍。",
    },
    patterns: {
      description: "从观察中提炼出的可复用套路，以及可能拖累故事的地方。",
      reusable: "可复用套路",
      weaknesses: "薄弱之处",
    },
    limitations: {
      // PO-REVIEW: 「不代表对表现的预测」与英文一致（不作保证）。
      disclaimer: "这是 AI 对你所提供文本的解读，可能会遗漏上下文，也不代表对这部短剧表现的预测。",
    },
  },

  sourceText: {
    summary: "原文<meta>（{kind}，{count} 字）</meta>",
    region: "原文",
  },

  processing: {
    title: "还在拆解中",
    description: "通常不到一分钟就能完成。页面会自动更新，你也可以先离开，稍后从历史记录回来查看。",
    slowTitle: "这次用时比平常长",
    // PO-REVIEW: 未完成 → 标记失败并自动退还积分；不会重复扣费。
    slowDescription: "如果拆解未能完成，会被标记为失败，积分会自动退还。不会重复扣费。",
    checking: "正在检查…",
    checkAgain: "重新检查",
  },

  history: {
    loadFailed: "无法加载更多拆解报告，请重试。",
    noMore: "没有更多拆解报告了。",
    loaded: { one: "又加载了 {count} 份拆解报告。", other: "又加载了 {count} 份拆解报告。" },
    emptyTitle: "还没有拆解报告",
    emptyDescription: "你做过的拆解会显示在这里，随时可以回来查看。",
    listLabel: "拆解报告列表，最新的在前",
    loading: "加载中…",
    loadMore: "加载更多",
    end: "已全部显示。",
    noProject: "未关联项目",
  },

  form: {
    looksAtTitle: "拆解会关注这些方面",
    looksAt: {
      hook: "开场钩子，以及它为什么能抓住观众",
      structure: "故事结构，从铺垫到悬念",
      characters: "人物、目标和人物关系",
      retention: "留存机制：好奇点、揭示、反转",
      pacing: "节奏和情绪节拍",
      commercial: "短剧商业元素和可复用套路",
    },
    elapsed: "已用时 {time}",
    // PO-REVIEW: 重新提交相同文本不会重复扣费（与英文一致）。
    connectionError: "无法确认拆解是否已提交，可能是网络连接中断了。请重试：重新提交相同的文本不会重复扣费。",
    titleRequired: "请为这部短剧填写标题。",
    sourceTooShort: "请至少粘贴 {min} 字，才有足够的故事内容可以拆解。",
    sourceTooLong: "文本请控制在 {max} 字以内。",
    unavailableTitle: "当前环境无法使用剧集拆解",
    // PO-REVIEW: "Nothing will be charged" 译作「不会扣除任何积分」。
    unavailableDescription: "当前环境没有配置 AI 服务，无法运行拆解。不会扣除任何积分。",
    legend: "短剧信息",
    titleLabel: "标题",
    titlePlaceholder: "例如：雨夜成婚，第 1–3 集",
    sourceKindLabel: "你要粘贴的是什么？",
    genreLabel: "题材<optional>（选填）</optional>",
    genreNone: "未指定",
    projectLabel: "项目<optional>（选填）</optional>",
    projectNone: "不关联项目",
    projectHint: "把这份拆解报告归入你的某个项目。",
    noProjectsHint: "你还没有任何项目。<link>新建项目</link>，把拆解报告集中管理；也可以不关联项目，直接拆解。",
    sourceLabel: "剧本、台词转写稿或故事",
    sourceHint: "粘贴一集或多集的文本、台词转写稿或剧情梗概，至少 {min} 字，最多 {max} 字。不支持视频链接。",
    sourcePlaceholder: "在这里粘贴你的短剧剧本、台词转写稿或故事…",
    counter: "{length} / {max} 字",
    counterOver: "{length} / {max} 字 · 超出 {over} 字",
    counterShort: "{length} / {max} 字 · 还差 {needed} 字",
    overLimit: "文本超出了字数上限。",
    longEnough: "文本长度已足够拆解。",
    notEnoughTitle: "积分不足",
    // PO-REVIEW: 拆解费用与当前余额（{balance} 是纯数字，中文在后面补上「积分」）。
    notEnoughLead: "一次拆解需要 {cost}，你目前有 {balance} 积分。<hint></hint>",
    // PO-REVIEW: 费用显示。
    cost: "费用：<amount>{amount}</amount>",
    balance: "余额：<amount>{amount}</amount>",
    balanceUnavailable: "暂时无法显示余额",
    // PO-REVIEW: 提交按钮上的费用。
    submit: "开始拆解 · {cost}",
    analyzing: "拆解中…",
    pendingStatus: "正在拆解，通常不到一分钟。请不要关闭此标签页。",
  },
};
