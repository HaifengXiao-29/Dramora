import type { AppMessages } from "@/lib/i18n/messages/en/app";

/** 中文文案：`app.dashboard`（与 en/app/dashboard.ts 键名一致）。项目、拆解报告和故事的名称是数据，按存储内容显示。 */
export const dashboard: AppMessages["dashboard"] = {
  home: {
    welcome: "欢迎回来，{name}",
    welcomeNoName: "欢迎回来",
    description: "把你的下一个创意做成系列短剧。",
    overviewHeading: "概览",
    projects: {
      label: "项目",
      viewAll: "查看全部项目",
    },
    credits: {
      label: "积分",
      balance: "{balance} <muted>可用</muted>",
      unavailable: "暂不可用",
      // PO-REVIEW: 余额低于最便宜的一次新运行时的提示（「积分不足」），后面接 CreditTopUpHint。
      lowBalance: "积分不足，无法开始新的拆解、故事或分集剧本。<hint></hint>",
      viewUsage: "查看用量",
    },
    plan: {
      label: "套餐",
      unavailable: "暂不可用",
      unknown: "无法识别的套餐",
      viewPlans: "查看套餐",
    },
    quickActionsHeading: "快捷操作",
    actions: {
      project: { title: "创建项目", description: "开始一部新的短剧制作。" },
      analyze: { title: "拆解一部短剧", description: "拆解爆款短剧的钩子、反转和节奏。{cost}。" },
      story: { title: "创建故事", description: "把创意变成故事圣经和逐集的分集大纲。{cost}。" },
    },
    viewAll: "查看全部",
    updated: "<time>{date}</time>更新",
    recentProjects: {
      heading: "最近更新",
      emptyTitle: "还没有项目",
      emptyDescription: "创建你的第一个短剧项目，开始创作吧。",
      create: "创建项目",
    },
    recentAnalyses: {
      heading: "最近的拆解报告",
      loadFailed: "无法加载你的拆解报告，请刷新页面重试。",
      emptyTitle: "还没有拆解报告",
      emptyDescription: "粘贴剧本、台词转写稿或剧情梗概，看看它的钩子、结构和可能的留存机制。{cost}。",
      analyze: "拆解一部短剧",
    },
    recentStories: {
      heading: "最近的故事",
      loadFailed: "无法加载你的故事，请刷新页面重试。",
      emptyTitle: "还没有故事",
      emptyDescription: "写一份简短的创作简报，先得到故事圣经，再生成逐集的分集大纲。{cost}。",
      create: "创建故事",
      episodes: "{count} 集",
    },
  },

  costs: {
    // PO-REVIEW: 费用说明（每次拆解扣除的积分）。
    analysis: "每次拆解 {credits}",
    // PO-REVIEW: 费用说明（每个故事、每 N 集分集大纲扣除的积分）。
    story: "每个故事 {storyCredits}，每 {episodes} 集分集大纲 {outlineCost} 积分",
    // PO-REVIEW: 费用说明（每集分集剧本、重新生成一场扣除的积分）。
    episode: "每集分集剧本 {scriptCredits}，重新生成一场 {sceneCost} 积分",
    // PO-REVIEW: 各工具的费用汇总（creditCostsSentence），与英文的数字和范围一致。
    sentence: "拆解一次 {analysisCredits}，生成故事 {story} 积分，分集大纲每 {episodes} 集 {outline} 积分，分集剧本每集 {script} 积分。",
  },

  actionCard: {
    comingSoon: "即将推出",
  },

  onboarding: {
    steps: {
      project: {
        title: "创建项目",
        description: "一个项目对应一部系列短剧，集中存放你为它创作的所有内容。",
      },
      analyze: {
        title: "拆解一部短剧",
        description: "可选：拆解一部你欣赏的短剧，为自己的故事找灵感。",
      },
      story: {
        title: "生成故事",
        description: "把你的创意变成故事圣经：概览、人物、世界观和整季故事弧。",
      },
      outline: {
        title: "生成分集大纲",
        description: "逐集规划整季内容，每集都有自己的钩子和悬念。",
      },
      episode: {
        title: "编写分集剧本",
        description: "得到一份完整的剧本，包含场次、对白和拍摄分解。",
      },
    },
    actions: {
      viewProjects: "查看项目",
      createProject: "创建项目",
      viewAnalyses: "查看拆解报告",
      analyze: "拆解一部短剧",
      openStory: "打开故事",
      viewStories: "查看故事",
      generateStory: "生成你的故事",
      createStory: "创建故事",
      openOutline: "打开分集大纲",
      generateOutline: "生成分集大纲",
      createStoryFirst: "先创建故事",
      writeEpisode: "编写一集剧本",
      outlineFirst: "先生成分集大纲",
    },
  },

  guide: {
    heading: "快速上手",
    progress: "从创意到完整的分集剧本：共 {total} 步，已完成 {completed} 步。",
    stepDone: "<sr>（已完成）</sr>",
    stepNotDone: "<sr>（未完成）</sr>",
    // PO-REVIEW: 可跳过的步骤标为「可选」；术语表的「选填」用于表单字段，放在步骤上不自然。
    optional: "可选",
    nextStep: "下一步",
    // PO-REVIEW: 余额 + 费用汇总 + 「任务失败时自动退还积分」，与英文承诺一致；「积分记录」与公开站点一致。
    credits: "你现在有 <b>{balance} 积分</b>。{costs}如果某次任务失败，扣除的积分会自动退还。<link>积分记录</link>",
    // PO-REVIEW: 费用汇总 + 「任务失败时自动退还积分」，与英文承诺一致。
    creditsWithoutBalance: "{costs}如果某次任务失败，扣除的积分会自动退还。<link>积分记录</link>",
    hide: "隐藏<sr>入门指南</sr>",
    show: "显示入门指南",
    hidden: "已隐藏入门指南。",
    undo: "撤销",
  },
};
