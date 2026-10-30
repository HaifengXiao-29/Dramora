# Simplified Chinese glossary (zh-CN)

The fixed terms for Dramora's Chinese interface (review item R-14). Use them
everywhere — pages, metadata, errors, toasts — so later work stays
consistent. `tests/i18n-dictionaries.test.ts` checks the most important
ones. A term not listed here: write what a short-drama creator would say,
and mark the string `// PO-REVIEW` in the dictionary if unsure.

Status: **PO** = the Product Owner's term; **approved** = proposed by the
implementer and approved by the PO (2026-10-11).

## Product and tools

| English | 简体中文 | Status | Notes |
|---|---|---|---|
| credits | 积分 | PO | Never 点数 / 信用点. "10 credits" → "10 积分". |
| Drama Analyzer | 剧集拆解 | PO | The tool. |
| Story Generator | 故事生成 | PO | The tool. |
| Episode Generator | 分集编剧 | PO (2026-10-11) | The tool. Not 分集剧本 (that is the result). |
| episode script | 分集剧本 | PO | The generated script only. |
| story bible | 故事圣经 | PO | |
| episode outline | 分集大纲 | PO | |
| production breakdown | 拍摄分解 | PO | |
| hook | 钩子 | PO | |
| cliffhanger | 悬念 | PO | |
| reversal | 反转 | PO | |
| scene | 场 / 场次 | PO | "Scene 3" → "第 3 场". |
| regenerate | 重新生成 | PO | |
| version history | 版本记录 | PO | |
| project | 项目 | PO | |
| plan | 套餐 | PO | |
| Free / Creator / Pro / Studio | 免费版 / 创作者版 / 专业版 / 工作室版 | PO | Plan names. Stripe product names stay English (Stripe has no per-language names). |
| character reference | 角色参考图 | PO | |
| first frame | 首帧 | PO | |
| image-to-video | 图生视频 | PO | |
| take | 第 N 条 | PO (2026-10-11) | e.g. "Take 2" → "第 2 条". |
| simulated | 模拟 | PO | |
| analysis (the result) | 拆解报告 | approved | |
| keyframe · shot · clip | 关键帧 · 镜头 · 视频片段 | approved | |
| refund (credits returned) | 退还积分 | approved | |

## Writing terms introduced in Phase 1 (proposed — PO review)

| English | 简体中文 | Status | Notes |
|---|---|---|---|
| logline | 一句话梗概 | proposed | |
| premise | 核心设定 | proposed | |
| season arc | 整季故事弧 | proposed | |
| direction (a regeneration note) | 创作方向 | proposed | |
| brief (story inputs) | 创作简报 | proposed | Alternatives: 故事信息, 创作需求. |
| delivery notes | 表演提示 | proposed | |
| visual and audio direction | 画面与声音指示 | proposed | |
| transcript (a source kind) | 台词转写稿 | proposed | Alternative: 字幕稿. |
| synopsis | 剧情梗概 | proposed | |
| Short-drama app (a platform) | 短剧应用 | proposed | |
| genre | 题材 | proposed | Not 类型. |
| account | 账号 | proposed | Not 账户. |
| card (payment) | 银行卡 | proposed | |
| optional | 选填 | proposed | |
| How it works (section) | 工作流程 | proposed | Tool pages: 使用流程. |

## Terms introduced in Phase 2 — the app (proposed — PO review)

Chosen by the Phase 2 translators and editors (2026-10-13) so the app reads
the same everywhere; the dictionaries mark the doubtful ones `// PO-REVIEW`.

| English | 简体中文 | Status | Notes |
|---|---|---|---|
| credit history | 积分记录 | proposed | Same as the public site. |
| Welcome credits (ledger) | 注册赠送积分 | proposed | Same as the public site's sample ledger. |
| Not charged / Refund pending | 未扣积分 / 退还处理中 | proposed | All tools and media. |
| run (an AI run) | 任务 | proposed | "Failed runs are refunded" → 失败的任务会自动退还积分. |
| Version N | 第 N 版 | proposed | Also 当前版本 (current version). |
| Episode N (page, breadcrumb) | 第 N 集 | proposed | |
| Story (breadcrumb) / Stories (nav) | 故事详情 / 故事 | proposed | The nav names the section, not the tool (故事生成). |
| outline entry | 单集大纲 | proposed | The regenerate button says 本集大纲. |
| Format (episode count + length) | 篇幅 | proposed | |
| status reversal | 身份反转 | proposed | Alternative 地位反转. |
| retention mechanism | 留存机制 | proposed | |
| reveal | 揭示 | proposed | |
| arc (character) | 成长弧线 | proposed | |
| Characters (section) | 人物 | proposed | One character: 角色. |
| Edited by you | 已手动编辑 | proposed | |
| visual / audio direction | 画面指示 / 声音指示 | proposed | |
| approve (a reference image, a keyframe) | 选定 | proposed | |
| select (a take) | 选用 | proposed | |
| provider (image / video service) | 服务商 | proposed | |
| shot direction | 镜头设定 | proposed | |
| prompt | 提示词 | proposed | |
| Media (project tab) | 媒体素材 | proposed | |
| Getting started guide | 快速上手 / 入门指南 | proposed | Heading / in sentences. |
| Optional (a step) | 可选 | proposed | Fields keep 选填. |
| Checkout complete / canceled | 结账完成 / 已取消结账 | proposed | |
| billing period / billed | 计费周期 / 计费 | proposed | Credits are 扣除; money is 计费. |
| scheduled change | 已安排的套餐变更 | proposed | |
| Skip to content | 跳到主要内容 | proposed | |
| Breadcrumb (screen reader) | 页面路径 | proposed | |
| Coming soon | 即将推出 | proposed | |

