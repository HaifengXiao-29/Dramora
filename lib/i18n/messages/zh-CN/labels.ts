import type { Messages } from "@/lib/i18n/messages/en";

/** 中文文案：`labels` 命名空间（配置值的显示名称，按存储值索引；与英文键名一致）。 */
export const labels: Messages["labels"] = {
  sourceKinds: {
    script: "剧本",
    // PO-REVIEW: "transcript"（从视频整理出的台词文本）译作「台词转写稿」，与 release 命名空间一致；请确认创作者是否更习惯「字幕稿」。
    transcript: "台词转写稿",
    synopsis: "剧情梗概",
    other: "其他",
  },
  storyPlatforms: {
    tiktok: "TikTok",
    youtube_shorts: "YouTube Shorts",
    instagram_reels: "Instagram Reels",
    // PO-REVIEW: "Short-drama app" 译作「短剧应用」（备选「短剧 App」；列表连接词「或」紧跟其后，用「应用」可避免中英文之间缺空格）。
    short_drama_app: "短剧应用",
    other: "其他",
  },
  episodeLengths: {
    60: "约 1 分钟",
    90: "约 1.5 分钟",
    120: "约 2 分钟",
    180: "约 3 分钟",
  },
  episodeLengthOther: "约 {minutes} 分钟",
  // 与公开站点示例（samples.genres）一致。
  // PO-REVIEW: historical 译作「古装」（短剧常用题材名），而非字面的「历史」。
  genres: {
    romance: "爱情",
    revenge: "复仇",
    family: "家庭",
    mystery: "悬疑",
    thriller: "惊悚",
    comedy: "喜剧",
    fantasy: "奇幻",
    sci_fi: "科幻",
    crime: "犯罪",
    historical: "古装",
    other: "其他",
  },
  projectStatuses: {
    draft: "草稿",
    in_progress: "进行中",
    completed: "已完成",
    archived: "已归档",
  },
  // PO-REVIEW: 界面上的场景时间（拍摄分解等）；剧本正文里的场景标题仍是存储的英文（NIGHT 等）。continuous 译作「接上场」。
  timesOfDay: {
    day: "日",
    night: "夜",
    dawn: "清晨",
    dusk: "黄昏",
    continuous: "接上场",
  },
};
