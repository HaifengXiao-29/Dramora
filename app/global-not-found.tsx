import type { Metadata } from "next";
import Link from "next/link";

import { NotFoundContent, metadata as notFoundMetadata } from "@/app/(site)/not-found";
import { RootDocument } from "@/components/layout/root-document";
import { Button } from "@/components/ui/button";
import { localizedPath } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { buildRootMetadata, pageTitle } from "@/lib/seo";

import "./globals.css";

/**
 * The 404 for a URL no route matches. With one root layout per shell
 * (components/layout/root-document.tsx) there is no single layout to compose
 * it from, so Next.js renders this file on its own (experimental
 * globalNotFound, next.config.ts): it brings its own document, styles and
 * the site-wide metadata. A notFound() inside a shell still uses that
 * shell's not-found.tsx.
 *
 * Bilingual (review item R-14): the URL says nothing about the language, so
 * the English page comes first, unchanged, then the same message in Chinese
 * with a link to the Chinese home page.
 */
export const metadata: Metadata = {
  ...buildRootMetadata(),
  ...notFoundMetadata,
  // No layout template applies here: the product-name suffix is added directly.
  title: { absolute: pageTitle(String(notFoundMetadata.title)) },
  // No social image, as before the shells were split (the 404's own cards replaced the root's, image
  // included); `images: []` keeps the root's file-based opengraph-image off.
  openGraph: { ...notFoundMetadata.openGraph, images: [] },
  twitter: { ...notFoundMetadata.twitter, images: [] },
};

export default function GlobalNotFound() {
  const zh = getMessages("zh-CN").site.notFound;
  return (
    <RootDocument lang="en">
      <NotFoundContent locale="en" />
      <section
        lang="zh-CN"
        aria-labelledby="not-found-zh"
        className="flex flex-col items-center gap-4 border-t px-4 py-10 text-center"
      >
        <div className="space-y-2">
          <h2 id="not-found-zh" className="text-lg font-semibold tracking-tight">
            {zh.title}
          </h2>
          <p className="text-muted-foreground">{zh.message}</p>
        </div>
        <Button asChild variant="outline">
          <Link href={localizedPath("zh-CN", "/")} hrefLang="zh-CN">
            {zh.otherHome}
          </Link>
        </Button>
      </section>
    </RootDocument>
  );
}
