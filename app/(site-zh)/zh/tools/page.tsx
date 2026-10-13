import { ToolsIndexPageContent, toolsIndexMetadata } from "@/components/marketing/pages/tools-index-page";

export const generateMetadata = toolsIndexMetadata("zh-CN");

/** The tools index in Chinese (/zh/tools). */
export default function ToolsPageZh() {
  return <ToolsIndexPageContent locale="zh-CN" />;
}
