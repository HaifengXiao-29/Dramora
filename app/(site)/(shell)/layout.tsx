import { MarketingShell } from "@/components/marketing/marketing-shell";

/**
 * The English public pages' shell (header, main, footer, page-view beacon).
 * Below the root layout, so app/(site)/error.tsx and not-found.tsx replace
 * the whole shell with a page of their own, as before the shells were split
 * (the Chinese site does the same: app/(site-zh)/zh/layout.tsx).
 */
export default function SiteShellLayout({ children }: { children: React.ReactNode }) {
  return <MarketingShell locale="en">{children}</MarketingShell>;
}
