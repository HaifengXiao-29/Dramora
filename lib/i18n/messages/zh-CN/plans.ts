import type { Messages } from "@/lib/i18n/messages/en";

/** 中文文案：`plans` 命名空间（与英文键名一致）。套餐名称见 docs/i18n-glossary.md；价格以美元显示。 */
export const plans: Messages["plans"] = {
  plan: {
    free: { name: "免费版", description: "先熟悉工作台，整理你的创意。" },
    creator: { name: "创作者版", description: "适合定期发布作品的个人创作者。" },
    // PO-REVIEW: 原文 For serious creators running several series，serious 译作「专业」。
    pro: { name: "专业版", description: "适合同时运营多部系列剧的专业创作者。" },
    studio: { name: "工作室版", description: "适合小型工作室和内容团队。" },
  },
  // PO-REVIEW: 价格格式（PO 决定：US$19 / 月）。
  price: "US${amount}",
  perMonth: "/ 月",
  allowance: {
    // PO-REVIEW: 每月积分额度的说法。
    month: "每月 {count} 积分",
    // PO-REVIEW: 注册赠送积分的说法。
    signup: "注册即得 {count} 积分",
  },
  // PO-REVIEW: 升级、降级和取消的计费政策（按比例补差价、额外积分、已有积分不会被收回），须与英文完全一致。
  policy:
    "升级立即生效：你支付按比例折算的差价，并在本计费周期的剩余时间里获得额外积分。降级和取消在本计费周期结束时生效，你已有的积分永远不会被收回。",
};
