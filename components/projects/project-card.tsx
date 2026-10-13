import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Project } from "@/lib/db/projects";
import { formatRelativeDate } from "@/lib/format";
import { EN_APP, genreDisplay, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { deleteProjectAction, updateProjectAction } from "@/lib/projects/actions";

export function projectFormDefaults(project: Project) {
  return {
    name: project.name,
    description: project.description ?? "",
    genre: project.genre ?? "",
    status: project.status,
  };
}

/** A project in the Projects grid; `i18n` is the page's language (English by default). */
export function ProjectCard({ project, i18n = EN_APP }: { project: Project; i18n?: AppI18n }) {
  const m = i18n.m.projects.card;
  const genre = genreDisplay(project.genre, i18n);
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
          <ProjectStatusBadge status={project.status} i18n={i18n} />
        </div>
        <p className="mt-2 line-clamp-2 flex-1 text-sm text-muted-foreground">
          {project.description || m.noDescription}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {genre ? <Badge variant="outline">{genre}</Badge> : <span>{m.noGenre}</span>}
          <span>
            {rich(
              m.updated,
              { time: (date) => <time dateTime={project.updatedAt}>{date}</time> },
              { date: formatRelativeDate(project.updatedAt, undefined, i18n) },
            )}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
        <Button asChild variant="ghost" size="sm">
          <Link href={href} aria-label={t(m.openLabel, { name: project.name })}>
            {m.open}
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
