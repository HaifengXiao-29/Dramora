import type { Viewport } from "next";

import { LocalePrompt } from "@/components/i18n/locale-prompt";
import { RootDocument } from "@/components/layout/root-document";
import { STUDIO_COLORS } from "@/lib/config/studio-colors";
import { MessagesProvider } from "@/lib/i18n/client";
import { HTML_LANG } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { rootLayoutMetadata } from "@/lib/seo";

import "../globals.css";

/** Site-wide defaults (lib/seo.ts), as in the app shell's root layout. */
export const generateMetadata = rootLayoutMetadata;

export const viewport: Viewport = {
  themeColor: STUDIO_COLORS.stage,
  colorScheme: "dark",
};

/**
 * Root layout of the English public site (today's URLs). Static: the
 * language comes from the URL, never a cookie. The shell is in
 * app/(site)/(shell)/layout.tsx, below this layout's error and not-found
 * pages. A browser that prefers Chinese and has made no choice yet is
 * offered the /zh version ("切换到中文？").
 */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    <RootDocument lang={HTML_LANG.en}>
      <MessagesProvider locale="en" messages={getMessages("en").client}>
        {children}
        <LocalePrompt messages={getMessages("zh-CN").client.i18n.prompt} variant="public" />
      </MessagesProvider>
    </RootDocument>
  );
}
