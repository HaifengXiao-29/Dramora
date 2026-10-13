import type { Metadata } from "next";

import { Logo } from "@/components/brand/logo";
import { LocalePrompt } from "@/components/i18n/locale-prompt";
import { getMessages } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { AUTH_PAGE_ROBOTS } from "@/lib/seo";

/**
 * Sign in, sign up and password pages are never indexed. They stay crawlable
 * (robots.txt allows them) so search engines can read this noindex.
 */
export const metadata: Metadata = {
  robots: AUTH_PAGE_ROBOTS,
};

/** The logo names the product and links home in the page's language. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const locale = await getRequestLocale();
  return (
    <div className="flex min-h-full flex-1 flex-col bg-muted/30">
      <header className="px-4 py-6 sm:px-8">
        <Logo locale={locale} />
      </header>
      <main
        id="main"
        className="flex flex-1 items-start justify-center px-4 pt-6 pb-16 sm:items-center sm:pt-0"
      >
        <div className="w-full max-w-sm">{children}</div>
      </main>
      {/* "切换到中文？" for a browser that prefers Chinese and has made no language choice yet. */}
      <LocalePrompt messages={getMessages("zh-CN").client.i18n.prompt} variant="app" />
    </div>
  );
}
