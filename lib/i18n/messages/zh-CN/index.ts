import type { Messages } from "@/lib/i18n/messages/en";
import { zhCNApp } from "@/lib/i18n/messages/zh-CN/app";
import { zhCNClient } from "@/lib/i18n/messages/zh-CN/client";
import { marketing } from "@/lib/i18n/messages/zh-CN/marketing";
import { tools } from "@/lib/i18n/messages/zh-CN/tools";
import { labels } from "@/lib/i18n/messages/zh-CN/labels";
import { release } from "@/lib/i18n/messages/zh-CN/release";
import { home } from "@/lib/i18n/messages/zh-CN/home";
import { samples } from "@/lib/i18n/messages/zh-CN/samples";
import { site } from "@/lib/i18n/messages/zh-CN/site";
import { plans } from "@/lib/i18n/messages/zh-CN/plans";

/** 简体中文词典：与英文词典结构完全一致（docs/i18n-glossary.md 统一用词）。 */
export const zhCN: Messages = {
  client: zhCNClient,
  marketing,
  tools,
  labels,
  release,
  home,
  samples,
  site,
  plans,
  app: zhCNApp,
};
