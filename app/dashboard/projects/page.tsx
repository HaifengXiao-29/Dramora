import { Clapperboard, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { ProjectCard } from "@/components/projects/project-card";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { getProjects } from "@/lib/db/projects";

export const metadata: Metadata = {
  title: "Projects",
};

export default async function ProjectsPage() {
  await requireUser();
  const projects = await getProjects();

  return (
    <div className="space-y-8">
      <PageHeader
        title="Projects"
        description="Organize your short-drama ideas, stories, and episodes."
        actions={
          projects.length > 0 ? (
            <Button asChild>
              <Link href="/dashboard/projects/new">
                <Plus aria-hidden="true" />
                New project
              </Link>
            </Button>
          ) : null
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          icon={Clapperboard}
          title="No projects yet"
          description="Create your first short-drama project to get started."
          action={
            <Button asChild>
              <Link href="/dashboard/projects/new">
                <Plus aria-hidden="true" />
                Create a project
              </Link>
            </Button>
          }
          className="py-20"
        />
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {projects.length} {projects.length === 1 ? "project" : "projects"}
          </p>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
