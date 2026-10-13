import type { Metadata } from "next";

import { NotFoundContent, notFoundMetadata } from "@/app/(site)/not-found";

/**
 * The Chinese public site's 404 (a notFound() under /zh, e.g. an unknown
 * /zh/tools/<slug>; review item R-14): the English page's head and body in
 * Chinese — its own title with the Chinese template's suffix, never indexed.
 * URLs no route matches get app/global-not-found.tsx.
 */
export const metadata: Metadata = notFoundMetadata("zh-CN");

export default function NotFoundZh() {
  return <NotFoundContent locale="zh-CN" />;
}
