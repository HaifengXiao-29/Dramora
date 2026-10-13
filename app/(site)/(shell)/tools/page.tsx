import { ToolsIndexPageContent, toolsIndexMetadata } from "@/components/marketing/pages/tools-index-page";

export const generateMetadata = toolsIndexMetadata("en");

/** The tools index in English (components/marketing/pages/tools-index-page.tsx). */
export default function ToolsPage() {
  return <ToolsIndexPageContent locale="en" />;
}
