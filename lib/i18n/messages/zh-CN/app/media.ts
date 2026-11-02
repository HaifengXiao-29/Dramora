import type { AppMessages } from "@/lib/i18n/messages/en/app";

/**
 * 中文文案：`app.media`（与 en/app/media.ts 键名一致）。
 *
 * 用词：character reference 角色参考图，keyframe 关键帧，shot 镜头，clip 视频片段，
 * take 第 N 条，simulated 模拟，refund 退还积分（docs/i18n-glossary.md）。
 * 本文件新定的词：approve（选定参考图 / 关键帧）译作「选定」，select take 译作「选用」，
 * provider 译作「服务商」（与公开站点一致），shot direction（提示词、时长、声音）译作「镜头设定」，
 * prompt 译作「提示词」。句中的名字（用户数据）用「」括起，避免中英文混排缺空格。
 */
export const media: AppMessages["media"] = {
  shared: {
    join: "{first}{second}",
    quoted: "「{name}」",
    list: "{first}、{second}",
    srTarget: "：{label}",
    srOf: "：{label}",
    srFor: "：{label}",
    optional: "（选填）",
    characterCount: "{count} / {max} 字",
    saving: "正在保存…",
    unsaved: "有未保存的修改",
    // PO-REVIEW: “Saving is free.” —— 保存描述 / 镜头设定不扣积分。
    savingFree: "保存不消耗积分。",
    starting: "正在启动…",
    cancelling: "正在取消…",
    cancelGeneration: "取消生成",
    // PO-REVIEW: approve 译作「选定」（选定参考图 / 关键帧），请确认用词。
    approve: "选定",
    useInstead: "改用这张",
    clearApproval: "取消选定",
    approvedReference: "已选定参考图",
    connectionError: "无法确认这项修改是否成功，可能是网络连接中断了。请重试。",
    // PO-REVIEW: “retrying won't charge you twice” —— 重试不会重复扣费。
    startConnectionError: "无法确认生成是否已开始，可能是网络连接中断了。请重试：重试不会重复扣费。",
    // PO-REVIEW: “Nothing was changed or charged.” —— 没有改动，也没有扣除积分。
    reloadUnchanged: "请刷新页面后重试。没有任何改动，也没有扣除积分。",
    characters: "角色",
    scene: "场次",
    prompt: "提示词",
    keyframe: "关键帧",
    clip: "视频片段",
    clipLength: "片段时长",
    sound: "声音",
    seconds: "{seconds} 秒",
    duration: "{seconds} 秒",
    audio: { native: "有声", off: "无声" },
    audioInline: { native: "有声", off: "无声" },
    sceneLabel: "第 {number} 场 · {location} · {time}",
    sceneNumber: "第 {number} 场",
  },
  status: {
    queued: "排队中",
    generating: "生成中…",
    starting: "正在启动…",
    cancelled: "已取消",
    // PO-REVIEW: provider 译作「服务商」（与公开站点一致）。
    checkingProvider: "正在向服务商确认",
    waitingSlot: "正在等待空闲的生成名额",
    sending: "正在提交给服务商…",
    rendering: "服务商正在生成（可能需要几分钟）",
    failedReference: "上一次生成失败",
    failedKeyframe: "上一张关键帧生成失败",
    failedClip: "上一个视频片段生成失败",
    updates: "本区域会自动更新，你可以先离开，稍后再回来。",
    // PO-REVIEW: “If it fails, your credits are refunded automatically.” —— 失败后自动退还积分。
    refundedIfFails: "如果生成失败，积分会自动退还。",
    // PO-REVIEW: 不承诺任务尚未运行过（服务商临时出错后也会回到队列）；结尾接「失败自动退还积分」。
    queuedDetail: "正在排队，或在服务商临时出错后等待重试。{updates}{refund}",
    imageRunning: "图片正在生成。{updates}{refund}",
    claimedDetail: "正在启动生成。{updates}",
    keyframeRunning: "关键帧正在生成。{updates}{refund}",
    // PO-REVIEW: “you won't be charged twice” —— 已提交但未收到回复，先确认，不会重复扣费。
    clipSentQueued: "视频片段已经提交，但没有收到服务商的回复，所以会先向服务商确认，不会重复扣费。{updates}{refund}",
    clipWaiting: "视频片段还没有提交给服务商：一有空闲名额就会提交（如果服务商临时出错，会在重试时提交）。{updates}{refund}",
    clipSending: "视频片段正在提交。{updates}{refund}",
    clipRendering: "视频生成通常需要几分钟，有时会久得多。{updates}{refund}",
    // PO-REVIEW: “you won't be charged twice … it fails and your credits are refunded automatically”。
    clipReconciling:
      "没有收到服务商的回复，所以会先确认这个视频片段的状态，再做其他处理，不会重复扣费。如果无法确认，生成会记为失败，积分会自动退还。{updates}",
    // PO-REVIEW: 取消的时限（首次提交给服务商之前）和「取消的生成会退还积分」。
    cancelHint: "在首次提交给服务商之前，都可以取消。取消后会退还积分。",
    noCancel: {
      // PO-REVIEW: 视频片段提交后无法取消（Kling 不支持取消）。
      kling: "Kling 无法取消已提交的视频片段，所以这里不能停止它。",
      // PO-REVIEW: 视频片段提交给服务商后不能取消。
      other: "视频片段一旦提交给服务商，就不能再取消。",
    },
  },
  references: {
    // R-15 第二阶段：版块标题「角色与场景」（location 译作「场景」，PO 已定）；子版块「角色」与「场景」。
    sectionTitle: "角色与场景",
    charactersTitle: "角色",
    // PO-REVIEW: 每张参考图的价格（{cost}）和「保存描述免费」。
    description: "描述每个角色的外形，生成参考图（每张 {cost}），再选定最合适的一张。保存描述免费。",
    unreadableTitle: "无法加载角色参考图",
    departed: {
      title: "不在当前故事中",
      body: "这些角色不在故事的当前版本里。他们的描述和图片都会保留，如果有同名角色回到故事中，就会重新用上。",
      noDescription: "没有保存描述。",
      approvedAlt: "{name} — 已选定的参考图",
      othersLabel: "其他参考图：{name}",
    },
    imageLabel: "{name} — 参考图 {number}",
    fields: {
      appearance: { label: "外貌", hint: "长相：年龄、体型、脸型、发型。生成前必须填写。" },
      wardrobe: { label: "服装", hint: "平时的穿着。" },
      consistentTraits: { label: "固定特征", hint: "每张图里都要保持一致的细节，比如一道疤或一副眼镜。" },
    },
    saveConnectionError: "无法确认描述是否已保存，可能是网络连接中断了。请重试。",
    saved: "描述已保存。",
    // PO-REVIEW: “doesn't guarantee an identical look” —— 不保证样子完全一致。
    disclaimer: "参考图会引导之后生成的图片，但不保证样子完全一致。",
    stale: {
      title: "这份描述已在别处保存",
      body: "你开始编辑之后，这份描述在别处被修改过（可能是在另一个标签页）。载入已保存的描述，在此基础上继续编辑——这里未保存的修改会被丢弃。",
      load: "载入已保存的描述",
    },
    save: "保存描述",
    generate: "生成参考图",
    generateSr: "：{name}",
    startingSr: "：参考图（{name}）",
    // PO-REVIEW: 积分不足的说明（价格与余额）。
    notEnough: "积分不足：一张参考图需要 {cost}，你现有 {balance}。",
    // PO-REVIEW: 每个角色的生成次数上限。
    left: "「{name}」还剩 {left} 次生成机会（共 {limit} 次）。",
    imagesTitle: "参考图",
    none: "还没有参考图。",
    gate: {
      noProfile: "请先描述「{name}」的外形并保存：图片会按已保存的描述生成。",
      dirty: "请先保存修改：图片会按已保存的描述生成。",
      active: "正在生成一张参考图，请等它完成。",
      // PO-REVIEW: 每个角色的参考图生成上限。
      limit: "你已经为「{name}」生成了 {limit} 张参考图，已达上限。",
    },
  },
  // PO-REVIEW: R-15 新词（提议）：look 译作「造型」，AI suggestion 译作「AI 建议」，use a suggestion 译作「采用」，draft looks 译作「AI 起草造型」。
  looks: {
    // PO-REVIEW: “Drafts are suggestions: a description changes only when you save it.” —— 起草的内容只是建议，保存后才会改变描述。
    intro: "AI 可以根据故事圣经和剧本，为每个角色起草造型：外貌、默认服装和固定特征。起草的内容只是建议，只有你保存后，描述才会改变。",
    draftAll: { one: "AI 起草 {count} 个角色的造型", other: "AI 起草全部 {count} 个角色的造型" },
    draftOne: "AI 起草造型",
    redraftOne: "AI 重新起草",
    drafting: "正在起草…",
    castDialog: {
      title: { one: "AI 起草 {count} 个角色的造型？", other: "AI 起草全部 {count} 个角色的造型？" },
      description: "AI 会根据故事圣经、分集剧本和你已保存的描述，为每个角色起草外貌、默认服装和固定特征。",
      saved: "已保存的描述不会改变：每条建议会显示在对应角色的卡片上，由你决定采用哪些，再保存。",
      review: "采用前请逐条检查——AI 可能会弄错细节。",
      // PO-REVIEW: 未成年角色不起草造型（内容规则）。
      minors: "故事中未成年的角色不会起草造型。",
      confirm: "起草造型",
    },
    characterDialog: {
      draftTitle: "AI 起草「{name}」的造型？",
      redraftTitle: "AI 重新起草「{name}」的造型？",
      description:
        "AI 会根据故事圣经、剧本和你已保存的描述，起草「{name}」的外貌、默认服装和固定特征。已保存的描述不会改变：建议会显示在这张卡片上，供你检查。",
      direction: "创作方向<o>（选填）</o>",
      directionHint: "造型要改变或保留什么。始终会参考故事圣经。",
      directionPlaceholder: "例如：显得更成熟、更沧桑一些，医院的戏份穿工作服",
      draftConfirm: "起草造型",
      redraftConfirm: "重新起草造型",
    },
    runningTitle: "正在起草…可能需要一两分钟。",
    // PO-REVIEW: “If it fails, your credits are refunded automatically.” —— 失败后自动退还积分。
    runningBody: "你可以关闭这个窗口——起草完成后，建议会显示在卡片上。如果起草失败，积分会自动退还。",
    outcome: {
      cast: "造型已起草。请检查卡片上的每条建议，采用合适的内容后再保存。",
      castSkipped: "造型已起草。故事中未成年的角色没有起草造型。",
      character: "造型已起草。请检查「{name}」卡片上的建议。",
      characterSkipped: "没有为「{name}」起草造型：故事中这个角色是未成年人。",
    },
    // PO-REVIEW: “retrying won't charge you twice” —— 重试不会重复扣费。
    connectionError: "无法确认起草是否已完成，可能是网络连接中断了。请重试：重试不会重复扣费。",
    gate: {
      // PO-REVIEW: “Nothing will be charged.” —— 不会扣除任何积分。
      aiUnavailable: "当前环境没有配置 AI 服务，无法用 AI 起草造型。不会扣除任何积分。",
      storyRunning: "故事正在生成。请等它完成：造型会根据生成完成的故事起草。",
      processing: "这个故事的造型正在起草，请等它完成。",
      runningHere: "请等正在进行的起草完成。",
    },
    sectionBusy: "AI 正在起草造型：这里的保存、生成和选定会等它完成后再进行。",
    processing: {
      cast: "正在起草全部角色的造型",
      character: "正在起草「{name}」的造型",
      otherCharacter: "正在起草一个角色的造型",
      body: "这个故事有一项 AI 起草正在进行。完成后本区域会自动更新，你也可以先离开，稍后再回来。",
      // PO-REVIEW: 未完成的起草记为失败、自动退还积分、不会重复扣费。
      exhausted: "如果起草没能完成，会被记为失败，积分会自动退还，不会重复扣费。",
    },
    suggestion: {
      title: "AI 建议",
      drafted: "起草于 <time>{date}</time>",
      earlier: "来自故事的早期版本——请确认它仍然适用。",
      details: "建议的外貌、服装和固定特征",
      review: "采用前请先检查。采用建议只会填入表单：保存描述之后才会生效。",
      use: "采用建议",
      replace: "用建议替换",
      inForm: "已填入表单",
      useAll: "全部采用",
      usedOne: "建议已填入「{field}」，但还没有保存——请检查后保存描述。",
      usedAll: "建议已填入表单，但还没有保存——请检查后保存描述。",
    },
    // PO-REVIEW: 未成年角色不起草造型（内容规则）。
    skipped: "没有起草造型：故事中这个角色是未成年人。",
    failure: {
      cast: "上一次 AI 起草全部角色的造型没有完成",
      character: "上一次 AI 起草这个造型没有完成",
      otherCharacter: "上一次 AI 起草某个角色的造型没有完成",
      // PO-REVIEW: “You weren't charged.” —— 没有扣除积分。
      notCharged: "没有扣除积分。",
      // PO-REVIEW: “Not charged: the credits taken were refunded.” —— 未扣积分：已扣除的积分已退还。
      refunded: "未扣积分：已扣除的积分已退还。",
      // PO-REVIEW: “A refund of {amount} is pending and is retried automatically.” —— 退还处理中，会自动重试。
      pending: "这次起草的 {amount}正在退还，系统会自动重试。",
    },
    unreadable: "无法加载 AI 造型建议。",
  },
  // PO-REVIEW: R-15 第二阶段新词（提议）：location 场景（PO 已定），extract locations 提取场景，outdated（基于旧版剧本的对应）基于旧版剧本，carried 沿用旧版剧本，merge 合并，move 移到，no location 不指定场景，day / night notes 日景说明 / 夜景说明，map（场次对应到场景）对应。剧本自己的地点字段仍是「地点」，scene 仍是「场 / 场次」。
  locations: {
    title: "场景",
    // PO-REVIEW: “Adding, editing, moving and merging locations is free.” —— 添加、编辑、移动和合并场景不消耗积分。
    description: "剧本里各场戏发生的地方。AI 可以从分集剧本中提取场景，并把每一场对应到一个场景。添加、编辑、移动和合并场景都不消耗积分。",
    unreadable: "无法加载场景。",
    extract: "提取场景",
    extractAgain: "重新提取",
    extracting: "正在提取…",
    summary: {
      notMapped: { one: "{count} 场还没有对应场景", other: "{count} 场还没有对应场景" },
      outdated: { one: "{count} 场基于旧版剧本", other: "{count} 场基于旧版剧本" },
      allMapped: "每一场都已对应场景。",
      noScenes: "还没有可读取的分集剧本：场景是从分集剧本的各场戏中提取的。",
    },
    dialog: {
      title: "提取故事的场景？",
      againTitle: "重新提取场景？",
      description:
        "AI 会读取当前分集剧本中还没有对应场景的各场戏，把同一个地方的不同写法合并为一个场景，为每个新场景撰写描述，并把每一场对应到一个场景。",
      kept: "已保存的场景，以及你手动指定的场次，都不会改变。",
      again: "合适时会沿用已有的场景；只有对不上的地方才会新增场景。",
      review: "请检查各个描述——AI 可能会弄错细节。",
      scenes: { one: "有 {count} 场还没有对应场景。", other: "有 {count} 场还没有对应场景。" },
      confirm: "提取场景",
      againConfirm: "重新提取",
    },
    runningTitle: "正在提取…可能需要一两分钟。",
    // PO-REVIEW: “If it fails, your credits are refunded automatically.” —— 失败后自动退还积分。
    runningBody: "你可以关闭这个窗口——提取完成后，场景会显示在这里。如果提取失败，积分会自动退还。",
    // PO-REVIEW: “retrying won't charge you twice” —— 重试不会重复扣费。
    connectionError: "无法确认提取是否已完成，可能是网络连接中断了。请重试：重试不会重复扣费。",
    outcome: {
      extracted: "场景已提取。请在下方检查，再按需要编辑、移动或合并。",
      unplaced: {
        one: "有 {count} 场没能对应到场景，列在「尚未对应」下。",
        other: "有 {count} 场没能对应到场景，列在「尚未对应」下。",
      },
      created: "场景已添加。",
      saved: "场景已保存。",
      moved: "场次已移动。",
      merged: "场景已合并。",
      removed: "场景已删除。",
      unchanged: "没有任何改动。",
    },
    gate: {
      // PO-REVIEW: “Nothing will be charged.” —— 不会扣除任何积分。
      aiUnavailable: "当前环境没有配置 AI 服务，无法用 AI 提取场景。不会扣除任何积分。",
      storyRunning: "故事正在生成。请等它完成：场景会从生成完成的故事的剧本中提取。",
      processing: "这个故事的场景正在提取，请等它完成。",
      looksProcessing: "这个故事的造型正在起草，请等它完成：同一时间只能进行一项 AI 起草。",
      runningHere: "请等正在进行的 AI 起草完成。",
      noScenes: "还没有可以对应的场次：请先写一集剧本。",
      allMapped: "每一场都已有对应场景。新增或改动的场次可以稍后再提取。",
      // PO-REVIEW: 每个故事的场景上限。
      limit: "这个故事已有 {limit} 个场景，已达上限。请先合并或删除一些，再重新提取。",
    },
    busy: {
      here: "AI 正在起草：场景的修改会等它完成后再进行。",
      looks: "这个故事的场景正在提取，请等它完成：同一时间只能进行一项 AI 起草。",
      cast: "场景正在提取：角色的保存、生成和选定会等它完成后再进行。",
    },
    processing: {
      title: "正在提取场景",
      body: "这个故事有一项 AI 提取正在进行。完成后本区域会自动更新，你也可以先离开，稍后再回来。",
      // PO-REVIEW: 未完成的提取记为失败、自动退还积分、不会重复扣费。
      exhausted: "如果提取没能完成，会被记为失败，积分会自动退还，不会重复扣费。",
    },
    failure: {
      title: "上一次场景提取没有完成",
      // PO-REVIEW: “A refund of {amount} is pending and is retried automatically.” —— 退还处理中，会自动重试。
      pending: "这次提取的 {amount}正在退还，系统会自动重试。",
    },
    empty: "还没有场景。可以从分集剧本中提取，也可以手动添加。",
    card: {
      fields: {
        name: { label: "名称", hint: "一行，各处都按这个名称显示。" },
        description: { label: "描述", hint: "这个地方的样子：年代、建筑或室内陈设、色彩、光线和氛围。不写人物，不写剧情。" },
        dayNotes: { label: "日景说明", hint: "白天有什么不同（清晨和黄昏也算白天）。" },
        nightNotes: { label: "夜景说明", hint: "夜晚有什么不同。" },
      },
      save: "保存场景",
      saveConnectionError: "无法确认场景是否已保存，可能是网络连接中断了。请重试。",
      stale: {
        title: "这个场景已在别处修改",
        body: "你开始编辑之后，这个场景在别处被修改过（可能是在另一个标签页）。载入已保存的场景，在此基础上继续编辑——这里未保存的修改会被丢弃。",
        load: "载入已保存的场景",
      },
      scenesTitle: "场次",
      scenesLabel: "「{name}」的场次",
      noScenes: "还没有场次对应到这个场景。",
      earlierTitle: "来自旧版剧本",
      earlierHint: "这些场次在旧版剧本中对应到这里。请重新提取，或逐场移动，为当前剧本重新对应。",
      merge: "合并到…",
      mergeSr: "（将{name}合并到另一个场景）",
      remove: "删除",
      mergeDialog: {
        title: "将「{name}」合并到另一个场景？",
        description: "它的场次会移到你选择的场景，「{name}」会被删除。另一个场景的名称、描述和说明保持不变。",
        target: "合并到",
        placeholder: "选择一个场景",
        confirm: "合并",
        merging: "正在合并…",
      },
      removeDialog: {
        title: "删除「{name}」？",
        description: "它的场次将不再有对应场景——可以重新提取，或手动移动这些场次。此操作无法撤销。",
        confirm: "删除场景",
        removing: "正在删除…",
      },
      // R-15 第三阶段：场景参考图（沿用角色参考图的用词）。
      references: {
        title: "参考图",
        // PO-REVIEW: 每张参考图的价格（{cost}）。
        hint: "按已保存的描述生成这个场景的写实空镜（每张 {cost}），再选定最合适的一张作为它的视觉参考。",
        generate: "生成参考图",
        generateSr: "：{name}",
        startingSr: "：参考图（{name}）",
        // PO-REVIEW: 积分不足的说明（价格与余额）。
        notEnough: "积分不足：一张参考图需要 {cost}，你现有 {balance}。",
        // PO-REVIEW: 每个场景的生成次数上限。
        left: "「{name}」还剩 {left} 次生成机会（共 {limit} 次）。",
        none: "还没有参考图。",
        unreadable: "无法加载参考图。",
        imageLabel: "{name} — 参考图 {number}",
        // PO-REVIEW: “doesn't guarantee an identical place” —— 不保证场景完全一致。
        disclaimer: "参考图会引导之后生成的图片，但不保证场景完全一致。",
        gate: {
          dirty: "请先保存修改：图片会按已保存的描述生成。",
          noDescription: "请先描述这个场景并保存：图片会按已保存的描述生成。",
          active: "正在生成一张参考图，请等它完成。",
          // PO-REVIEW: 每个场景的参考图生成上限。
          limit: "你已经为「{name}」生成了 {limit} 张参考图，已达上限。",
        },
      },
    },
    scene: {
      label: "第 {episode} 集 · 第 {scene} 场",
      detail: "{location} · {time}",
      carried: "沿用旧版剧本",
      outdated: "基于旧版剧本",
      moveLabel: "将{scene}移到",
      movePlaceholder: "移到…",
      moving: "正在移动…",
      noLocation: "不指定场景",
    },
    notMapped: {
      title: "尚未对应",
      body: "还没有对应场景的场次。可以提取场景，也可以逐场手动移动。",
    },
    noLocation: {
      title: "不指定场景",
      body: "你选择不指定场景的场次。",
    },
    add: {
      title: "添加场景",
      submit: "添加场景",
      adding: "正在添加…",
      connectionError: "无法确认场景是否已添加，可能是网络连接中断了。请刷新页面查看。",
      limit: "这个故事已有 {limit} 个场景，已达上限。请先合并或删除一个，再添加。",
    },
  },
  processing: {
    references: {
      title: "正在检查新的参考图",
      body: "有一张参考图正在排队或生成。本区域会自动更新，你也可以先离开，稍后再回来。",
    },
    shots: {
      title: "正在查看镜头状态",
      keyframe: "有一张关键帧正在排队或生成。本区域会自动更新，你也可以先离开，稍后再回来。",
      clip: "正在制作一个视频片段。服务商生成视频片段通常需要几分钟，有时会久得多。本区域会持续自动检查，你可以先离开，稍后再回来。",
    },
    exhausted: {
      title: "这次用时比平常长",
      // PO-REVIEW: 未完成的生成记为失败、自动退还积分、不会重复扣费。
      body: "如果某次生成没能完成，会被记为失败，积分会自动退还，不会重复扣费。",
      // PO-REVIEW: 同上（视频片段）。
      clip: "服务商生成视频片段可能需要很长时间。如果某个视频片段没能完成，会被记为失败，积分会自动退还，不会重复扣费。",
    },
    checking: "正在检查…",
    checkAgain: "再检查一次",
  },
  simulated: {
    images: {
      title: "模拟图片：仅用于本地开发，不会调用任何服务商",
      // PO-REVIEW: 模拟模式下积分照常扣除和退还。
      description: "这里的图片在本机绘制，并标有 SIMULATED 标记。积分照常扣除和退还，方便完整试用整个流程。",
    },
    clips: {
      title: "模拟视频片段：仅用于本地开发，不会调用任何服务商",
      // PO-REVIEW: 模拟模式下积分照常扣除和退还。
      description:
        "这里的视频片段在本机生成，并标有 SIMULATED 标记：画面是一张静止帧，开启声音时配一条无声音轨。积分照常扣除和退还，方便完整试用整个流程。",
    },
    "images-and-clips": {
      title: "模拟图片和视频片段：仅用于本地开发，不会调用任何服务商",
      // PO-REVIEW: 模拟模式下积分照常扣除和退还。
      description:
        "这里的图片和视频片段在本机生成，并标有 SIMULATED 标记（视频片段是一张静止帧，开启声音时配一条无声音轨）。积分照常扣除和退还，方便完整试用整个流程。",
    },
  },
  shots: {
    title: "视频镜头",
    // PO-REVIEW: 添加镜头免费、关键帧和视频片段的价格。
    description: "把这份剧本的场次做成竖屏视频片段：添加镜头（免费），生成关键帧（{keyframe}），选定满意的一张，再以它为首帧生成视频片段（{clipPrices}）。",
    // PO-REVIEW: 视频片段按秒计价（无声 / 有声）。
    clipPrices: "无声每秒 {silent}，有声每秒 {native}",
    noPin: {
      title: "只有生成版本的剧本才能添加镜头",
      body: "镜头属于分集编剧生成的版本。这个版本是文字修改版，而它所基于的生成版本不在这一集的近期版本里，所以这里没有镜头。打开或重新生成一个生成版本，就可以添加镜头。",
    },
    fromEdit: "你正在查看的是文字修改版。它的镜头属于第 {version} 版，也就是它所基于的生成版本——文字修改不会改变场次。",
    unreadableTitle: "无法加载镜头",
    charactersUnreadable: {
      title: "无法加载角色",
      body: "角色加载完成之前，新镜头无法使用角色参考图。请刷新页面重试。",
    },
    empty: "还没有镜头。在下方添加第一个吧。",
    sceneShots: "镜头：{scene}",
    shotTitle: "镜头 {number}",
    unknownCharacter: "未知角色",
    scenesUnreadable: {
      title: "无法读取这个版本的场次",
      body: "无法给它添加新镜头。你的其他版本不受影响。",
    },
    // PO-REVIEW: 每个剧本版本的镜头数上限。
    limit: "这个剧本版本已达到 {limit} 个镜头的上限。",
    cast: {
      unreadable: "无法加载角色。",
      noProfile: "还没有形象描述：请在故事页面描述这个角色，并选定一张参考图。",
      notApproved: "还没有选定参考图：请在故事页面选定一张。",
    },
    keyframeGate: {
      // PO-REVIEW: shot direction（提示词、时长、声音）译作「镜头设定」。
      dirty: "请先保存修改：关键帧会按已保存的镜头设定生成。",
      missing: "请先在故事页面选定以下角色的参考图：{names}。关键帧要用到已选定的参考图。",
      active: "正在生成一张关键帧，请等它完成。",
      // PO-REVIEW: 每个镜头的关键帧生成上限。
      limit: "你已经为这个镜头生成了 {limit} 张关键帧，已达上限。",
    },
    clipGate: {
      dirty: "请先保存修改：视频片段会按已保存的镜头设定生成。",
      noKeyframe: "请先选定一张关键帧：视频片段会从它开始。",
      active: "正在生成一个视频片段，请等它完成。",
      // PO-REVIEW: 每个镜头的视频片段生成上限。
      limit: "你已经为这个镜头生成了 {limit} 个视频片段，已达上限。",
      unpriced: "无法按这个时长和声音生成视频片段。请换一种设置并保存。",
    },
  },
  addShot: {
    connectionError: "无法确认镜头是否已添加，可能是网络连接中断了。请刷新页面查看。",
    added: "镜头已添加。",
    title: "添加镜头",
    // PO-REVIEW: 添加镜头免费、关键帧价格、视频片段按时长和声音计价。
    priced: "添加镜头免费。它的关键帧需要 {keyframe}；视频片段按时长和声音计价。",
    // PO-REVIEW: 同上，并给出当前所选时长和声音的价格。
    pricedClip: "添加镜头免费。它的关键帧需要 {keyframe}；视频片段按时长和声音计价——{seconds} 秒{audio}片段需要 {clip}。",
    // PO-REVIEW: 每个剧本版本剩余可添加的镜头数（上限）。
    remaining: { one: "这个版本还能添加 {count} 个镜头。", other: "这个版本还能添加 {count} 个镜头。" },
    promptHint: "初始内容取自这一场的画面指示和开头几行动作描写——请改成对这个镜头的描述。剧本本身不会改变。",
    // PO-REVIEW: 每个镜头最多的角色数，添加后不能更改。
    charactersHint: "最多 {max} 个。只能选择已选定参考图的角色；添加镜头后不能再更改。不选角色时，关键帧只呈现场景。",
    adding: "正在添加…",
    add: "添加镜头",
  },
  // R-15 第四阶段：镜头的场景。
  shotLocation: {
    label: "场景",
    none: "不指定场景",
    hint: "镜头发生的地方。关键帧会呈现这个场景：它的描述，以及选定后的参考图。",
    preselected: "已按故事页上这一场的场景预先选好。",
    line: "场景：{name}——{detail}",
    withReference: "关键帧会参照它已选定的参考图。",
    textOnly: "还没有选定参考图——关键帧只按它的描述生成。",
  },
  shotCard: {
    saveConnectionError: "无法确认镜头设定是否已保存，可能是网络连接中断了。请重试。",
    saved: "镜头设定已保存。",
    // PO-REVIEW: “they don't guarantee an identical look” —— 不保证样子完全一致。
    keyframeDisclaimer: "关键帧以角色已选定的参考图为参照，但不保证样子完全一致。",
    name: "{scene}，{shot}",
    keyframeApproved: "已选定关键帧",
    // PO-REVIEW: select take 译作「选用」。
    takeSelected: "已选用视频片段",
    characters: "角色：<names></names>",
    noCharacters: "没有角色：关键帧只呈现场景。",
    promptHint: "观众看到的画面：景别、动作、氛围。关键帧和视频片段都按已保存的提示词生成。",
    stale: {
      title: "这个镜头已在别处修改",
      body: "你开始编辑之后，这个镜头的设定在别处被修改过（可能是在另一个标签页）。载入已保存的设定，在此基础上继续编辑——这里未保存的修改会被丢弃。",
      load: "载入已保存的设定",
    },
    save: "保存镜头设定",
    keyframeHint: "视频片段的首帧，按提示词和角色已选定的参考图生成。",
    generateKeyframe: "生成关键帧",
    generateClip: "生成视频片段",
    // PO-REVIEW: 每个镜头的关键帧生成次数上限。
    keyframesLeft: "这个镜头还剩 {left} 次关键帧生成机会（共 {limit} 次）。",
    // PO-REVIEW: 每个镜头的视频片段生成次数上限。
    clipsLeft: "这个镜头还剩 {left} 次视频片段生成机会（共 {limit} 次）。",
    // PO-REVIEW: 积分不足的说明（价格与余额）。
    notEnoughKeyframe: "积分不足：一张关键帧需要 {cost}，你现有 {balance}。",
    // PO-REVIEW: 积分不足的说明（价格与余额）。
    notEnoughClip: "积分不足：这个视频片段需要 {cost}，你现有 {balance}。",
    openStory: "<link>打开故事页面</link>。",
    keyframes: "关键帧：{name}",
    keyframeLabel: "{name} — 关键帧 {number}",
    noKeyframes: "还没有关键帧。",
    approvedKeyframe: "已选定关键帧",
    clipHint: "以已选定的关键帧为首帧的一段 {duration}竖屏视频片段（{audio}）。服务商生成视频片段通常需要几分钟，有时会久得多。",
    takes: "视频片段：{name}",
    noClips: "还没有视频片段。",
    cancelKeyframe: "取消生成关键帧",
    cancelClip: "取消生成视频片段",
    remove: "删除镜头",
    removeHint: "这个镜头还没有生成过任何内容，所以仍然可以删除。",
    take: {
      label: "{name} — 第 {number} 条",
      number: "第 {number} 条",
      download: "下载 {label}",
      downloadButton: "下载",
      selected: "已选用",
      clearSelection: "取消选用",
      useInstead: "改用这一条",
      select: "选用这一条",
    },
  },
  project: {
    // PO-REVIEW: 项目页的 Media 标签页译作「媒体素材」。
    title: "媒体素材",
    description: "为这个项目的故事制作的角色参考图和视频镜头。",
    descriptionLive: "为这个项目的故事制作的角色参考图和视频镜头。角色在各个故事的页面上描述和选定，镜头在各集的页面上制作。",
    readOnly: {
      title: "这里的媒体素材暂时只能查看",
      // PO-REVIEW: 无法开始新的生成、已开始的生成可能等待、未提交的生成可以取消并退还积分。
      body: "你的账号目前无法使用媒体生成，所以不能开始新的生成。已经制作的内容会继续列在这里，已开始的生成可能要等到功能恢复后才会继续。还没有提交给服务商的生成可以取消——取消后会退还积分。",
    },
    shotsReadOnly: {
      title: "这里的镜头暂时只能查看",
      // PO-REVIEW: 未提交的关键帧或视频片段可以取消并退还积分。
      body: "你的账号目前无法使用视频片段功能，所以分集页面不会显示这些镜头。它们会继续列在这里；还没有提交给服务商的关键帧或视频片段可以取消——取消后会退还积分。",
    },
    unreadable: "无法加载这个项目的媒体素材。请刷新页面重试。",
    empty: {
      title: "还没有媒体素材",
      description: "角色参考图在故事页面制作，视频镜头在分集页面制作，做好后会列在这里。打开这个项目的一个故事（见「故事」）开始吧。",
    },
    totals: {
      referencesApproved: "已选定参考图",
      referencesValue: "{approved} / {total}",
      shots: "镜头",
      clipsReady: "已完成的视频片段",
      jobsRunning: "进行中的生成",
      jobsFailed: "失败的生成",
      // PO-REVIEW: “Generations refunded” —— 已退还积分的生成次数。
      jobsRefunded: "已退还积分的生成",
    },
    asOf: "状态为页面加载时的情况。刷新页面可查看最新状态。",
    videoShots: "视频镜头",
    approvedAlt: "{name} — 已选定的参考图",
    noApprovedReference: "还没有选定参考图",
    referenceImages: { one: "{count} 张参考图", other: "{count} 张参考图" },
    takes: { one: "共 {count} 条", other: "共 {count} 条" },
    keyframeApproved: "已选定",
    keyframeNotApproved: "尚未选定",
    takeSelected: "已选用（{duration}）",
    noTake: "尚未选用",
    cancelReference: "：参考图（{name}）",
    cancelKeyframe: "：关键帧（{shot}）",
    cancelClip: "：视频片段（{shot}）",
    // PO-REVIEW: 取消成功的提示（退还积分随后显示在页面上）。
    cancelled: "已取消生成。",
    refund: {
      // PO-REVIEW: “You haven't been charged.”
      notCharged: "没有扣除积分。",
      // PO-REVIEW: “If a charge went through, your credits will be returned.”
      chargeReturned: "如果已经扣除了积分，会退还给你。",
      // PO-REVIEW: “Your credits were refunded.”
      refunded: "积分已退还。",
      // PO-REVIEW: “Your refund is pending.”
      pending: "积分退还处理中。",
    },
    group: {
      currentVersion: "第 {episode} 集 · 第 {version} 版（当前）",
      version: "第 {episode} 集 · 第 {version} 版",
      current: "第 {episode} 集（当前）",
      plain: "第 {episode} 集",
    },
    shotTitle: "第 {scene} 场 · 镜头 {shot}",
    limits: {
      // PO-REVIEW: 显示数量的上限（「仅显示前 N 个」）。
      stories: "仅显示前 {stories} 个有媒体素材的故事，从新到旧排列（取自这个项目最新的 {scan} 个故事）。",
      characters: "仅显示最新的 {count} 个角色。",
      locations: "仅显示参考图最新的 {count} 个场景。",
      shots: "仅显示最新的 {count} 个镜头。",
      details: "生成次数特别多的角色或镜头，部分较早的状态或文件未包含在内。",
      totals: "合计只统计这里显示的内容。",
    },
  },
};
