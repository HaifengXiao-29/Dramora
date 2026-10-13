import { enApp } from "@/lib/i18n/messages/en/app";
import { enClient } from "@/lib/i18n/messages/en/client";
import { marketing } from "@/lib/i18n/messages/en/marketing";
import { tools } from "@/lib/i18n/messages/en/tools";
import { labels } from "@/lib/i18n/messages/en/labels";
import { release } from "@/lib/i18n/messages/en/release";
import { home } from "@/lib/i18n/messages/en/home";
import { samples } from "@/lib/i18n/messages/en/samples";
import { site } from "@/lib/i18n/messages/en/site";
import { plans } from "@/lib/i18n/messages/en/plans";

/**
 * The English dictionary: the source of every user-visible string and the
 * shape the Chinese one must match (type Messages). One file per namespace.
 */
export const en = {
  client: enClient,
  marketing,
  tools,
  labels,
  release,
  home,
  samples,
  site,
  plans,
  /** The app's strings (lib/i18n/app.ts); unlike the rest, they reach the browser. */
  app: enApp,
};

export type Messages = typeof en;
