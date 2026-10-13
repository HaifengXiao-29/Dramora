import type { ClientMessages } from "@/lib/i18n/messages/en/client";

/** 客户端组件使用的中文文案（与 en/client.ts 键名一致）。 */
export const zhCNClient: ClientMessages = {
  i18n: {
    languageNames: { en: "English", "zh-CN": "中文" },
    switcher: {
      label: "语言",
      // 中文界面里 {language} 总是 English，所以中间留一个空格。
      switchTo: "切换到 {language}",
      current: "{language}（当前）",
    },
    prompt: {
      label: "语言建议",
      question: "要切换到中文吗？",
      accept: "切换到中文",
      dismiss: "继续使用英文",
    },
    settings: {
      title: "语言",
      description: "菜单、按钮和提示信息所用的语言，在你登录的每台设备上都会生效。生成的故事和剧本，仍沿用你写作时使用的语言。",
      saved: "语言已保存。",
      failed: "语言切换失败，请重试。",
    },
  },
  site: {
    error: {
      title: "出错了",
      message: "请重试。如果问题依旧，请稍后再来。",
      reference: "错误编号：<ref>{digest}</ref>",
      retry: "重试",
      home: "返回首页",
    },
  },
};
