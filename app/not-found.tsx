import type { Metadata } from "next";
import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { socialCards } from "@/lib/seo";

const TITLE = "Page not found";
const MESSAGE = "The page you're looking for doesn't exist or has moved.";

/**
 * The 404 page's own head (any unmatched URL, an unknown /tools/<slug>, or a
 * notFound() without a nearer boundary): its title (with the root template's
 * product-name suffix) instead of the home page's, and never indexed — Next.js
 * also adds noindex to 404 responses, this keeps it explicit.
 */
export const metadata: Metadata = {
  title: TITLE,
  description: MESSAGE,
  robots: { index: false, follow: true },
  // Link previews of a missing page shouldn't present it as the home page.
  ...socialCards(TITLE, MESSAGE),
};

export default function NotFound() {
  return (
    <main
      id="main"
      className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-24 text-center"
    >
      <Logo />
      <div className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground">404</p>
        <h1 className="text-2xl font-semibold tracking-tight">{TITLE}</h1>
        <p className="text-muted-foreground">{MESSAGE}</p>
      </div>
      <Button asChild>
        <Link href="/">Go home</Link>
      </Button>
    </main>
  );
}
