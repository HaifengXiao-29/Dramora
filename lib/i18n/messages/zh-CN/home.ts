import type { Messages } from "@/lib/i18n/messages/en";

/** 中文文案：`home` 命名空间（与英文键名一致）：首页的开场、制作流程、适用人群和结尾卡片，以及营销组件自带的文字。 */
export const home: Messages["home"] = {
  hero: {
    // PO-REVIEW: 剧本转场标记 "FADE IN:" 译作「淡入：」（装饰文字，读屏软件不读）。
    fadeIn: "淡入：",
    srSeparator: "：",
    lead: "专为创作者、编剧、制片人和工作室打造：从拆解、故事、分集大纲，到逐场剧本和拍摄分解，一个创意一路推进到底。",
    seeHowItWorks: "了解工作流程",
    // PO-REVIEW: 计费说法——注册即得积分、无需绑定银行卡（原文 No card required；全站统一为「银行卡」），须与英文完全一致。
    signupMicrocopy: "{plan} · 注册即得 {credits} 积分 · 无需绑定银行卡",
    liveToday: "已上线：{tools}",
    inDevelopment: "开发中：{tools}",
  },
  stageRail: {
    label: "各环节上线状态",
  },
  pipeline: {
    slug: "工作流程",
    heading: "每个环节，都为下一步铺路。",
    lead: "大多数 AI 工具从一句提示词直接跳到一段视频。在这里，结构会一路传下去：拆解报告为你的故事提供参考，故事的分集大纲驱动每一集的剧本，每份剧本再拆成场次，进入拍摄制作。",
    youBring: "你提供",
    youGet: "你得到",
    footnote: "结构才是真正的资产。每个环节背后的模型可能会换，而你搭建的钩子、故事弧和剧集会一直延续下去。",
  },
  audiences: {
    slug: "适合谁",
    heading: "为做系列剧的人打造。",
    roles: {
      creators: {
        role: "短视频创作者",
        description: "你在竖屏平台连载短剧，每一集结尾都得给观众一个看下一集的理由。",
      },
      producers: {
        role: "短剧制片人",
        description: "你要规划整季内容，希望开拍前就把结构定下来。",
      },
      writers: {
        role: "编剧",
        description: "你想弄明白一部短剧为什么抓人，再把这些方法用到自己的创意上。",
      },
      studios: {
        role: "工作室与内容团队",
        // PO-REVIEW: 账号与席位说明——目前仅限个人账号，不支持共享工作区或团队席位。
        description: "你同时推进好几部剧，希望每部剧各有一个项目。目前账号仅限个人使用，暂不支持共享工作区或团队席位。",
      },
    },
    // PO-REVIEW: 「剧本之外」对应 "Not in the script"（产品不包含的内容），保留双关。
    notInScriptLabel: "剧本之外",
    // PO-REVIEW: 保证类说法——目前不提供成片视频、AI 配音和自动发布，也没有工具能保证播放量。
    notInScript: "成片视频、AI 配音和自动发布目前都不在{product}的功能范围内，也没有任何工具能保证播放量。",
  },
  endCard: {
    stage: "阶段 {number} · {name} · {status}——你在这里",
    // PO-REVIEW: 剧本转场标记 "CUT TO:" 译作「切至：」（装饰文字，读屏软件不读）。
    cutTo: "切至：",
    heading: "你的系列剧，从一个项目开始。",
    // PO-REVIEW: 计费说法——免费账号附带的注册积分，须与英文一致。
    lead: "免费创建账号，今天就开启你的第一个项目——账号附带 {credits} 积分。",
    haveAccount: "已有账号？",
  },
  frames: {
    designConcept: "设计概念稿",
  },
};
