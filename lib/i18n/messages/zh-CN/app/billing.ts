import type { AppMessages } from "@/lib/i18n/messages/en/app";

/** 中文文案：`app.billing`（与 en/app/billing.ts 键名一致）。套餐名称、价格和计费政策见 `plans` 命名空间。 */
export const billing: AppMessages["billing"] = {
  sentences: "{first}{second}",
  // PO-REVIEW: 订阅状态的名称（试用中、逾期未付、未付款、付款未完成等）。
  statuses: {
    trialing: "试用中",
    active: "生效中",
    past_due: "逾期未付",
    canceled: "已取消",
    unpaid: "未付款",
    incomplete: "付款未完成",
    incomplete_expired: "已过期",
    paused: "已暂停",
  },
  describe: {
    // PO-REVIEW: 订阅结束的日期。
    endedOn: "已于 {date} 结束",
    ended: "已结束",
    // PO-REVIEW: 首次付款尚未完成。
    firstPaymentPending: "首次付款尚未完成。",
    // PO-REVIEW: 付款失败时的提示（更新付款方式以保留套餐）。
    paymentFailed: "有一笔付款未成功。请更新付款方式，以保留你的套餐。",
    // PO-REVIEW: 订阅暂停时的提示（添加付款方式即可恢复）。
    paused: "已暂停——添加付款方式即可恢复。",
    // PO-REVIEW: 订阅取消的日期。
    cancelsOn: "你的订阅将于 {date} 取消。",
    // PO-REVIEW: 预定的套餐变更及其日期。
    changesOn: "将于 {date} 变更为{plan}",
    // PO-REVIEW: 续订日期。
    renewsOn: "将于 {date} 续订",
    active: "生效中",
  },
  // PO-REVIEW: 账单页的价格格式（US$49 / 月）。
  pricePerMonth: "{price} / 月",
  // PO-REVIEW: 套餐变更后的每月积分（例如「每月 1,000 积分」）。
  creditsEachMonth: "每月 {count} 积分",
  page: {
    title: "账单与套餐",
    description: "你的套餐、积分和订阅。",
    loadFailedTitle: "无法加载你的订阅",
    loadFailedBody: "订阅加载完成前无法更换套餐。请稍后刷新页面。",
    paymentProblemTitle: "付款出现问题",
    // PO-REVIEW: 付款出现问题时积分仍可使用。
    paymentProblemBody: "{status}你的积分仍可继续使用。",
    updatePaymentMethod: "更新付款方式",
    unknownPlanTitle: "无法将你的订阅对应到套餐",
    // PO-REVIEW: 订阅仍有效并照常计费，但价格不属于当前任何套餐；请联系客服处理。
    unknownPlanBody: "你的订阅仍然有效，并照常计费，但它的价格不属于当前任何套餐。请联系客服，以便我们处理。",
    notConfiguredTitle: "付费套餐暂未开放",
    // PO-REVIEW: 未开放付费套餐时可继续使用免费版，不会产生任何费用。
    notConfiguredBody: "当前环境尚未设置账单功能。所有账号都可以继续使用{free}，不会产生任何费用。",
    currentPlan: "当前套餐",
    unavailable: "暂不可用",
    unrecognizedPlan: "无法识别的套餐",
    // PO-REVIEW: 订阅暂停期间套餐积分暂停发放，恢复后继续。
    creditsResumeOnResume: "订阅恢复后，套餐积分将恢复发放。",
    // PO-REVIEW: 付款问题期间套餐积分暂停发放，解决后继续。
    creditsResumeOnPayment: "付款问题解决后，套餐积分将恢复发放。",
    // PO-REVIEW: 套餐积分额度的说法。
    allowance: "套餐额度：{allowance}。",
    credits: "积分",
    available: "可用",
    viewHistory: "查看积分记录",
    subscriptionTitle: "{plan}订阅",
    yourSubscription: "你的订阅",
    // PO-REVIEW: 取消订阅后到期前仍保有套餐和积分，之后转为免费版。
    keepUntilCanceled: "在此之前，你仍可使用{plan}和你的积分，之后将转为{free}。",
    // PO-REVIEW: 降级生效前仍保有当前套餐和全部积分。
    keepUntilChange: "在此之前，你仍可使用{plan}和全部积分。",
    manageBilling: "管理账单",
    keepPlan: "保留{plan}",
    keepSubscription: "保留订阅",
    saving: "正在保存…",
    plansTitle: "套餐",
  },
  cancel: {
    trigger: "取消订阅",
    title: "要取消订阅吗？",
    // PO-REVIEW: 取消订阅的后果（到期前保有套餐和积分、之后转为免费版、不会再扣费）。
    planUntilDate: "在 {date} 之前，你仍可使用{plan}和全部积分，之后将转为{free}。此后不会再向你收费。",
    // PO-REVIEW: 同上（日期未知时：本计费周期结束）。
    planUntilPeriodEnd: "在本计费周期结束前，你仍可使用{plan}和全部积分，之后将转为{free}。此后不会再向你收费。",
    // PO-REVIEW: 同上（套餐未知时：当前套餐）。
    untilDate: "在 {date} 之前，你仍可使用当前套餐和全部积分，之后将转为{free}。此后不会再向你收费。",
    // PO-REVIEW: 同上（套餐和日期都未知时）。
    untilPeriodEnd: "在本计费周期结束前，你仍可使用当前套餐和全部积分，之后将转为{free}。此后不会再向你收费。",
    // PO-REVIEW: 取消订阅会撤销已安排的套餐变更。
    removesScheduledChange: "你已安排的套餐变更（改为{plan}）将被撤销。",
    confirm: "取消订阅",
    pending: "正在取消…",
    dismiss: "返回",
  },
  planAction: {
    current: "当前套餐",
    // PO-REVIEW: 已安排的套餐变更的生效日期。
    startsOn: "将于 {date} 生效",
    startsNextPeriod: "下个计费周期生效",
    unavailable: "不可用",
    upgrade: "升级到{plan}",
  },
  planCard: {
    allowance: "套餐额度",
    features: {
      workspace: "项目工作区",
      // PO-REVIEW: 免费版的注册赠送积分（Welcome credits），与积分记录的类型名「注册赠送积分」一致。
      welcomeCredits: "注册赠送积分，用于体验 AI 功能",
      allFeatures: "全部功能",
      // PO-REVIEW: 付费套餐每月发放积分（Credits renew every month）。
      monthlyCredits: "每月发放新积分",
    },
  },
  planChange: {
    upgradeTrigger: "升级到{plan}",
    switchTrigger: "切换到{plan}",
    upgradeTitle: "要升级到{plan}吗？",
    switchTitle: "要切换到{plan}吗？",
    // PO-REVIEW: 升级立即生效、今天按比例收取本周期剩余费用、之后的月费、付款确认后添加本周期额外积分。
    upgradeBody:
      "{plan}立即生效。今天将按比例收取本计费周期剩余时间的费用，此后按 {price} 计费。付款确认后，本周期的额外积分会添加到你的账号。",
    // PO-REVIEW: 降级在日期前保有当前套餐和全部积分，之后的月费和积分。
    switchBodyDate: "在 {date} 之前，你仍可使用{current}和全部积分。此后你将支付 {price}，并获得{credits}。",
    // PO-REVIEW: 同上（日期未知时：本计费周期结束）。
    switchBodyPeriodEnd: "在本计费周期结束前，你仍可使用{current}和全部积分。此后你将支付 {price}，并获得{credits}。",
    // PO-REVIEW: 新的变更会替换已安排的变更。
    replacesScheduledChange: "这会替换你已安排的套餐变更（改为{plan}）。",
    // PO-REVIEW: 「升级并付款」按钮。
    upgradeConfirm: "升级并付款",
    switchConfirmDate: "于 {date} 切换",
    switchConfirmRenewal: "续订时切换",
    upgradePending: "正在升级…",
    switchPending: "正在安排…",
  },
  confirmDismiss: "取消",
  redirecting: "正在跳转…",
  refresh: {
    label: "刷新状态",
    pending: "正在刷新…",
    done: "账单状态已刷新。",
    failed: "无法刷新账单状态，请重试。",
  },
  checkout: {
    successTitle: "结账完成",
    canceledTitle: "已取消结账",
    // PO-REVIEW: 「未开通订阅，也没有收费」的承诺。
    notCharged: "没有开通任何订阅，也没有向你收费。",
    backToBilling: "返回账单与套餐",
    readyTitle: "你已订阅{plan}",
    // PO-REVIEW: 订阅已生效；付款确认后每月积分立即到账。
    readyBody: "你的订阅已生效。付款一经确认，每月积分就会到账。",
    openTitle: "结账尚未完成",
    expiredTitle: "此次结账已过期",
    // PO-REVIEW: 「未开通订阅，也没有收费」的承诺，以及可以在账单与套餐页重新选择套餐。
    notChargedChooseAgain: "没有开通任何订阅，也没有向你收费。你可以在「账单与套餐」中重新选择套餐。",
    pendingTitle: "正在确认你的订阅",
    pendingBody: "我们正在等待 Stripe 确认你的付款，通常只需几秒钟。",
    slowTitle: "这次用时比平常长",
    // PO-REVIEW: 「不会重复收费」的承诺。
    slowBody: "Stripe 确认付款后，你的订阅会立即显示在「账单与套餐」页面。不会重复向你收费。",
    goToBilling: "前往账单与套餐",
    viewCredits: "查看积分",
  },
};
