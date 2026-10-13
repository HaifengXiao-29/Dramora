import { Toaster } from "@/components/ui/sonner";
import { geistMono, geistSans } from "@/lib/root-fonts";

/**
 * The <html> and <body> every root layout renders. The app has one root
 * layout per shell — app/(site) (English public pages), app/(site-zh)
 * (Chinese public pages) and app/(app) (sign-in, dashboard, checkout
 * returns) — so each can set its own `lang` without the static public pages
 * reading a cookie (review item R-14).
 */
export function RootDocument({
  lang,
  fontClassName,
  children,
}: {
  lang: string;
  /** Extra font variables on <html>. */
  fontClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <html
      lang={lang}
      // Lets Next.js disable smooth scrolling during route transitions.
      data-scroll-behavior="smooth"
      className={`${geistSans.variable} ${geistMono.variable}${fontClassName ? ` ${fontClassName}` : ""} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        {children}
        <Toaster position="bottom-right" closeButton />
      </body>
    </html>
  );
}
