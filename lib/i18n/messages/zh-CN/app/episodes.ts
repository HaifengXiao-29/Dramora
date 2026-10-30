import type { AppMessages } from "@/lib/i18n/messages/en/app";

/**
 * 中文文案：`app.episodes`（与 en/app/episodes.ts 键名一致）——分集编剧的页面和组件。
 *
 * 剧本正文（lib/episodes/screenplay.ts 生成的场景标题、[VISUAL] 等标记）是存储和导出的数据，
 * 不翻译；下载文件名也保持原样。按钮「Write script」统一为「写剧本」，与故事页面一致。
 */
export const episodes: AppMessages["episodes"] = {
  includes: {
    episode: {
      hookAndObjective: "开场钩子和本集目标",
      scenes: "若干短场次，每场都有地点、时间和出场人物",
      dialogue: "动作和简洁的对白，附情绪提示",
      direction: "画面与声音指示、转场和场尾钩子",
      cliffhanger: "结尾悬念",
    },
    scene: {
      setting: "地点、时间和出场人物",
      actionAndDialogue: "动作和对白，附情绪提示",
      direction: "画面与声音指示、转场和场尾钩子",
    },
    dialogue: {
      words: "每句对白都换成新的台词，说话的角色不变",
      delivery: "每句对白的情绪和表演提示",
    },
  },
  dialogs: {
    write: {
      title: "写第 {number} 集的剧本",
      description: "根据故事和本集大纲，写出剧本及拍摄分解。",
      confirmLabel: "写剧本",
      directionPlaceholder: "例如：从婚宴上的祝酒开场，对白要犀利简短",
    },
    rewrite: {
      title: "重写第 {number} 集？",
      description: "根据故事和当前大纲，为这一集重新写一份剧本。当前版本会保留在版本记录中。",
      confirmLabel: "重写整集",
      directionPlaceholder: "例如：以一记耳光开场，最后一句台词留给情敌",
    },
    scene: {
      title: "重新生成第 {number} 场？",
      description: "重写这一场，使其与前后场次衔接。剧本其余部分不变，当前版本会保留在版本记录中。",
      confirmLabel: "重新生成本场",
      directionPlaceholder: "例如：让这场对峙更克制、更冷",
    },
    dialogue: {
      title: "重新生成第 {number} 场的对白？",
      description: "只重写这一场里角色说的话。动作、调度和各项指示保持不变，当前版本会保留在版本记录中。",
      confirmLabel: "重新生成对白",
      directionPlaceholder: "例如：让她的回答更短、更冷淡",
    },
  },
  noDialogueReason: "这一场没有对白。",
  textEditsWarning:
    "当前版本有文字修改。新版本会根据拍摄分解生成，而不是根据你修改后的文字，因此不会包含这些修改；之前的版本仍保留着它们。",
  state: {
    empty: "暂无剧本",
    writing: "撰写中…",
    version: "第 {number} 版",
    ready: "剧本已就绪",
  },
  versionLabel: {
    written: "AI 撰写",
    rewritten: "AI 重写",
    scene: "重新生成了第 {number} 场",
    anyScene: "重新生成了一场",
    dialogue: "重新生成了第 {number} 场的对白",
    anyDialogue: "重新生成了一场的对白",
    edit: "编辑了剧本",
  },
  // 进行中的标题（processing.heading、page.announcement.working 加上「正在」）、版本记录里进行中和失败的尝试，
  // 以及「重试」按钮的无障碍名称都用这一组，所以写成动作本身，不带「正在」。
  working: {
    write: "撰写剧本",
    rewrite: "重写剧本",
    scene: "重新生成第 {number} 场",
    anyScene: "重新生成一场",
    dialogue: "重写第 {number} 场的对白",
    anyDialogue: "重写一场的对白",
    edit: "保存修改",
  },
  creditOutcome: {
    notCharged: {
      // PO-REVIEW: 「未扣积分」标签（失败且已退还，或从未扣除），三款工具统一。
      label: "未扣积分",
      // PO-REVIEW: 失败的尝试不收费，如有扣除的积分均已退还。
      description: "这次尝试不收费，如有扣除的积分，均已退还。",
    },
    refundPending: {
      // PO-REVIEW: "Refund pending" 译作「退还处理中」，三款工具统一。
      label: "退还处理中",
      // PO-REVIEW: 待退还的积分会自动重试退还。
      description: "这次尝试的 {amount}正在退还，系统会自动重试。",
    },
    // PO-REVIEW: 编辑免费（英文 "Edits are free."）。
    free: { label: "免费", description: "编辑免费。" },
    // PO-REVIEW: 已扣除积分；修改没有完成时自动退还。
    processing: "已扣除 {amount}。如果这次修改没有完成，积分会自动退还。",
    // PO-REVIEW: 已扣除积分。
    charged: "已扣除 {amount}。",
  },

  page: {
    notFoundTitle: "找不到这一集",
    titleWithName: "第 {number} 集 · {title}",
    episode: "第 {number} 集",
    // PO-REVIEW: 「不会扣除任何积分」。
    unavailableReason: "当前环境没有配置 AI 服务，无法使用分集编剧。不会扣除任何积分。",
    runningReason: "这一集已有一项剧本修改正在进行。请等它完成后再试。",
    announcement: {
      working: "正在{label}…",
      failed: "上一次修改没有完成。",
      current: "当前版本为第 {number} 版。",
      none: "还没有剧本。",
    },
    backToStory: "返回故事：",
    // 这里的日期是带 UTC 的绝对时间，所以用「更新于」（工作台和项目里的相对时间用「{date}更新」）。
    updated: "更新于 <time>{date}</time>",
    balanceUnavailable: "暂时无法显示余额",
    balance: "余额：<amount>{amount}</amount>",
    otherEpisodes: "其他分集",
    versionMissing: "这个版本无法查看，可能没有完成。现在显示的是当前版本。",
    nameCheck: {
      title: "可能的人名不一致",
      item: "剧本里写的是「{written}」，和故事里的「{known}」只差一个字，是同一个人吗？",
      hint: "如果写错了，可以免费编辑剧本，或重新生成这一场。",
    },
    viewing: {
      title: "你正在查看第 {number} 版",
      titleWithCurrent: "你正在查看第 {number} 版（当前版本为第 {current} 版）",
      // PO-REVIEW: 设为当前版本免费，且不会删除任何内容。
      description: "此版本为只读。把它设为当前版本，就能在此基础上继续修改，免费且不会删除任何内容。",
      backToCurrent: "返回当前版本",
    },
    unavailable: {
      title: "当前环境无法撰写剧本",
      // PO-REVIEW: 「不会扣除任何积分」。
      description:
        "当前环境没有配置 AI 服务，因此无法撰写或重新生成剧本。你仍然可以编辑、复制和下载剧本，也可以浏览各个版本。不会扣除任何积分。",
    },
    storyChanged: "这份剧本写好之后，故事有了改动。重写这一集即可用上最新的故事和大纲，也可以保留这份剧本不变。",
    meta: {
      current: "第 {number} 版 · {change} · 当前版本",
      viewing: "第 {number} 版 · {change}（只读）",
    },
    unreadable: {
      title: "这个版本无法显示",
      description: "当前应用版本无法读取它的保存格式。你的其他版本不受影响。",
    },
  },
  notFound: {
    title: "找不到这一集",
    description: "它不在故事当前的分集大纲里，或者你无权查看这个故事。",
    backToStory: "返回故事",
    backToStories: "返回故事列表",
  },

  emptyScript: {
    heading: "还没有剧本",
    intro: "把第 {number} 集的大纲写成可以直接开拍的竖屏短剧剧本，沿用故事里的人物和世界观。",
    whatYouGet: "你会得到",
    // PO-REVIEW: 之后编辑剧本免费。
    afterwards: "之后你可以免费编辑剧本、重新生成单场或它的对白，也可以复制或下载剧本。",
    trigger: "写剧本",
    insufficient: "积分不足，无法写这份剧本。<hint></hint>",
  },
  cost: {
    // PO-REVIEW: 费用说明（「费用：10 积分」）。
    costs: "费用：<amount>{amount}</amount>",
    // PO-REVIEW: 费用说明（「费用：10 积分」）。
    cost: "费用：<amount>{amount}</amount>",
    youHave: "余额：<amount>{amount}</amount>",
    balanceUnavailable: "暂时无法显示余额",
  },
  processing: {
    heading: "正在{label}…",
    slowHeading: "这次用时比平常长",
    description: "通常需要一两分钟。页面会自动更新，你也可以先离开，稍后再回来。完成之前，这一集剧本的其他修改会暂停。",
    // PO-REVIEW: 未完成会标记为失败并自动退还积分；不会重复扣费。
    slowDescription: "如果这次修改没有完成，会被标记为失败，积分会自动退还。不会重复扣费。",
    checking: "正在检查…",
    checkAgain: "重新检查",
  },
  history: {
    heading: "版本记录",
    // PO-REVIEW: 把较早版本重新设为当前版本免费。
    intro:
      "每次撰写、重写、重新生成和编辑都会保存为一个版本，无需另外保存。当前版本就是你看到、复制和下载的那一版。打开较早的版本，即可把它重新设为当前版本（免费）。",
    empty: "还没有版本。",
    listLabel: "剧本版本，最新的在前",
    limit: "仅显示最近 {count} 次改动。",
    version: "第 {number} 版",
    inProgress: "进行中",
    failedAttempt: "失败的尝试",
    current: "当前",
    viewing: "正在查看",
    writing: "撰写中",
    failed: "失败",
    yourDirection: "你的创作方向：",
    quoted: "“{text}”",
    viewLabel: "查看{name}",
    view: "查看",
  },
  failedChange: {
    title: "上一次修改没有完成",
    // {failure} 是服务器的错误说明（第三阶段才翻译，目前仍是英文）。
    summary: "{change}：{failure}{outcome}{next}",
    unchanged: "你的剧本没有变化，可以再试一次。",
    tryAgainHint: "可以再试一次。",
    // PO-REVIEW: 重试的费用和当前余额。
    insufficient: "重试需要 {cost}，你目前有 {balance}。<hint></hint>",
    trigger: "重试",
    // 中文的括号由按钮的无障碍名称模板（dialog.triggerLabelWithContext）加上。
    triggerContext: "{change}",
  },
  dialog: {
    // PO-REVIEW: 重试同一个请求不会重复扣费。
    connectionError: "无法确认剧本修改是否成功，可能是网络连接中断了。请查看版本记录，或重试：重试同一个请求不会重复扣费。",
    fallbackError: "写剧本时出了点问题，请再试一次。",
    success: "剧本已写好。",
    defaultPlaceholder: "例如：对峙戏的张力再强一些，结尾悬念更抓人",
    triggerLabel: "{label} · {cost}",
    triggerLabelWithContext: "{label}（{context}）· {cost}",
    writing: "撰写中…",
    writingWithContext: "撰写中（{context}）…",
    includes: "将会写出：",
    direction: "创作方向<optional>（选填）</optional>",
    directionHint: "说明想改哪里。故事和本集大纲始终会作为依据。",
    count: "{count} / {max} 字",
    notEnoughCredits: "积分不足",
    // PO-REVIEW: 本次费用和当前余额。
    insufficient: "本次需要 {cost}，你目前有 {balance}。<hint></hint>",
    runningTitle: "撰写中…通常需要一两分钟。",
    // PO-REVIEW: 失败时积分自动退还。
    runningDescription: "你可以关闭这个窗口，或离开页面稍后再回来，新版本会出现在版本记录中。如果失败，积分会自动退还。",
    close: "关闭",
    cancel: "取消",
    confirm: "{label} · {cost}",
    elapsed: "已用时 {time}",
  },
  scriptView: {
    heading: "剧本",
    editingHeading: "正在编辑剧本",
    // PO-REVIEW: 英文 "Edited by you"（徽标）译作「已手动编辑」，与「AI 生成」相对。
    editedByYou: "已手动编辑",
    aiGenerated: "AI 生成",
    edit: "编辑剧本",
    rewrite: "重写整集",
    tabsLabel: "剧本视图",
    scriptTab: "剧本",
    breakdownTabShort: "拍摄分解",
    breakdownTab: "拍摄分解",
    screenplayIntro: "竖屏短剧剧本。{note}",
    includesEdits: "包含你的修改。",
    // PO-REVIEW: 保存修改免费。
    editHint: "可以按你的想法修改，保存免费。",
    copy: "复制剧本",
    downloadText: "下载 .txt",
    downloadJson: "下载 .json",
    breakdownIntro: "逐场列出地点、时间、人物、动作、对白，以及画面与声音指示，按拍摄需要整理。",
    fromGenerated: {
      title: "来自这次编辑所依据的生成版本",
      withVersion: "这份拍摄分解保持第 {number} 版中 AI 写的原样，不包含你的文字修改（修改内容见「剧本」标签页）。",
      withoutVersion: "这份拍摄分解保持生成版本中 AI 写的原样，不包含你的文字修改（修改内容见「剧本」标签页）。",
    },
    unreadable: {
      title: "无法显示拍摄分解",
      description: "当前应用版本无法读取它的保存格式。剧本正文不受影响。",
    },
    // PO-REVIEW: 余额不足时的费用说明；编辑免费。
    lowBalance: "你目前有 {have}：重写整集需要 {episode}，重新生成一场或它的对白需要 {scene}。编辑免费。<hint></hint>",
    // PO-REVIEW: 余额只够单场修改时的费用说明。
    sceneOnly: "你目前有 {have}，够重新生成一场或它的对白（{scene}），但不够重写整集（{episode}）。<hint></hint>",
  },
  outlineBrief: {
    // PO-REVIEW: 英文 "Brief for this script"（这一集在故事大纲里的条目）译作「本集大纲」；也可用「本集剧本依据」。
    heading: "本集大纲",
    inOutline: "故事当前大纲里的第 {number} 集。剧本根据它撰写，并沿用故事里的人物和世界观。",
    notInOutline: "第 {number} 集已经不在故事当前的大纲里了。",
    hook: "钩子",
    conflict: "冲突",
    cliffhanger: "悬念",
    kept: "这一集的剧本会保留：你仍然可以编辑它、重新生成场次。要重写整集，这一集必须在大纲里。",
    viewOutline: "查看完整大纲",
  },
  breakdown: {
    episodeTitle: "本集标题",
    objective: "本集目标",
    openingHook: "开场钩子",
    jumpToScene: "跳转到场次",
    scene: "第 {number} 场",
    scenes: "场次",
    endingCliffhanger: "结尾悬念",
    location: "地点：",
    characters: "出场人物",
    // 术语表的「画面与声音指示」拆成两栏：画面指示 / 声音指示。
    visualDirection: "画面指示",
    audioDirection: "声音指示",
    transition: "转场",
    sceneHook: "场尾钩子",
    actionAndDialogue: "动作与对白",
    action: "动作：",
    regenerate: "重新生成",
    regenerateDialogue: "重新生成对白",
    // 中文的括号由按钮的无障碍名称模板（dialog.triggerLabelWithContext）加上。
    sceneContext: "第 {number} 场",
    dialogueContext: "第 {number} 场",
  },
  restore: {
    failed: "无法恢复这个版本，请再试一次。",
    restored: "第 {number} 版已设为当前版本。",
    restoring: "正在恢复…",
    makeCurrent: "设为当前版本",
  },
  editor: {
    connectionError: "无法确认是否已保存，可能是网络连接中断了。请查看版本记录，或再保存一次：重试不会产生重复的版本。",
    fallbackError: "修改没能保存，请再试一次。",
    discardPrompt: "要放弃对剧本尚未保存的修改吗？",
    saved: "已保存为新版本。",
    overLimit: "超出上限 {count} 字",
    empty: "剧本不能为空。",
    noChanges: "还没有修改。",
    unsaved: "有未保存的修改。",
    label: "剧本正文",
    // PO-REVIEW: 保存新版本免费。
    hint: "保存会创建一个新版本，免费，当前版本也会保留在版本记录中。文字修改不会改变拍摄分解。",
    count: "{count} / {max} 字",
    overLimitAnnouncement: "剧本超出了字数上限。",
    cancel: "取消",
    saving: "正在保存…",
    save: "保存为新版本",
    savingAnnouncement: "正在保存修改…",
    discard: {
      title: "放弃修改？",
      description: "你对剧本的修改还没有保存。当前版本保持不变。",
      keep: "继续编辑",
      confirm: "放弃修改",
    },
  },
  copy: {
    failed: "无法复制到剪贴板。请选中文字后手动复制。",
    copied: "已复制到剪贴板。",
    done: "已复制",
  },
};
