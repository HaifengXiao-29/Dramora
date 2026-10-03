import type { Viewport } from "next";

import { PageViewBeacon } from "@/components/analytics/page-view-beacon";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";
import { STUDIO_COLORS } from "@/lib/config/studio-colors";
import { instrumentSerif } from "@/lib/fonts";
import { cn } from "@/lib/utils";

export const viewport: Viewport = {
  themeColor: STUDIO_COLORS.stage,
  colorScheme: "dark",
};

/**
 * Public site shell. `theme-studio` scopes the marketing palette and type to
 * these routes; the dashboard and auth pages keep the app theme.
 */
export default function MarketingLayout({ children }: LayoutProps<"/">) {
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
        Skip to content
      </a>
      <SiteHeader />
      {/* scroll-mt keeps the skip-link target clear of the sticky header. */}
      <main id="main" className="flex-1 scroll-mt-16">
        {children}
      </main>
      <SiteFooter />
      {/* Cookieless, aggregate page-view count (skipped under Global Privacy Control / Do Not Track). */}
      <PageViewBeacon />
    </div>
  );
}
