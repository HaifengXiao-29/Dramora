import type { Metadata } from "next";
import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { DEFAULT_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { socialCards } from "@/lib/seo";

/**
 * The 404 page's own head in a language (any unmatched URL, an unknown
 * /tools/<slug>, or a notFound() without a nearer boundary): its title (with
 * the root template's product-name suffix) instead of the home page's, and
 * never indexed — Next.js also adds noindex to 404 responses, this keeps it
 * explicit. Also used by app/(site-zh)/not-found.tsx and app/global-not-found.tsx.
 */
export function notFoundMetadata(locale: Locale): Metadata {
  const m = getMessages(locale).site.notFound;
  return {
    title: m.title,
    description: m.message,
    robots: { index: false, follow: true },
    // Link previews of a missing page shouldn't present it as the home page.
    ...socialCards(m.title, m.message, locale),
  };
}

export const metadata: Metadata = notFoundMetadata(DEFAULT_LOCALE);

/**
 * The 404 page's body in a language; the logo and the home link go to that
 * language's home page. It is the whole page (it replaces the site's shell),
 * so it is the page's <main>.
 */
export function NotFoundContent({ locale }: { locale: Locale }) {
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

/** A notFound() in the English public site: the page replaces the shell, as before. */
export default function NotFound() {
  return <NotFoundContent locale={DEFAULT_LOCALE} />;
}
