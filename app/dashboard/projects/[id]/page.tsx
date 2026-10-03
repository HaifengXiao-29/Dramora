import { BookOpen, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ActionCard } from "@/components/dashboard/action-card";
import { ComingSoon } from "@/components/dashboard/coming-soon";
import { PageHeader } from "@/components/dashboard/page-header";
import { projectFormDefaults } from "@/components/projects/project-card";
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { requireUser } from "@/lib/auth/session";
import { getProject, type Project } from "@/lib/db/projects";
import { formatDateTime, formatRelativeDate } from "@/lib/format";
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
  // Memoized: generateMetadata above shares this query.
  const project = await getProject(id);

  if (!project) {
    notFound();
  }

  const genre = genreLabel(project.genre);

  return (
    <div className="space-y-8">
      <PageHeader
        title={project.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <ProjectStatusBadge status={project.status} />
            <span>{genre ?? "No genre"}</span>
            <span aria-hidden="true">·</span>
            <span>
              Updated{" "}
              <time dateTime={project.updatedAt}>{formatRelativeDate(project.updatedAt)}</time>
            </span>
          </span>
        }
        actions={
          <>
            <EditProjectDialog
              action={updateProjectAction.bind(null, project.id)}
              defaults={projectFormDefaults(project)}
            />
            <DeleteProjectDialog
              action={deleteProjectAction.bind(null, project.id)}
              projectName={project.name}
            />
          </>
        }
      />

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="analysis">Analysis</TabsTrigger>
          <TabsTrigger value="story">Story</TabsTrigger>
          <TabsTrigger value="episodes">Episodes</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          <ProjectOverview project={project} />
        </TabsContent>
        <TabsContent value="analysis" className="mt-6">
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
        <TabsContent value="story" className="mt-6">
          <ComingSoon
            title="Story"
            description="Develop this project's premise into a full season."
            plannedItems={["Logline and premise", "Characters and relationships", "Season arc"]}
          />
        </TabsContent>
        <TabsContent value="episodes" className="mt-6">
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
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-6">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>Description</CardTitle>
          </CardHeader>
          <CardContent>
            {project.description ? (
              <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                {project.description}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                No description yet. Use Edit to add one.
              </p>
            )}
          </CardContent>
        </Card>

        <section aria-labelledby="project-actions-heading" className="space-y-3">
          <h2 id="project-actions-heading" className="text-sm font-semibold">
            Next steps
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <ActionCard
              href="/dashboard/analyzer"
              title="Analyze Drama"
              description="Study a reference drama's hooks, twists and pacing."
              icon={ScanSearch}
              comingSoon
            />
            <ActionCard
              href="/dashboard/stories"
              title="Create Story"
              description="Develop this idea into a season and episodes."
              icon={BookOpen}
              comingSoon
            />
          </div>
        </section>
      </div>

      <Card className="h-fit shadow-xs">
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
