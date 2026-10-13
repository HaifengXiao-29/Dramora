import type { Metadata, ResolvingMetadata } from "next";
import { unstable_rethrow } from "next/navigation";

import { RootDocument } from "@/components/layout/root-document";
import { MessagesProvider } from "@/lib/i18n/client";
import { DEFAULT_LOCALE, HTML_LANG } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { buildRootMetadata, carriedSocialImages } from "@/lib/seo";

import "../globals.css";

/**
 * Root layout of the app shell: sign-in and password pages, the dashboard
 * and checkout returns. Site-wide defaults (lib/seo.ts): metadataBase, the
 * title template, and the Open Graph and Twitter cards every page inherits —
 * with the file-based opengraph-image — unless it sets its own.
 */
export async function generateMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  // The request's language; English if it can't be read (the defaults must never go missing).
  const locale = await getRequestLocale().catch((error: unknown) => {
    unstable_rethrow(error);
    return DEFAULT_LOCALE;
  });
  return buildRootMetadata(await carriedSocialImages(parent), locale);
}

/**
 * The language is the request's (lib/i18n/request.ts: profile, else the
 * NEXT_LOCALE cookie, else English), so these pages render on demand — they
 * did already, except sign-up. Chinese app pages use the system's Chinese
 * fonts (app/globals.css): this one layout serves both languages, and its CSS
 * can't vary by language, so the Noto web fonts would weigh on every English
 * page too — they load only on the Chinese public site.
 */
export default async function AppRootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getRequestLocale();
  return (
    <RootDocument lang={HTML_LANG[locale]}>
      <MessagesProvider locale={locale} messages={getMessages(locale).client}>
        {children}
      </MessagesProvider>
    </RootDocument>
  );
}
