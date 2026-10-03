import { CtaLink } from "@/components/marketing/kit/cta-link";
import { getTool, toolPath, type ToolSlug } from "@/lib/content/tools";
import { cn } from "@/lib/utils";

/** A quiet "How the … works" link to a tool's page; renders nothing while the page isn't published. */
export function ToolPageLink({ slug, className }: { slug: ToolSlug; className?: string }) {
  const tool = getTool(slug);
  if (!tool) return null;
  return (
    <CtaLink href={toolPath(tool.slug)} variant="quiet" size="sm" icon="right" className={cn("h-11", className)}>
      How the {tool.name} works
    </CtaLink>
  );
}
