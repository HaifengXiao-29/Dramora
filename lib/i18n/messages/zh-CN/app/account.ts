import type { AppMessages } from "@/lib/i18n/messages/en/app";

/** 中文文案：`app.account`（与 en/app/account.ts 键名一致）。 */
export const account: AppMessages["account"] = {
  fields: {
    email: "邮箱",
    password: "密码",
    // PO-REVIEW: 密码长度下限（{count} 来自 lib/validation/auth.ts），措辞是否合适
    passwordHint: "至少 {count} 个字符。",
  },
  signIn: "登录",
  signOut: "退出登录",
  signingOut: "正在退出登录…",
  login: {
    heading: "欢迎回来",
    description: "登录后继续处理你的项目。",
    confirmationFailed: "这个确认链接无效或已过期。请重新登录或注册。",
    forgotPassword: "忘记密码？",
    submitting: "正在登录…",
    footer: "还没有账号？<link>注册</link>",
  },
  signup: {
    title: "创建你的账号",
    description: "开始管理你的短剧项目。",
    submit: "创建账号",
    submitting: "正在创建账号…",
    footer: "已有账号？<link>登录</link>",
  },
  forgotPassword: {
    title: "重置密码",
    description: "输入注册时使用的邮箱，我们会把设置新密码的链接发给你。",
    footer: "想起密码了？<link>登录</link>",
    linkExpired: "这个密码重置链接无效或已过期，也可能是在另一个浏览器中打开的。请在下方重新申请一个。",
    submit: "发送重置链接",
    submitting: "正在发送链接…",
    sendAnother: "重新发送链接",
  },
  resetPassword: {
    title: "设置新密码",
    unavailable: "暂时无法重置密码。",
    backToSignIn: "返回登录",
    descriptionWithEmail: "为 {email} 设置新密码。",
    description: "为你的账号设置新密码。",
    // PO-REVIEW: 取消重置会让这个浏览器退出登录（重置页唯一的另一个出口），不保留旧会话
    cancel: "暂时不改？<button>取消并退出登录</button>",
    requestNewLink: "重新申请重置链接",
    newPassword: "新密码",
    confirmPassword: "确认新密码",
    submit: "保存新密码",
    submitting: "正在保存…",
  },
  notConfigured: {
    title: "登录功能尚未配置",
    message: "暂时无法登录，请稍后再试。",
    // 仅在开发环境显示：环境变量名和文件名保持原样（README 的「Supabase Setup」一节）。
    devHint: "请在 <code>{file}</code> 中设置 <code>{url}</code> 和 <code>{key}</code>，然后重启开发服务器。详见 README 中的 Supabase 配置说明。",
  },
  settings: {
    title: "设置",
    description: "管理你的个人资料和账号。",
    profile: {
      title: "个人资料",
      description: "你在应用里显示的信息。",
    },
    account: {
      title: "账号",
      memberSince: "注册于 <time>{date}</time>。",
      session: "你当前的登录会话。",
      resetWithEmail: "通过发送到 <email>{email}</email> 的重置链接修改密码。",
      reset: "通过发送到你邮箱的重置链接修改密码。",
      resetButton: "重置密码",
      // PO-REVIEW: 退出登录作用于该账号在所有设备上的会话（logout() 是全局退出），不只是这台设备
      signOutWithEmail: "让 <email>{email}</email> 在你的所有设备上退出登录。",
      // PO-REVIEW: 同上，全局退出登录
      signOut: "在你的所有设备上退出登录。",
    },
    preferences: {
      title: "偏好设置",
      badge: "即将推出",
      // PO-REVIEW: 对未上线功能的预告，与英文一样只说「将在这里提供」，不承诺时间
      description: "通知、外观和项目默认设置将在这里提供。",
    },
  },
  profileForm: {
    displayName: "显示名称",
    displayNamePlaceholder: "我们该怎么称呼你？",
    displayNameHint: "在应用中显示。留空则使用你的邮箱地址。",
    emailHint: "登录邮箱无法在这里修改。",
    submit: "保存更改",
    submitting: "正在保存…",
    updated: "个人资料已更新。",
    updateFailed: "个人资料更新失败。",
  },
};
