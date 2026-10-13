import { CtaLink } from "@/components/marketing/kit/cta-link";
import { getToolContent, toolPath, type ToolSlug } from "@/lib/content/tools";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

/** A quiet "How the … works" link to a tool's page; renders nothing while the page isn't published. */
export function ToolPageLink({ slug, className, locale = DEFAULT_LOCALE }: { slug: ToolSlug; className?: string; locale?: Locale }) {
  const tool = getToolContent(slug, locale);
  if (!tool) return null;
  return (
    <CtaLink href={localizedPath(locale, toolPath(tool.slug))} variant="quiet" size="sm" icon="right" className={cn("h-11", className)}>
      {t(getMessages(locale).tools.page.howItWorksLink, { tool: tool.name })}
    </CtaLink>
  );
}
