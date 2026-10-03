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

function CreateProjectButton() {
  return (
    <Button asChild>
      <Link href="/dashboard/projects/new">
        <Plus aria-hidden="true" />
        Create Project
      </Link>
    </Button>
  );
}

export default async function ProjectsPage() {
  await requireUser();
  const projects = await getProjects();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Each project holds one short-drama production."
        actions={projects.length > 0 ? <CreateProjectButton /> : null}
      />

      {projects.length === 0 ? (
        <EmptyState
          icon={Clapperboard}
          title="No projects yet."
          description="Create your first short drama project."
          action={<CreateProjectButton />}
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </ul>
      )}
    </div>
  );
}
