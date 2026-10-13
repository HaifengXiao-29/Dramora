import type { MetadataRoute } from "next";

import { PUBLIC_ROUTES, getSiteUrl, languageAlternates } from "@/lib/seo";

/**
 * sitemap.xml: public, indexable routes only (lib/seo.ts PUBLIC_ROUTES — the
 * home page, the tools index and each published tool page, in English and
 * under /zh in Chinese), so login, signup, the dashboard, billing, auth and
 * the API are never listed. Each URL matches its page's canonical; the home
 * page is the bare origin. Every entry lists its hreflang alternates
 * (absolute: the sitemap doesn't resolve against metadataBase), x-default
 * included (R-14).
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = getSiteUrl();
  const absolute = (path: string) => (path === "/" ? siteUrl : `${siteUrl}${path}`);
  return PUBLIC_ROUTES.map(({ path, base, changeFrequency, priority }) => ({
    url: absolute(path),
    changeFrequency,
    priority,
    alternates: {
      languages: Object.fromEntries(Object.entries(languageAlternates(base)).map(([lang, href]) => [lang, absolute(href)])),
    },
  }));
}
