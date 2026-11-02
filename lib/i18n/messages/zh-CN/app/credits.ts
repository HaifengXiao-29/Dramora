import type { AppMessages } from "@/lib/i18n/messages/en/app";

/** 中文文案：`app.credits`（与 en/app/credits.ts 键名一致）。 */
export const credits: AppMessages["credits"] = {
  page: {
    title: "积分",
    description: "你的积分余额和每一笔变动。",
    unavailableTitle: "积分暂不可用",
    balance: "当前余额",
    available: "可用",
    // PO-REVIEW: 退还积分的承诺（Failed runs are refunded automatically）——失败的任务会自动退还积分（与公开站点「如果某次任务失败，积分会自动退还」一致）。
    balanceFooter: "{costs}失败的任务会自动退还积分。",
    received: "累计获得",
    // PO-REVIEW: 套餐积分额度的说法（例如「创作者版套餐：每月 1,000 积分。」）。
    planAllowance: "{plan}套餐：{allowance}。<link>查看套餐</link>",
    viewPlans: "查看套餐",
    historyTitle: "积分记录",
    historyDescription: "每一笔积分的增加和使用，最新的在前。",
    historyFailed: "无法加载你的积分记录，请刷新页面重试。",
  },
  history: {
    emptyTitle: "还没有积分变动",
    emptyDescription: "获得和使用积分后，记录会显示在这里。",
    caption: "积分记录，最新的在前",
    columns: { date: "日期", activity: "事项", amount: "变动", balance: "余额" },
    loading: "加载中…",
    loadMore: "加载更多",
    end: "已显示全部记录。",
    loadMoreFailed: "无法加载更多记录，请重试。",
    // PO-REVIEW: 账本条目类型的名称（注册赠送积分、购买积分、套餐积分、退还积分、积分发放、积分调整）；「注册赠送积分」与公开站点示例（samples.ledger.initial_grant）一致。
    types: {
      initial_grant: "注册赠送积分",
      purchase: "购买积分",
      subscription_grant: "套餐积分",
      generation: "AI 生成",
      refund: "退还积分",
      admin_grant: "积分发放",
      adjustment: "积分调整",
    },
    // PO-REVIEW: 中文账本条目说明（PO 决定 4：按条目类型和存储的说明选择译文，匹配不到时显示原文），尤其是套餐积分和退还积分的说法。
    entries: {
      welcome: "注册赠送积分",
      // PO-REVIEW: 每月套餐积分（例如「创作者版套餐每月积分」）。
      monthly: "{plan}套餐每月积分",
      // PO-REVIEW: 升级后按比例发放的本周期额外积分。
      upgrade: "升级到{plan}：本周期额外积分",
      analysis: "剧集拆解",
      story: "故事生成",
      outline: "分集大纲",
      character: "重新生成角色",
      outlineEntry: "重新生成单集大纲",
      episodeScript: "分集剧本",
      scene: "重新生成场次",
      dialogue: "重新生成对白",
      characterReference: "角色参考图",
      locationReference: "场景参考图",
      keyframe: "镜头关键帧",
      videoClip: "视频片段",
      // PO-REVIEW: AI 为故事圣经里的全部角色起草造型（外貌、默认服装、固定特征）。
      castLooks: "AI 起草全员造型",
      // PO-REVIEW: AI 为一个角色重新起草造型。
      characterLook: "AI 重新起草角色造型",
      // PO-REVIEW: AI 提取故事的场景（合并剧本里的地点、为新场景写描述、把每场戏归入一个场景）。
      locations: "AI 提取场景",
      // PO-REVIEW: 退还积分的原因（显示在「退还积分」下方，故不再重复「退还积分」）：剧集拆解未完成。
      analysisRefund: "剧集拆解未完成",
      // PO-REVIEW: 退还积分的原因：故事生成未完成（也用于分集大纲和重新生成）。
      storyRefund: "故事生成未完成",
      // PO-REVIEW: 退还积分的原因：分集剧本未完成（也用于重新生成场次和对白）。
      episodeRefund: "分集剧本未完成",
      // PO-REVIEW: 退还积分的原因：媒体生成失败；「媒体」一词是否合适（角色参考图、关键帧和视频片段）。
      mediaRefund: "媒体生成失败",
      // PO-REVIEW: 退还积分的原因：AI 起草造型或提取场景未完成（全员造型、单个角色的重新起草和提取场景共用这一条退款说明）。
      lookRefund: "AI 起草造型或提取场景未完成",
    },
  },
  amount: {
    added: { one: "增加 {count} 积分", other: "增加 {count} 积分" },
    used: { one: "使用 {count} 积分", other: "使用 {count} 积分" },
  },
  topUp: {
    // PO-REVIEW: 通过套餐获得积分的说法（Add credits with a plan to continue）。
    upgrade: "订阅套餐获取更多积分，即可继续使用——<link>查看套餐</link>。",
    // PO-REVIEW: 更换套餐前须先处理订阅（Your subscription needs attention before you can change plans）。也用于已安排取消、已暂停或套餐无法识别的订阅，所以不说「有问题」。
    manage: "更换套餐前，需要先处理你的订阅——<link>前往「账单与套餐」</link>。",
    // PO-REVIEW: 最高套餐下次发放积分的日期和数量。
    renewalOn: "你已是最高套餐（{plan}），下一笔 {count} 积分将于 {date} 到账。",
    // PO-REVIEW: 最高套餐下次续订时发放积分。
    renewalNext: "你已是最高套餐（{plan}），下一笔 {count} 积分将在下次续订时到账。",
    // PO-REVIEW: 暂时无法获得更多积分，已保存的作品不受影响。
    unavailable: "暂时无法获得更多积分；你已保存的作品仍可正常使用。",
  },
};
