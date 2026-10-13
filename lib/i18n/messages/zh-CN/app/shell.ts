import type { AppMessages } from "@/lib/i18n/messages/en/app";

/** 中文文案：`app.shell`（与 en/app/shell.ts 键名一致）。 */
export const shell: AppMessages["shell"] = {
  title: "工作台",
  skipToContent: "跳到主要内容",
  nav: {
    dashboard: "工作台",
    projects: "项目",
    analyzer: "剧集拆解",
    // PO-REVIEW: 侧边栏「Stories」栏目（故事列表和故事生成）用「故事」，与工具名「故事生成」区分
    stories: "故事",
    credits: "积分",
    billing: "账单与套餐",
    settings: "设置",
  },
  sidebar: {
    label: "主导航",
    soon: "即将推出",
    comingSoon: "（即将推出）",
  },
  header: {
    breadcrumb: "页面路径",
  },
  breadcrumbs: {
    // PO-REVIEW: Stripe 结账成功返回页（/billing/success）的面包屑，措辞是否合适
    checkoutComplete: "结账完成",
    // PO-REVIEW: 取消结账返回页（/billing/cancel）的面包屑，只表示没有完成结账
    checkoutCanceled: "已取消结账",
    story: "故事详情",
    episode: "第 {number} 集",
    newProject: "新建项目",
    projectDetails: "项目详情",
    analysis: "拆解报告",
    newStory: "新建故事",
    details: "详情",
  },
  mobileNav: {
    open: "打开导航",
    title: "导航",
    description: "主导航和账号菜单",
  },
  userMenu: {
    // 无障碍名称以可见的名字开头（WCAG 2.5.3）。
    label: "{name} 的账号菜单",
    fallbackName: "账号",
    // 没有名字时按钮显示「账号」，无障碍名称读作「账号菜单」。
    fallbackLabel: "{name}菜单",
  },
  loading: {
    page: "正在加载…",
    analysis: "正在加载拆解报告…",
    analyzer: "正在加载剧集拆解…",
    billing: "正在加载账单与套餐…",
    credits: "正在加载积分…",
    project: "正在加载项目…",
    projects: "正在加载项目列表…",
    settings: "正在加载设置…",
    episode: "正在加载分集…",
    story: "正在加载故事…",
    stories: "正在加载故事列表…",
  },
};
