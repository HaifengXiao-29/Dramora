import type { Messages } from "@/lib/i18n/messages/en";

/** 中文文案：`release` 命名空间（与英文键名一致）：制作流程各环节、上线状态和积分费用的说法。 */
export const release: Messages["release"] = {
  statusLabels: {
    live: "已上线",
    in_development: "开发中",
    planned: "计划中",
  },
  stages: {
    idea: {
      name: "创意",
      tool: "项目",
      title: "创建项目",
      bring: "标题、简介和题材。",
      get: "这部剧的专属项目，记录它的题材和状态。",
    },
    analyze: {
      name: "拆解",
      tool: "剧集拆解",
      costUnit: "每份拆解报告",
      title: "研究一部成功的短剧",
      // PO-REVIEW: "transcript" 译作「台词转写稿」，请确认创作者是否更习惯「字幕稿」。
      bring: "剧本、台词转写稿或剧情梗概，以文本形式粘贴。",
      get: "分析笔记：它的钩子、结构、人物、节奏，以及可能的留存机制。",
    },
    story: {
      name: "故事",
      tool: "故事生成",
      costUnit: "每个故事",
      title: "打磨你自己的创意",
      // PO-REVIEW: "premise" 译作「核心设定」，"logline" 译作「一句话梗概」（术语表未收录）。
      bring: "你的核心设定、题材、基调、目标观众和集数——也可以参考一份拆解报告。",
      get: "一份故事圣经：一句话梗概、核心设定、人物与人物关系、世界观和整季故事弧。",
    },
    episodes: {
      name: "分集",
      tool: "故事生成",
      costUnit: "每 {episodes} 集大纲",
      title: "规划整季",
      bring: "故事圣经。",
      get: "一份分集大纲，每一集都有钩子、冲突、主要事件和悬念。",
    },
    scenes: {
      name: "场次",
      tool: "分集编剧",
      costUnit: "每份分集剧本",
      title: "逐场写成剧本",
      bring: "故事分集大纲中的任意一集，以及一条创作方向（选填）。",
      get: "一份由多个短场次组成的剧本——动作、附表演提示的对白、画面与声音指示——结尾留下悬念。",
    },
    production: {
      name: "制作",
      tool: "分集编剧",
      // PO-REVIEW: 计费说法——拍摄分解不另收费，随分集剧本一起提供。
      costLabel: "已包含在分集剧本中",
      title: "交付拍摄分解",
      bring: "你的分集剧本。",
      get: "逐场的拍摄分解——地点、时间、人物、画面与声音指示——可与剧本一起导出为 .txt 或 .json。",
    },
  },
  cost: {
    // PO-REVIEW: 计费说法（免费）。
    free: "免费",
    // PO-REVIEW: 计费说法（费用尚未确定）。
    notSet: "费用待定",
    // PO-REVIEW: 计费说法，例如「每份拆解报告 10 积分」（单位在前，数量在后）。
    credits: "{unit} {count} 积分",
    // PO-REVIEW: 计费说法，同一句里的后续费用，中文同样写出「积分」。
    short: "{unit} {count} 积分",
    // PO-REVIEW: 计费说法：尚未上线的环节，费用为预计，可能调整。
    expected: "预计：{cost}",
  },
  creditCosts: {
    // PO-REVIEW: 计费说法，例如「剧集拆解：每份拆解报告 10 积分。」
    tool: "{tool}：{costs}。",
    // PO-REVIEW: 计费说法：预计费用，工具上线前可能调整。
    expectedOne: "预计费用：{costs}，{tool}上线前可能会调整。",
    // PO-REVIEW: 计费说法：多项预计费用，各工具上线前可能调整。
    expectedMany: "预计费用：{costs}，各工具上线前可能会调整。",
  },
};
