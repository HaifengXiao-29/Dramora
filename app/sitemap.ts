import type { MetadataRoute } from "next";

import { PUBLIC_ROUTES, getSiteUrl } from "@/lib/seo";

/**
 * sitemap.xml: public, indexable routes only (lib/seo.ts PUBLIC_ROUTES), so
 * login, signup, the dashboard, billing, auth and the API are never listed.
 * The home page is the bare origin, matching its canonical URL.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = getSiteUrl();
  return PUBLIC_ROUTES.map(({ path, changeFrequency, priority }) => ({
    url: path === "/" ? siteUrl : `${siteUrl}${path}`,
    changeFrequency,
    priority,
  }));
}
