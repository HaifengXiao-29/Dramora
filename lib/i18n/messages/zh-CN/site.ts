import type { Messages } from "@/lib/i18n/messages/en";

/** 公开站点的导航链接（lib/config/navigation.ts 只导入这一个对象）。 */
export const siteNav: Messages["site"]["nav"] = {
  howItWorks: "工作流程",
  tools: "工具",
  pricing: "价格",
  faq: "常见问题",
  product: "产品",
  allTools: "全部工具",
  signIn: "登录",
  getStarted: "开始使用",
};

/** 中文文案：`site` 命名空间（与英文键名一致）——公开站点的导航、页眉、页脚、价格、常见问题和 404 页面。 */
export const site: Messages["site"] = {
  nav: siteNav,
  header: {
    navLabel: "主导航",
    menu: "菜单",
  },
  footer: {
    navLabel: "页脚导航",
    columns: { product: "产品", tools: "工具", account: "账号" },
    // PO-REVIEW: 页脚的剧本式结尾（装饰用，读屏软件不读）；也可用「（完）」或保留英文 FADE OUT.
    fadeOut: "淡出。",
    copyright: "© {year} {brand}",
    // PO-REVIEW: 付款说明（仅在付费套餐开放时显示）。
    payments: "付款由 Stripe 处理。",
  },
  pricing: {
    slug: "积分与套餐",
    // PO-REVIEW: 「每个套餐都能用全部工具，套餐之间只差积分」属于套餐说明，请确认。
    headline: { first: "每个套餐都能用全部工具。", second: "套餐之间只差积分。" },
    // PO-REVIEW: 哪些操作消耗积分，以及注册即得积分的说法。
    intro: "积分用于 AI 工具；创建和管理项目、编辑剧本都不消耗积分。每个账号注册即得 {credits} 积分。",
    // PO-REVIEW: 付费套餐与升级的说法。
    paidOpen: "付费套餐每月提供积分额度。可以先免费使用，需要更多积分时，随时在「账单与套餐」中升级。",
    // PO-REVIEW: 付费套餐尚未开放、价格为计划价格。
    paidClosed: "付费套餐暂未开放，下方价格为计划价格。",
    ratesHeading: {
      expected: "积分用途 · 预计费用",
      live: "积分用途",
      mixed: "积分用途 · 费用",
    },
    rates: {
      analyze: "拆解一部短剧",
      story: "生成一个故事",
      outline: "生成 {count} 集分集大纲",
      character: "重新生成单个角色",
      outlineEpisode: "重新生成大纲中的单集",
      script: "生成一集分集剧本",
      scene: "重新生成单场",
      dialogue: "重写单场的对白",
    },
    creditsUnit: "积分",
    // PO-REVIEW: 示例一季的积分合计（计费示例）。
    exampleSeason: "示例一季：1 个故事 + 1 份 10 集大纲 + 10 集分集剧本 = <total>{credits} 积分</total>。",
    // PO-REVIEW: 预计费用可能调整的说法。
    expectedMayChange: "预计费用可能会在各工具上线前调整。",
    noCreditTool: {
      first: "目前还没有工具消耗积分，{tool}将是第一个。",
      none: "目前还没有工具消耗积分。",
    },
    table: {
      caption: "套餐与积分",
      plan: "套餐",
      price: "价格",
      credits: "积分",
      availability: "开放状态",
    },
    availability: {
      available: "可用",
      // PO-REVIEW: 升级入口的说法（「账单与套餐」页面）。
      upgrade: "可在「账单与套餐」中升级",
      closed: "暂未开放",
    },
    footnote: {
      // PO-REVIEW: 计价货币、按月计费、套餐变更政策和 Stripe 付款的说法。
      open: "价格以美元（{currency}）计，按月计费。{policy}付款由 Stripe 处理。",
      // PO-REVIEW: 计划价格在付费套餐开放前可能调整的说法。
      closed: "价格以美元（{currency}）计。以上为计划中的月费，付费套餐开放前可能调整。",
    },
  },
  faq: {
    slug: "常见问题",
    heading: "实话实说。",
    lead: "产品现在能做什么，又有哪些事不会做。",
    toolRef: "{tool}",
    status: {
      live: { one: "{tools}已上线。", other: "{tools}已上线。" },
      liveToo: { one: "{tools}也已上线。", other: "{tools}也已上线。" },
      building: { one: "{tools}正在开发中。", other: "{tools}正在开发中。" },
      buildingThenPlanned: {
        one: {
          one: "{building}正在开发中，之后计划推出{planned}。",
          other: "{building}正在开发中，之后计划推出{planned}。",
        },
        other: {
          one: "{building}正在开发中，之后计划推出{planned}。",
          other: "{building}正在开发中，之后计划推出{planned}。",
        },
      },
      planned: { one: "{tools}已在计划中。", other: "{tools}已在计划中。" },
    },
    today: {
      question: "现在能用{brand}做什么？",
      // PO-REVIEW: Promises every credit added or spent appears in the credit history.
      projects: "为每部系列短剧建一个项目，填写简介、题材和状态；每一笔积分的增加和使用，都能在积分记录里查到。",
    },
    free: {
      question: "可以免费开始吗？",
      // PO-REVIEW: 免费版、注册即得积分和「无需绑定银行卡」的说法（原文 no card is required；全站统一为「银行卡」）。
      answer: "可以。每个账号都从{plan}开始，注册即得 {credits} 积分，无需绑定银行卡。",
      // PO-REVIEW: 付费套餐与随时升级的说法。
      open: "付费套餐每月提供积分额度，你可以随时在「账单与套餐」中升级。",
      // PO-REVIEW: 「无需付费」的说法。
      closed: "付费套餐暂未开放，所以不需要支付任何费用。",
    },
    credits: {
      question: "积分是怎么计算的？",
      // PO-REVIEW: 费用固定、开始前显示的说法。
      intro: "每个 AI 工具的积分费用都是固定的，开始前会先显示。",
      // PO-REVIEW: 分集大纲按组计费（每 {block} 集一组，不足一组按一组计）和重新生成的费用。
      storySame:
        "使用{tool}时，分集大纲按每 {block} 集一组计费，每组 {outline} 积分，不足一组按一组计；重新生成单个角色或单集需要 {regenerate} 积分。",
      // PO-REVIEW: 同上，角色与单集价格不同时的说法。
      storyDifferent:
        "使用{tool}时，分集大纲按每 {block} 集一组计费，每组 {outline} 积分，不足一组按一组计；重新生成单个角色需要 {character} 积分，单集需要 {episode} 积分。",
      // PO-REVIEW: 重写整集与生成同价、单场费用、自己编辑免费的说法。
      episode: "使用{tool}时，重写整集与写一集的费用相同，重新生成单场需要 {scene} 积分，自己编辑剧本免费。",
      // PO-REVIEW: 失败自动退还积分、项目不消耗积分、余额不会低于零的说法。
      refunds:
        "如果某次任务失败，积分会自动退还。项目不消耗积分。每一笔积分的增加和使用都会记在积分记录里，余额永远不会低于零。",
      noToolSpendsYet: "目前还没有工具消耗积分，{tool}将是第一个。",
    },
    storyEpisodes: {
      question: "{tool}会直接写出每一集吗？",
      answer:
        "它负责写分集大纲：每一集都有摘要、钩子、冲突、主要事件、情绪目标和悬念，你可以重新生成整份大纲，也可以只重新生成其中一集。完整的分集剧本和拍摄分解计划由{scenesTool}提供。",
    },
    viral: {
      question: "这能让我的短剧爆火吗？",
      // PO-REVIEW: 「不保证效果」的说法。
      answer:
        "没有任何工具能保证这一点。我们的目标是帮你理解故事结构（钩子、冲突、反转和悬念），并把它用到你自己的创意里。效果取决于你的内容和观众。",
    },
    video: {
      question: "能生成视频或配音吗？",
      answerLive:
        "不能。{brand}专注于故事创作，而不是视频：{tool}会写出分集剧本和拍摄分解（地点、人物、对白，以及画面与声音指示），交给你的剧组或其他工具使用，但不会生成视频、配音、图片或音乐。视频生成、AI 配音和自动发布都不属于本产品。",
      answerLater: "目前不能。{brand}专注于故事创作，而不是视频。{status}视频生成、AI 配音和自动发布都不属于本产品。",
    },
    analyzerLinks: {
      question: "剧集拆解能读取 TikTok 或 YouTube 链接吗？",
      answerLive:
        "不能。它只处理文本：粘贴剧本、台词转写稿或剧情梗概即可。它不会下载、抓取或观看视频，也没有接入 TikTok、YouTube Shorts 或 Instagram Reels，尽管这种竖屏连载的短剧形式正是为这些平台而生。",
      answerBuilding:
        "不能。它正按纯文本输入来开发：粘贴剧本、台词转写稿或剧情梗概即可。它不会下载、抓取或观看视频，也没有接入 TikTok、YouTube Shorts 或 Instagram Reels，尽管这种竖屏连载的短剧形式正是为这些平台而生。",
    },
    team: {
      question: "团队可以共用一个工作区吗？",
      answer: "目前不能。账号都是个人账号，每部系列剧各有自己的项目。",
    },
  },
  notFound: {
    title: "找不到页面",
    message: "你要找的页面不存在，或已经移走了。",
    home: "返回首页",
    otherHome: "前往中文首页",
  },
};
