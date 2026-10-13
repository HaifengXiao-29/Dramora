import { account } from "@/lib/i18n/messages/en/app/account";
import { analyzer } from "@/lib/i18n/messages/en/app/analyzer";
import { billing } from "@/lib/i18n/messages/en/app/billing";
import { common } from "@/lib/i18n/messages/en/app/common";
import { credits } from "@/lib/i18n/messages/en/app/credits";
import { dashboard } from "@/lib/i18n/messages/en/app/dashboard";
import { episodes } from "@/lib/i18n/messages/en/app/episodes";
import { media } from "@/lib/i18n/messages/en/app/media";
import { projects } from "@/lib/i18n/messages/en/app/projects";
import { shell } from "@/lib/i18n/messages/en/app/shell";
import { stories } from "@/lib/i18n/messages/en/app/stories";
import { labels } from "@/lib/i18n/messages/en/labels";
import { plans } from "@/lib/i18n/messages/en/plans";

/**
 * The app's strings (review item R-14, phase 2): everything the signed-in
 * app, the sign-in pages and the checkout returns show. Unlike the public
 * site's namespaces this slice also reaches the browser — the app's root
 * layout hands the request language's copy to AppMessagesProvider
 * (lib/i18n/app-client.tsx), so server and client components read the same
 * strings (lib/i18n/app.ts). The public site never loads it.
 *
 * `labels` and `plans` are the public site's namespaces, shared by reference.
 */
export const enApp = {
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

export type AppMessages = typeof enApp;
