import type { Messages } from "@/lib/i18n/messages/en";

/** 公开站点文案。 */
export const marketing: Messages["marketing"] = {
  shell: {
    skipToContent: "跳到主要内容",
  },
  seo: {
    // PO-REVIEW: 中文标题分隔符用全角竖线（英文用 " · "）。
    titleTemplate: "{title}｜{brand}",
    homeTitle: "{brand}｜{tagline}",
    breadcrumbs: { home: "首页", tools: "工具" },
    toolAppName: "{brand}{tool}",
  },
};
