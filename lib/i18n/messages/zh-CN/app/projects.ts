import type { AppMessages } from "@/lib/i18n/messages/en/app";

/** 中文文案：`app.projects`（与 en/app/projects.ts 键名一致）。项目名称、简介以及拆解报告和故事的标题是数据，按存储内容显示。 */
export const projects: AppMessages["projects"] = {
  list: {
    title: "项目",
    description: "管理你的短剧创意、故事和分集。",
    newProject: "新建项目",
    emptyTitle: "还没有项目",
    emptyDescription: "创建你的第一个短剧项目，开始创作吧。",
    create: "创建项目",
    count: { one: "{count} 个项目", other: "{count} 个项目" },
  },

  new: {
    title: "新建项目",
    description: "开始一部新的短剧制作。这些信息之后都可以修改。",
    submit: "创建项目",
    pending: "正在创建…",
    cancel: "取消",
  },

  notFound: {
    title: "找不到这个项目",
    description: "它可能已被删除，或者你没有访问权限。",
    back: "返回项目列表",
  },

  detail: {
    noGenre: "未设置题材",
    updated: "<time>{date}</time>更新",
    tabs: {
      overview: "概览",
      analyses: "拆解报告",
      stories: "故事",
      episodes: "分集剧本",
      // PO-REVIEW: 「Media」标签页译作「媒体素材」，与媒体区块的标题（media.project.title）一致。
      media: "媒体素材",
    },
    overview: {
      descriptionHeading: "简介",
      noDescription: "还没有简介。点击「编辑」添加。",
      nextStepsHeading: "下一步",
      analyze: { title: "拆解一部短剧", description: "研究参考短剧的钩子、反转和节奏。{cost}。" },
      story: { title: "创建故事", description: "把这个创意发展成故事圣经和分集大纲。{cost}。" },
      detailsHeading: "详情",
      details: {
        genre: "题材",
        status: "状态",
        created: "创建时间",
        lastUpdated: "最后更新",
      },
      notSet: "未设置",
    },
    // PO-REVIEW: 「开始前会显示费用」，与英文一致，没有增加承诺。
    costNote: "{cost}，开始前会显示。",
    analyses: {
      heading: "拆解报告",
      description: "为这个项目拆解的参考短剧，最新的在前。",
      analyze: "为这个项目拆解一部短剧",
      loadFailed: "无法加载这个项目的拆解报告，请刷新页面重试。",
      emptyTitle: "还没有拆解报告",
      emptyDescription: "粘贴你正在研究的短剧的剧本、台词转写稿或剧情梗概，把拆解报告保存在这个项目里。{cost}。",
    },
    stories: {
      heading: "故事",
      description: "这个项目的故事圣经和分集大纲，最新的在前。",
      create: "为这个项目创建故事",
      loadFailed: "无法加载这个项目的故事，请刷新页面重试。",
      emptyTitle: "还没有故事",
      emptyDescription: "写一份简短的创作简报，把它变成故事圣经，再生成逐集的分集大纲。{cost}。",
      episodes: "{count} 集",
      viewAll: "查看全部故事",
    },
    episodes: {
      heading: "分集剧本",
      description: "根据故事的分集大纲写成的逐场剧本，附带拍摄分解。",
      openLatestStory: "打开最新的故事",
      createStory: "为这个项目创建故事",
      loadFailed: "无法加载这个项目的故事，请刷新页面重试。",
      emptyTitle: "还没有分集剧本",
      emptyWithStory: "打开这个项目的任意一个故事（见「故事」），从它的分集大纲里选一集编写剧本。{cost}。",
      emptyWithoutStory: "分集剧本要根据故事的分集大纲来写。请先为这个项目创建故事，再选一集编写剧本。{cost}。",
      // PO-REVIEW: 「开始前会显示费用」，与英文一致，没有增加承诺。
      costNote: "{cost}，开始前会显示。要为其他集编写剧本，请打开对应的故事，在分集大纲里选择那一集。",
      scripted: "已编写 {count} / {total} 集",
      storyLoadFailed: "无法加载这个故事的分集剧本，请刷新页面重试。",
      episode: "第 {number} 集",
      generating: "生成中",
      script: "剧本",
      truncated: "这里只显示这个项目最新几个故事的剧本。较早故事的剧本请到各自的故事页面查看（见「故事」）。",
    },
  },

  card: {
    noDescription: "还没有简介。",
    noGenre: "未设置题材",
    updated: "<time>{date}</time>更新",
    open: "打开",
    openLabel: "打开「{name}」",
  },

  form: {
    name: "名称",
    namePlaceholder: "例如：替嫁新娘",
    description: "简介<optional>（选填）</optional>",
    descriptionPlaceholder: "这部短剧讲的是什么？",
    genre: "题材<optional>（选填）</optional>",
    genrePlaceholder: "选择题材",
    status: "状态",
  },

  editDialog: {
    trigger: "编辑",
    triggerLabel: "编辑「{name}」",
    title: "编辑项目",
    description: "更新这个项目的信息。",
    submit: "保存更改",
    pending: "正在保存…",
    cancel: "取消",
    updated: "项目已更新。",
  },

  deleteDialog: {
    trigger: "删除",
    triggerLabel: "删除「{name}」",
    title: "要删除这个项目吗？",
    // PO-REVIEW: 删除项目时保留其拆解报告、故事和分集剧本（只是不再属于任何项目），且无法撤销——请确认与英文的承诺一致。
    description: "「{name}」将被删除。它的拆解报告、故事和分集剧本会保留在你的账号中，只是不再属于任何项目。此操作无法撤销。",
    cancel: "取消",
    submit: "删除项目",
    pending: "正在删除…",
    failed: "无法删除项目。",
  },
};