## Terms introduced with the visual bible (R-15, proposed — PO review)

Phase 1 (character looks drafted with AI on the story page). The dictionary
marks them `// PO-REVIEW` (lib/i18n/messages/zh-CN/app/media.ts, `looks`).

| English | 简体中文 | Status | Notes |
|---|---|---|---|
| look (a character's appearance, wardrobe and traits) | 造型 | proposed | |
| draft looks (with AI) | AI 起草造型 | proposed | One character: AI 起草造型; again: AI 重新起草. |
| AI suggestion | AI 建议 | proposed | Not 草稿 (a story's draft state). |
| use (a suggestion) | 采用 | proposed | Distinct from 选定 (approve) and 选用 (select a take). "Use all" → 全部采用; "Replace with suggestion" → 用建议替换. |
| default wardrobe | 默认服装 | proposed | The profile field stays 服装. |
| consistent traits | 固定特征 | proposed | Already the profile field's label (Phase 2). |

Phase 2 (locations on the story page; lib/i18n/messages/zh-CN/app/media.ts,
`locations`, marked `// PO-REVIEW`):

| English | 简体中文 | Status | Notes |
|---|---|---|---|
| location (a place the story's scenes happen in) | 场景 | PO | The section is 角色与场景 (Characters & locations); its subsections 角色 / 场景. |
| the script's location field | 地点 | PO | What a scene's heading says (e.g. 第 2 场 · 苏家宴会厅 · 夜): the script's own text, never translated. |
| scene | 场 / 场次 | PO | Unchanged: "Episode 2 · Scene 3" → 第 2 集 · 第 3 场. |
| extract locations (with AI) | 提取场景 | proposed | Again: 重新提取. |
| map (a scene to a location) | 对应 | proposed | "N scenes not mapped yet" → N 场还没有对应场景; the list "Not mapped yet" → 尚未对应. |
| based on an earlier script (outdated mapping) | 基于旧版剧本 | proposed | The card's list: 来自旧版剧本. |
| kept from the earlier script (carried) | 沿用旧版剧本 | proposed | |
| merge (locations) | 合并 | proposed | "Merge into…" → 合并到…. |
| move (a scene) | 移到 | proposed | "Move to…" → 移到…. |
| No location | 不指定场景 | proposed | |
| day / night notes | 日景说明 / 夜景说明 | proposed | |

**场景 / 场次 rule.** 场景 means a location only; a script's scene is 场 /
场次. The two strings that used 场景 for "scene" now say 场次 (the analyzer's
场次密度 and the public tool page's 场次和信息密度, `// PO-REVIEW`); the
keyframe hint 关键帧只呈现场景 ("the keyframe shows the scene only") stays — it
reads as "only the setting". `tests/i18n-terms.test.ts` enforces it: a
Chinese message whose English says "scene" but not "location", "setting" or
"place" must not contain 场景, except the messages on its allow-list (each
with its reason).

Writing rules the app adds:

- **Names inside Chinese sentences** are quoted with 「」 (重新生成「Mara」？),
  which also avoids a missing space next to Latin names.
- **Dates:** "Updated {date}" is 「{date}更新」 with relative dates (3 小时前更新)
  and 「更新于 {date}」 with absolute times (更新于 2026年10月2日 21:30 UTC).
- **Server messages** (errors, notices, validation) are still English until
  Phase 3; Chinese templates that embed one don't add spaces around it.

## Account and app

| English | 简体中文 | Status |
|---|---|---|
| Sign in | 登录 | approved |
| Sign up | 注册 | approved |
| Sign out | 退出登录 | approved |
| Dashboard | 工作台 | approved |
| Settings | 设置 | approved |
| Billing | 账单与套餐 | approved |
| Language | 语言 | approved |

## Writing rules

- **Audience.** Natural Simplified Chinese for short-drama creators, not a
  literal translation. Keep sentences short.
- **Punctuation.** Use full-width punctuation in Chinese text: ，。？！：；（）、
  and 「」 or “” for quotes. Use 、 between list items, and 和 / 或 before the
  last one. Half-width punctuation is fine inside Latin text, numbers and code.
- **Numbers.** Put a space between Chinese and Arabic numerals or Latin words:
  每月 1,000 积分, 第 3 场, 支持 TikTok. Numbers always come from
  configuration placeholders, never written into the string.
- **Prices.** Prices stay in US dollars, shown as `US$19 / 月` (never ¥).
- **Times.** Times are UTC and labelled as such: 每天 UTC 0 点.
- **Names.** Proper nouns stay as they are: TikTok, YouTube Shorts,
  Instagram Reels, Stripe, Google. The product name is the placeholder
  `[品牌名]` until the PO decides on one — never invent a Chinese brand name.
- **AI output.** AI output keeps the language the user writes in. The UI
  never promises Chinese output.
- **Promises.** Billing, refund and "not charged" sentences must say exactly
  what the English says, no more. Mark every such string `// PO-REVIEW`
  until the PO has read it.
- **Examples.** Placeholders and sample content use natural Chinese examples
  (names, places, premises), not literal translations of the English ones.
