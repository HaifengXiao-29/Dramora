import { Lightbulb } from "lucide-react";
import type { Metadata } from "next";

import { PageHeader } from "@/components/dashboard/page-header";
import { EMPTY_BRIEF, withCurrentOption, type StoryBriefValues } from "@/components/stories/brief-values";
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
import { creditsLabel } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";
import { logger } from "@/lib/logger";
import { GENRE_VALUES } from "@/lib/projects/constants";
import { getStoryService } from "@/lib/stories/service";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.stories.newPage.title };
}

/**
 * The create action saves the brief and then waits for the model to write the
 * story (up to two attempts, see lib/ai/operations.ts), so give it room
 * beyond the platform default. Generations still running past this are
 * settled as interrupted.
 */
export const maxDuration = 300;

/** What the first generation writes, in page order (their copy is in `newPage.youGet`). */
const YOU_GET = ["overview", "characters", "world", "arc"] as const;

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
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.stories.newPage;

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
        title={m.title}
        description={m.description}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2>{m.briefHeading}</h2>
            </CardTitle>
            <CardDescription>{m.briefDescription}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {requestedAnalysis ? (
              <Alert role="status">
                <Lightbulb />
                <AlertDescription>{rich(m.inspiration, { title: () => requestedAnalysis.title })}</AlertDescription>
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
            {m.youGetHeading}
          </h2>
          <ul className="mt-4 space-y-4">
            {YOU_GET.map((key) => (
              <li key={key}>
                <p className="text-sm font-medium">{m.youGet[key].title}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{m.youGet[key].description}</p>
              </li>
            ))}
          </ul>
          <div className="mt-5 space-y-2 border-t pt-4 text-xs text-muted-foreground">
            <p>
              {t(m.thenFromStory, {
                outlineCost: creditsLabel(storyOperationCost("outline", EPISODES_PER_OUTLINE_CHARGE), i18n),
                outlineEpisodes: formatNumber(EPISODES_PER_OUTLINE_CHARGE, i18n.locale),
                scriptCost: creditsLabel(episodeOperationCost("episode"), i18n),
                characterCost: creditsLabel(storyOperationCost("character", 1), i18n),
                entryCost: creditsLabel(storyOperationCost("episode", 1), i18n),
              })}
            </p>
            <p>{m.aiDraft}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
