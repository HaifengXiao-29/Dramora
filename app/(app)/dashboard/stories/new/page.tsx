import { Lightbulb } from "lucide-react";
import type { Metadata } from "next";

import { PageHeader } from "@/components/dashboard/page-header";
import { EMPTY_BRIEF, withCurrentOption, type StoryBriefValues } from "@/components/stories/brief-values";
import { creditsLabel } from "@/components/stories/labels";
import { NewStoryForm } from "@/components/stories/new-story-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { isAIConfigured } from "@/lib/ai/config";
import { requireUser } from "@/lib/auth/session";
import { getCreditTopUpPath } from "@/lib/billing/credit-path.server";
import { EPISODES_PER_OUTLINE_CHARGE } from "@/lib/config/credits";
import { episodeOperationCost } from "@/lib/config/episodes";
import { storyOperationCost } from "@/lib/config/stories";
import { getAnalysis, listAnalyses } from "@/lib/db/analyses";
import { getCreditSummary } from "@/lib/db/credits";
import { getProjects } from "@/lib/db/projects";
import { logger } from "@/lib/logger";
import { GENRE_VALUES } from "@/lib/projects/constants";
import { getStoryService } from "@/lib/stories/service";

export const metadata: Metadata = {
  title: "New story",
};

/**
 * The create action saves the brief and then waits for the model to write the
 * story (up to two attempts, see lib/ai/operations.ts), so give it room
 * beyond the platform default. Generations still running past this are
 * settled as interrupted.
 */
export const maxDuration = 300;

const YOU_GET = [
  { title: "Overview", description: "Logline, premise, core conflict and the central dramatic question." },
  { title: "Characters", description: "Roles, motivations, goals, fears, relationships and arcs." },
  { title: "World", description: "Setting, social environment and the rules that matter." },
  { title: "Season arc", description: "Turning points, midpoint, reversal, climax and what's left open." },
];

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function settleInterrupted(userId: string) {
  // Refunds interrupted generations first, so the balance shown is accurate.
  try {
    await getStoryService().settleUnfinished(userId);
  } catch (error) {
    logger.error("stories.new_settle_failed", { userId, error });
  }
}

/** The user's most recent completed analyses (bounded), for the inspiration select. */
async function loadRecentAnalyses() {
  try {
    return (await listAnalyses({ status: "completed" })).items;
  } catch (error) {
    logger.warn("stories.new_analyses_failed", { error });
    return [];
  }
}

/** ?analysis=<id> prefills the inspiration — only the user's own completed analysis (read through RLS). */
async function loadRequestedAnalysis(id: string | undefined) {
  if (!id) return null;
  try {
    const analysis = await getAnalysis(id);
    return analysis?.status === "completed" ? analysis : null;
  } catch (error) {
    logger.warn("stories.new_requested_analysis_failed", { error });
    return null;
  }
}

export default async function NewStoryPage(props: PageProps<"/dashboard/stories/new">) {
  const { user } = await requireUser();
  const searchParams = await props.searchParams;

  await settleInterrupted(user.id);

  const [projects, credits, recentAnalyses, requestedAnalysis, creditPath] = await Promise.all([
    getProjects(),
    getCreditSummary(),
    loadRecentAnalyses(),
    loadRequestedAnalysis(firstParam(searchParams.analysis)),
    getCreditTopUpPath(),
  ]);

  const isOwnProject = (id: string | null | undefined): id is string =>
    Boolean(id && projects.some((project) => project.id === id));
  const requestedProject = firstParam(searchParams.project);
  const projectId = isOwnProject(requestedProject)
    ? requestedProject
    : isOwnProject(requestedAnalysis?.projectId)
      ? requestedAnalysis.projectId
      : "";
  const analysisGenre = requestedAnalysis?.genre;

  const defaults: StoryBriefValues = {
    ...EMPTY_BRIEF,
    projectId,
    sourceAnalysisId: requestedAnalysis?.id ?? "",
    genre: analysisGenre && (GENRE_VALUES as readonly string[]).includes(analysisGenre) ? analysisGenre : "",
  };

  const analysisOptions = withCurrentOption(
    recentAnalyses.map((analysis) => ({ id: analysis.id, label: analysis.title })),
    requestedAnalysis?.id ?? null,
    requestedAnalysis?.title ?? "",
  );
  const cancelHref = projectId ? `/dashboard/projects/${projectId}` : "/dashboard/stories";

  return (
    <div className="space-y-8">
      <PageHeader
        title="New story"
        description="Describe your idea and how you want it told. You can edit the brief and regenerate any part later."
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2>Your brief</h2>
            </CardTitle>
            <CardDescription>
              Only the title and premise are required. Everything you enter here stays editable.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {requestedAnalysis ? (
              <Alert role="status">
                <Lightbulb />
                <AlertDescription>
                  Using &ldquo;{requestedAnalysis.title}&rdquo; as inspiration: the story borrows its structure and
                  pacing, not its characters or plot.
                </AlertDescription>
              </Alert>
            ) : null}
            <NewStoryForm
              key={`${defaults.projectId}:${defaults.sourceAnalysisId}`}
              projects={projects.map((project) => ({ id: project.id, label: project.name }))}
              analyses={analysisOptions}
              defaults={defaults}
              balance={credits.status === "ready" ? credits.balance : null}
              available={isAIConfigured()}
              creditPath={creditPath}
              cancelHref={cancelHref}
            />
          </CardContent>
        </Card>

        <aside aria-labelledby="new-story-covers-heading" className="h-fit rounded-xl border bg-muted/30 p-5">
          <h2 id="new-story-covers-heading" className="text-sm font-semibold">
            What you&apos;ll get
          </h2>
          <ul className="mt-4 space-y-4">
            {YOU_GET.map((item) => (
              <li key={item.title}>
                <p className="text-sm font-medium">{item.title}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{item.description}</p>
              </li>
            ))}
          </ul>
          <div className="mt-5 space-y-2 border-t pt-4 text-xs text-muted-foreground">
            <p>
              Then, from the story page: an episode-by-episode outline (
              {creditsLabel(storyOperationCost("outline", EPISODES_PER_OUTLINE_CHARGE))} per{" "}
              {EPISODES_PER_OUTLINE_CHARGE} episodes), each episode&apos;s script from its outline row (
              {creditsLabel(episodeOperationCost("episode"))} each), and regenerating a single character (
              {creditsLabel(storyOperationCost("character", 1))}) or outline entry (
              {creditsLabel(storyOperationCost("episode", 1))}).
            </p>
            <p>
              The story is an AI draft for you to develop. If a generation fails, your credits are refunded
              automatically.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
