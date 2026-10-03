import type { MetadataRoute } from "next";

import { PRIVATE_PATH_PREFIXES, getSiteUrl } from "@/lib/seo";

/** robots.txt: the public site may be crawled; the app, auth, billing returns and API may not. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: PRIVATE_PATH_PREFIXES,
    },
    sitemap: `${getSiteUrl()}/sitemap.xml`,
  };
}
