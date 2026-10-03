import { serializeJsonLd } from "@/lib/seo";

/** A page's structured data (built in lib/seo.ts), as an inline JSON-LD script. */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
