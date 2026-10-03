import type { MetadataRoute } from "next";

import { PUBLIC_ROUTES, getSiteUrl } from "@/lib/seo";

/**
 * sitemap.xml: public, indexable routes only (lib/seo.ts PUBLIC_ROUTES — the
 * home page, the tools index and each published tool page), so login, signup,
 * the dashboard, billing, auth and the API are never listed. Each URL matches
 * its page's canonical; the home page is the bare origin.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = getSiteUrl();
  return PUBLIC_ROUTES.map(({ path, changeFrequency, priority }) => ({
    url: path === "/" ? siteUrl : `${siteUrl}${path}`,
    changeFrequency,
    priority,
  }));
}
