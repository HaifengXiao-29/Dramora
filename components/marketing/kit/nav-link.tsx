import Link from "next/link";

/**
 * A marketing link. Same-page section links ("#…" / "/#…") render as plain
 * anchors so the browser's native fragment navigation moves keyboard focus
 * with the scroll; other routes use next/link.
 */
export function NavLink({ href, ...props }: React.ComponentProps<"a"> & { href: string }) {
  if (href.startsWith("#") || href.startsWith("/#")) return <a href={href} {...props} />;
  return <Link href={href} {...props} />;
}
