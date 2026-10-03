import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ComingSoon } from "@/components/dashboard/coming-soon";
import { PageHeader } from "@/components/dashboard/page-header";
import { DeleteProjectButton } from "@/components/projects/delete-project-button";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { requireUser } from "@/lib/auth/session";
import { getProject, type Project } from "@/lib/db/projects";
import { formatDateTime } from "@/lib/format";
import { deleteProjectAction, updateProjectAction } from "@/lib/projects/actions";
import { genreLabel, statusLabel } from "@/lib/projects/constants";

export async function generateMetadata(
  props: PageProps<"/dashboard/projects/[id]">,
): Promise<Metadata> {
  const { id } = await props.params;
  const project = await getProject(id).catch(() => null);
  return { title: project?.name ?? "Project not found" };
}

export default async function ProjectPage(props: PageProps<"/dashboard/projects/[id]">) {
  await requireUser();
  const { id } = await props.params;
  const project = await getProject(id);

  if (!project) {
    notFound();
  }

  return (
    <div className="space-y-6">
      <Link
        href="/dashboard/projects"
        className="inline-flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        All projects
      </Link>

      <PageHeader
        title={
          <span className="inline-flex flex-wrap items-center gap-3">
            {project.name}
            <ProjectStatusBadge status={project.status} />
          </span>
        }
        description={genreLabel(project.genre) ?? undefined}
        actions={
          <>
            <EditProjectDialog
              action={updateProjectAction.bind(null, project.id)}
              defaults={{
                name: project.name,
                description: project.description ?? "",
                genre: project.genre ?? "",
                status: project.status,
              }}
            />
            <DeleteProjectButton
              action={deleteProjectAction.bind(null, project.id)}
              projectName={project.name}
            />
          </>
        }
      />

      <Tabs defaultValue="overview">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="analysis">Analysis</TabsTrigger>
          <TabsTrigger value="story">Story</TabsTrigger>
          <TabsTrigger value="episodes">Episodes</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <ProjectOverview project={project} />
        </TabsContent>
        <TabsContent value="analysis" className="mt-4">
          <ComingSoon
            title="Analysis"
            description="Analyze reference dramas and keep the results with this project."
            plannedItems={[
              "Hook, conflict and story-structure breakdowns",
              "Twists, cliffhangers and emotional beats",
              "Reusable storytelling patterns",
            ]}
          />
        </TabsContent>
        <TabsContent value="story" className="mt-4">
          <ComingSoon
            title="Story"
            description="Develop this project's premise into a full season."
            plannedItems={["Logline and premise", "Characters and relationships", "Season arc"]}
          />
        </TabsContent>
        <TabsContent value="episodes" className="mt-4">
          <ComingSoon
            title="Episodes"
            description="Outline and script each episode of this project."
            plannedItems={["Episode-by-episode outline", "Short-form scripts", "Editing and export"]}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ProjectOverview({ project }: { project: Project }) {
  const details = [
    { label: "Genre", value: genreLabel(project.genre) ?? "Not set" },
    { label: "Status", value: statusLabel(project.status) },
    {
      label: "Created",
      value: <time dateTime={project.createdAt}>{formatDateTime(project.createdAt)}</time>,
    },
    {
      label: "Last updated",
      value: <time dateTime={project.updatedAt}>{formatDateTime(project.updatedAt)}</time>,
    },
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
      <Card>
        <CardHeader>
          <CardTitle>Description</CardTitle>
        </CardHeader>
        <CardContent>
          {project.description ? (
            <p className="text-sm leading-relaxed whitespace-pre-wrap">{project.description}</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              No description yet. Use Edit to add one.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="space-y-3 text-sm">
            {details.map((item) => (
              <div key={item.label} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{item.label}</dt>
                <dd className="text-right font-medium">{item.value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
