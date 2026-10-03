import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Project } from "@/lib/db/projects";
import { formatRelativeDate } from "@/lib/format";
import { deleteProjectAction, updateProjectAction } from "@/lib/projects/actions";
import { genreLabel } from "@/lib/projects/constants";

export function projectFormDefaults(project: Project) {
  return {
    name: project.name,
    description: project.description ?? "",
    genre: project.genre ?? "",
    status: project.status,
  };
}

export function ProjectCard({ project }: { project: Project }) {
  const genre = genreLabel(project.genre);
  const href = `/dashboard/projects/${project.id}`;

  return (
    <li className="flex flex-col rounded-xl border bg-card shadow-xs transition-shadow hover:shadow-sm">
      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 font-semibold break-words">
            <Link
              href={href}
              className="line-clamp-2 rounded-sm hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {project.name}
            </Link>
          </h2>
          <ProjectStatusBadge status={project.status} />
        </div>
        <p className="mt-2 line-clamp-2 flex-1 text-sm text-muted-foreground">
          {project.description || "No description yet."}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {genre ? <Badge variant="outline">{genre}</Badge> : <span>No genre</span>}
          <span>
            Updated{" "}
            <time dateTime={project.updatedAt}>{formatRelativeDate(project.updatedAt)}</time>
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
        <Button asChild variant="ghost" size="sm">
          <Link href={href} aria-label={`Open ${project.name}`}>
            Open
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
        <div className="flex items-center gap-1">
          <EditProjectDialog
            variant="icon"
            action={updateProjectAction.bind(null, project.id)}
            defaults={projectFormDefaults(project)}
          />
          <DeleteProjectDialog
            variant="icon"
            action={deleteProjectAction.bind(null, project.id)}
            projectName={project.name}
          />
        </div>
      </div>
    </li>
  );
}
