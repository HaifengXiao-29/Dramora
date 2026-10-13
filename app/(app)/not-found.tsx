import type { Metadata } from "next";
import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { localizedPath } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { socialCards } from "@/lib/seo";

/**
 * The 404 page's own head (any unmatched URL, an unknown /tools/<slug>, or a
 * notFound() without a nearer boundary): its title (with the root template's
 * product-name suffix) instead of the home page's, and never indexed — Next.js
 * also adds noindex to 404 responses, this keeps it explicit. In the request's
 * language, with the public site's 404 copy (`site.notFound`).
 */
export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  const m = getMessages(locale).site.notFound;
  return {
    title: m.title,
    description: m.message,
    robots: { index: false, follow: true },
    // Link previews of a missing page shouldn't present it as the home page.
    ...socialCards(m.title, m.message, locale),
  };
}

/** The logo and the home link go to the home page in the page's language. */
export default async function NotFound() {
  const locale = await getRequestLocale();
  const m = getMessages(locale).site.notFound;
  return (
    <main
      id="main"
      className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-24 text-center"
    >
      <Logo locale={locale} />
      <div className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground">404</p>
        <h1 className="text-2xl font-semibold tracking-tight">{m.title}</h1>
        <p className="text-muted-foreground">{m.message}</p>
      </div>
      <Button asChild>
        <Link href={localizedPath(locale, "/")}>{m.home}</Link>
      </Button>
    </main>
  );
}
