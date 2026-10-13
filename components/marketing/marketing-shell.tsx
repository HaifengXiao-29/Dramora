import { PageViewBeacon } from "@/components/analytics/page-view-beacon";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";
import type { Locale } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { instrumentSerif } from "@/lib/fonts";
import { cn } from "@/lib/utils";

/**
 * The public site's chrome in one language: skip link, header, main, footer
 * and the page-view beacon. Shared by the English root layout (app/(site))
 * and the Chinese one (app/(site-zh)). `theme-studio` scopes the marketing
 * palette and type to these routes; the dashboard and auth pages keep the
 * app theme.
 */
export function MarketingShell({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  const m = getMessages(locale).marketing.shell;
  return (
    <div
      className={cn(
        instrumentSerif.variable,
        "theme-studio dark flex min-h-full flex-1 flex-col bg-background text-foreground",
      )}
    >
      <a
        href="#main"
        className="sr-only z-50 rounded-sm border bg-background text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-3 focus:py-2"
      >
        {m.skipToContent}
      </a>
      <SiteHeader locale={locale} />
      {/* scroll-mt keeps the skip-link target clear of the sticky header. */}
      <main id="main" className="flex-1 scroll-mt-16">
        {children}
      </main>
      <SiteFooter locale={locale} />
      {/* Cookieless, aggregate page-view count (skipped under Global Privacy Control / Do Not Track). */}
      <PageViewBeacon />
    </div>
  );
}
