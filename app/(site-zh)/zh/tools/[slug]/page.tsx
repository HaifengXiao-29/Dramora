import { ToolPageContent, toolPageMetadata, toolStaticParams } from "@/components/marketing/pages/tool-page-content";

/** The same published tools as in English (English slugs); any other slug is a 404. */
export const dynamicParams = false;

export const generateStaticParams = toolStaticParams;

export const generateMetadata = toolPageMetadata("zh-CN");

/** A tool's product page in Chinese (/zh/tools/<slug>). */
export default async function ToolPageZh(props: PageProps<"/zh/tools/[slug]">) {
  const { slug } = await props.params;
  return <ToolPageContent slug={slug} locale="zh-CN" />;
}
