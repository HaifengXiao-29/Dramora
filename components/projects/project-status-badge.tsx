import { Badge } from "@/components/ui/badge";
import { statusLabel, type ProjectStatus } from "@/lib/projects/constants";

const VARIANTS: Record<ProjectStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  draft: "secondary",
  in_progress: "outline",
  completed: "default",
  archived: "ghost",
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <Badge variant={VARIANTS[status]}>{statusLabel(status)}</Badge>;
}
