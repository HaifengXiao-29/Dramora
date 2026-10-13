import { Badge } from "@/components/ui/badge";
import { EN_APP, projectStatusDisplay, type AppI18n } from "@/lib/i18n/app";
import type { ProjectStatus } from "@/lib/projects/constants";

const VARIANTS: Record<ProjectStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  draft: "secondary",
  in_progress: "outline",
  completed: "default",
  archived: "ghost",
};

/** A project's status; `i18n` is the page's language (English by default). */
export function ProjectStatusBadge({ status, i18n = EN_APP }: { status: ProjectStatus; i18n?: AppI18n }) {
  return <Badge variant={VARIANTS[status]}>{projectStatusDisplay(status, i18n)}</Badge>;
}
