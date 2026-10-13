import { ToolPageContent, toolPageMetadata, toolStaticParams } from "@/components/marketing/pages/tool-page-content";

/** Only published tools (every stage live) have a page; any other slug is a 404. */
export const dynamicParams = false;

export const generateStaticParams = toolStaticParams;

export const generateMetadata = toolPageMetadata("en");

/** A tool's product page in English (components/marketing/pages/tool-page-content.tsx). */
export default async function ToolPage(props: PageProps<"/tools/[slug]">) {
  const { slug } = await props.params;
  return <ToolPageContent slug={slug} locale="en" />;
}
