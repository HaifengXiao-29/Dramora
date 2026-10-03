import Link from "next/link";

import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Badge } from "@/components/ui/badge";
import type { Project } from "@/lib/db/projects";
import { formatDate } from "@/lib/format";
import { genreLabel } from "@/lib/projects/constants";

export function ProjectCard({ project }: { project: Project }) {
  const genre = genreLabel(project.genre);

  return (
    <li>
      <Link
        href={`/dashboard/projects/${project.id}`}
        className="group flex h-full flex-col rounded-xl border bg-card p-5 transition-colors hover:border-foreground/20 hover:bg-muted/30 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="line-clamp-2 font-semibold break-words">{project.name}</h2>
          <ProjectStatusBadge status={project.status} />
        </div>
        <p className="mt-2 line-clamp-2 flex-1 text-sm text-muted-foreground">
          {project.description || "No description"}
        </p>
        <div className="mt-4 flex items-center justify-between gap-3 text-xs text-muted-foreground">
          {genre ? <Badge variant="outline">{genre}</Badge> : <span>No genre</span>}
          <span>
            Updated <time dateTime={project.updatedAt}>{formatDate(project.updatedAt)}</time>
          </span>
        </div>
      </Link>
    </li>
  );
}
