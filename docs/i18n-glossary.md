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
