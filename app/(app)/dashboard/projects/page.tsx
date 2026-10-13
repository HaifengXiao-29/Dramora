import { Clapperboard, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { ProjectCard } from "@/components/projects/project-card";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { getProjects } from "@/lib/db/projects";
import { plural } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.projects.list.title,
  };
}

export default async function ProjectsPage() {
  await requireUser();
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.projects.list;
  const projects = await getProjects();

  return (
    <div className="space-y-8">
      <PageHeader
        title={m.title}
        description={m.description}
        actions={
          projects.length > 0 ? (
            <Button asChild>
              <Link href="/dashboard/projects/new">
                <Plus aria-hidden="true" />
                {m.newProject}
              </Link>
            </Button>
          ) : null
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          icon={Clapperboard}
          title={m.emptyTitle}
          description={m.emptyDescription}
          action={
            <Button asChild>
              <Link href="/dashboard/projects/new">
                <Plus aria-hidden="true" />
                {m.create}
              </Link>
            </Button>
          }
          className="py-20"
        />
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {plural(m.count, projects.length, i18n.locale)}
          </p>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} i18n={i18n} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
