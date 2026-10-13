import type { Viewport } from "next";

import { RememberLocale } from "@/components/i18n/remember-locale";
import { RootDocument } from "@/components/layout/root-document";
import { STUDIO_COLORS } from "@/lib/config/studio-colors";
import { MessagesProvider } from "@/lib/i18n/client";
import { HTML_LANG } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { rootLayoutMetadataFor } from "@/lib/seo";

import "../globals.css";

/** Site-wide defaults (lib/seo.ts); each Chinese page sets its own Chinese title and description. */
export const generateMetadata = rootLayoutMetadataFor("zh-CN");

export const viewport: Viewport = {
  themeColor: STUDIO_COLORS.stage,
  colorScheme: "dark",
};

/**
 * Root layout of the Chinese public site (/zh/…; review item R-14). Static
 * like the English site. The shell and the Chinese web fonts are in
 * app/(site-zh)/zh/layout.tsx, so the font CSS stays off English pages. A
 * first visit without a language cookie remembers Chinese (RememberLocale).
 */
export default function SiteZhLayout({ children }: { children: React.ReactNode }) {
  return (
    <RootDocument lang={HTML_LANG["zh-CN"]}>
      <MessagesProvider locale="zh-CN" messages={getMessages("zh-CN").client}>
        {children}
        <RememberLocale />
      </MessagesProvider>
    </RootDocument>
  );
}
