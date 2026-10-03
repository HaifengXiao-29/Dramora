import { BookOpen, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnalysisHistory } from "@/components/analyzer/analysis-history";
import { ActionCard } from "@/components/dashboard/action-card";
import { ComingSoon } from "@/components/dashboard/coming-soon";
import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { projectFormDefaults } from "@/components/projects/project-card";
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { requireUser } from "@/lib/auth/session";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { listAnalyses, type AnalysisPage } from "@/lib/db/analyses";
import { getProject, type Project } from "@/lib/db/projects";
import { formatDateTime, formatRelativeDate } from "@/lib/format";
import { logger } from "@/lib/logger";
import { deleteProjectAction, updateProjectAction } from "@/lib/projects/actions";
import { genreLabel, statusLabel } from "@/lib/projects/constants";

const TABS = ["overview", "analyses", "story", "episodes"] as const;
type Tab = (typeof TABS)[number];

const ANALYZE_COST = `${formatCredits(CREDIT_COSTS.ANALYZE_DRAMA)} credits per analysis`;

/** The analyzer, with this project preselected. */
const analyzeHref = (projectId: string) => `/dashboard/analyzer?project=${encodeURIComponent(projectId)}`;

/** This project's newest analyses (one bounded page), or null if they can't be loaded. */
async function loadProjectAnalyses(projectId: string): Promise<AnalysisPage | null> {
  try {
    return await listAnalyses({ projectId });
  } catch (error) {
    logger.error("projects.analyses_failed", { projectId, error });
    return null;
  }
}

export async function generateMetadata(
  props: PageProps<"/dashboard/projects/[id]">,
): Promise<Metadata> {
  const { id } = await props.params;
  const project = await getProject(id).catch(() => null);
  return { title: project?.name ?? "Project not found" };
}

export default async function ProjectPage(props: PageProps<"/dashboard/projects/[id]">) {
  await requireUser();
  const [{ id }, { tab }] = await Promise.all([props.params, props.searchParams]);
  // Memoized: generateMetadata above shares this query.
  const project = await getProject(id);

  if (!project) {
    notFound();
  }

  // Only after the project is known to be the user's (and the id valid).
  const analyses = await loadProjectAnalyses(project.id);
  const genre = genreLabel(project.genre);
  // ?tab=analyses opens a tab directly (e.g. links back from an analysis).
  const initialTab: Tab = TABS.find((value) => value === tab) ?? "overview";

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

      <Tabs defaultValue={initialTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="analyses">Analyses</TabsTrigger>
          <TabsTrigger value="story">Story</TabsTrigger>
          <TabsTrigger value="episodes">Episodes</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          <ProjectOverview project={project} />
        </TabsContent>
        <TabsContent value="analyses" className="mt-6">
          <ProjectAnalyses project={project} page={analyses} />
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
              href={analyzeHref(project.id)}
              title="Analyze Drama"
              description={`Study a reference drama's hooks, twists and pacing. ${ANALYZE_COST}.`}
              icon={ScanSearch}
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

/**
 * The project's analyses, newest first: the first page server-rendered, then
 * "Load more" (filtered to this project), each linking to its report.
 */
function ProjectAnalyses({ project, page }: { project: Project; page: AnalysisPage | null }) {
  const analyzeLink = (
    <Button asChild>
      <Link href={analyzeHref(project.id)}>
        <ScanSearch aria-hidden="true" />
        Analyze a drama for this project
      </Link>
    </Button>
  );

  return (
    <section aria-labelledby="project-analyses-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="project-analyses-heading">Analyses</h2>
          </CardTitle>
          <CardDescription>Reference dramas analyzed for this project, newest first.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {page === null ? (
            <>
              <p className="text-sm text-muted-foreground" role="alert">
                We couldn&apos;t load this project&apos;s analyses. Please refresh to try again.
              </p>
              {analyzeLink}
            </>
          ) : page.items.length === 0 ? (
            <EmptyState
              icon={ScanSearch}
              title="No analyses yet"
              description={`Paste the script, transcript or synopsis of a drama you're studying and keep its analysis with this project. ${ANALYZE_COST}.`}
              action={analyzeLink}
            />
          ) : (
            <>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">{ANALYZE_COST}, shown before you run it.</p>
                {analyzeLink}
              </div>
              <AnalysisHistory
                initialPage={page}
                projectNames={{ [project.id]: project.name }}
                projectId={project.id}
              />
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
