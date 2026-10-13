import Link from "next/link";

import { ZH_PREFIX } from "@/lib/i18n/config";

/**
 * Whether a link points at a section of a home page: "#…" on this page, "/#…"
 * (the English home page) or "/zh#…" (the Chinese one, review item R-14).
 */
function isSectionLink(href: string): boolean {
  return href.startsWith("#") || href.startsWith("/#") || href.startsWith(`${ZH_PREFIX}#`);
}

/**
 * A marketing link. Same-page section links ("#…" / "/#…", and "/zh#…" on
 * the Chinese pages) render as plain anchors so the browser's native fragment
 * navigation moves keyboard focus with the scroll; other routes use next/link.
 */
export function NavLink({
  href,
  prefetch,
  ...props
}: React.ComponentProps<"a"> & { href: string; prefetch?: boolean }) {
  if (isSectionLink(href)) return <a href={href} {...props} />;
  return <Link href={href} prefetch={prefetch} {...props} />;
}
