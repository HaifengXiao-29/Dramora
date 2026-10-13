import type { AppMessages } from "@/lib/i18n/messages/en/app";
import { account } from "@/lib/i18n/messages/zh-CN/app/account";
import { analyzer } from "@/lib/i18n/messages/zh-CN/app/analyzer";
import { billing } from "@/lib/i18n/messages/zh-CN/app/billing";
import { common } from "@/lib/i18n/messages/zh-CN/app/common";
import { credits } from "@/lib/i18n/messages/zh-CN/app/credits";
import { dashboard } from "@/lib/i18n/messages/zh-CN/app/dashboard";
import { episodes } from "@/lib/i18n/messages/zh-CN/app/episodes";
import { media } from "@/lib/i18n/messages/zh-CN/app/media";
import { projects } from "@/lib/i18n/messages/zh-CN/app/projects";
import { shell } from "@/lib/i18n/messages/zh-CN/app/shell";
import { stories } from "@/lib/i18n/messages/zh-CN/app/stories";
import { labels } from "@/lib/i18n/messages/zh-CN/labels";
import { plans } from "@/lib/i18n/messages/zh-CN/plans";

/** 应用内的中文文案（与 en/app/index.ts 结构一致）。 */
export const zhCNApp: AppMessages = {
  common,
  labels,
  plans,
  shell,
  account,
  dashboard,
  projects,
  credits,
  billing,
  analyzer,
  stories,
  episodes,
  media,
};
