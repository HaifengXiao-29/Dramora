import { BookOpen, Clapperboard, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnalysisHistory } from "@/components/analyzer/analysis-history";
import { ActionCard } from "@/components/dashboard/action-card";
import { analysisCostLabel, episodeCostLabel, storyCostLabel } from "@/components/dashboard/credit-costs";
import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { ProjectMedia } from "@/components/media/project-media";
import { projectMediaMode, showProjectMediaTab, type ProjectMediaMode } from "@/components/media/project-media-labels";
import { projectFormDefaults } from "@/components/projects/project-card";
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { StoryStatusBadge } from "@/components/stories/story-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { requireUser } from "@/lib/auth/session";
import { listAnalyses, type AnalysisPage } from "@/lib/db/analyses";
import { listEpisodesForStories, type EpisodeSummary } from "@/lib/db/episodes";
import { listProjectMedia, type ProjectMediaOverview } from "@/lib/db/media";
import { getProject, type Project } from "@/lib/db/projects";
import { listStories, type StoryPage, type StorySummary } from "@/lib/db/stories";
import { formatDateTime, formatRelativeDate } from "@/lib/format";
import { genreDisplay, projectStatusDisplay, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";
import { logger } from "@/lib/logger";
import { getMediaService, type MediaAvailability } from "@/lib/media/service";
import { deleteProjectAction, updateProjectAction } from "@/lib/projects/actions";

const TABS = ["overview", "analyses", "stories", "episodes", "media"] as const;
type Tab = (typeof TABS)[number];

/** Earlier tab names that old links may still use. */
const TAB_ALIASES: Record<string, Tab> = { story: "stories" };

/** The tools' costs in the page's language (components/dashboard/credit-costs.ts, from lib/config/credits.ts). */
type Costs = { analysis: string; story: string; episode: string };

/** "Updated 5 minutes ago" (the time in a <time> element). */
function updatedAt(iso: string, i18n: AppI18n) {
  return rich(
    i18n.m.projects.detail.updated,
    { time: (date) => <time dateTime={iso}>{date}</time> },
    { date: formatRelativeDate(iso, undefined, i18n) },
  );
}

/** Generated stories whose episode scripts the Episodes tab lists (newest first). */
const EPISODE_STORIES_LIMIT = 10;

/** The analyzer, with this project preselected. */
const analyzeHref = (projectId: string) => `/dashboard/analyzer?project=${encodeURIComponent(projectId)}`;

/** A new story, with this project preselected. */
const newStoryHref = (projectId: string) => `/dashboard/stories/new?project=${encodeURIComponent(projectId)}`;

/** This project's newest stories (one bounded page), or null if they can't be loaded. */
async function loadProjectStories(projectId: string): Promise<StoryPage | null> {
  try {
    return await listStories({ projectId });
  } catch (error) {
    logger.error("projects.stories_failed", { projectId, error });
    return null;
  }
}

/** One story's scripted episodes, or null if they couldn't be loaded. */
type StoryEpisodes = { story: StorySummary; episodes: EpisodeSummary[] | null };

/**
 * The episode scripts of this project's newest generated stories (bounded):
 * episodes with a current script or a script change running — one lookup for
 * all of them.
 */
async function loadProjectEpisodes(stories: StoryPage | null): Promise<StoryEpisodes[] | null> {
  if (stories === null) return null;
  const generated = stories.items.filter((story) => story.hasVersion).slice(0, EPISODE_STORIES_LIMIT);
  let byStory: Map<string, EpisodeSummary[]> | null = null;
  try {
    byStory = await listEpisodesForStories(generated.map((story) => story.id));
  } catch (error) {
    logger.error("projects.episodes_failed", { stories: generated.length, error });
  }
  return generated.map((story) => ({
    story,
    episodes: byStory
      ? (byStory.get(story.id) ?? []).filter((episode) => episode.currentVersionId || episode.processing)
      : null,
  }));
}

/** The Media tab's content, or null when the tab is hidden. */
type MediaTab = { overview: ProjectMediaOverview | null; mode: ProjectMediaMode };

/**
 * Whether media is available to this user (invite-only, media enabled, an
 * image provider; never throws — anything unexpected is "unavailable") and
 * the project's media through RLS (null when unreadable). The Media tab is
 * shown when media is available, or when the user already has media in the
 * project (then read-only: owners keep sight of what they paid for after
 * access is withdrawn or media is turned off); otherwise it is hidden
 * entirely — no tab, no teaser.
 */
async function loadProjectMediaTab(userId: string, projectId: string): Promise<MediaTab | null> {
  const [availability, overview] = await Promise.all([
    (async (): Promise<MediaAvailability> => {
      try {
        return await getMediaService().getAvailability(userId);
      } catch (error) {
        logger.error("media.project_availability_failed", { userId, error });
        return { available: false, reason: "disabled" };
      }
    })(),
    listProjectMedia(projectId).catch((error: unknown) => {
      logger.warn("media.project_overview_failed", { projectId, error });
      return null;
    }),
  ]);
  if (!showProjectMediaTab(availability, overview)) return null;
  return { overview, mode: projectMediaMode(availability) };
}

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
  const [project, locale] = await Promise.all([getProject(id).catch(() => null), getRequestLocale()]);
  return { title: project?.name ?? getAppI18n(locale).m.projects.notFound.title };
}

export default async function ProjectPage(props: PageProps<"/dashboard/projects/[id]">) {
  const { user } = await requireUser();
  const [{ id }, { tab }, locale] = await Promise.all([props.params, props.searchParams, getRequestLocale()]);
  const i18n = getAppI18n(locale);
  const m = i18n.m.projects.detail;
  // Memoized: generateMetadata above shares this query.
  const project = await getProject(id);

  if (!project) {
    notFound();
  }

  // Only after the project is known to be the user's (and the id valid).
  const [analyses, stories, media] = await Promise.all([
    loadProjectAnalyses(project.id),
    loadProjectStories(project.id),
    loadProjectMediaTab(user.id, project.id),
  ]);
  const episodes = await loadProjectEpisodes(stories);
  const genre = genreDisplay(project.genre, i18n);
  const costs: Costs = { analysis: analysisCostLabel(i18n), story: storyCostLabel(i18n), episode: episodeCostLabel(i18n) };
  // ?tab=analyses, ?tab=stories, ?tab=episodes or ?tab=media opens a tab directly (e.g. links back from an analysis, a story
  // or an episode). The Media tab only while it's shown.
  const requestedTab = typeof tab === "string" ? (TAB_ALIASES[tab] ?? tab) : undefined;
  const initialTab: Tab = TABS.find((value) => value === requestedTab && (value !== "media" || media !== null)) ?? "overview";

  return (
    <div className="space-y-8">
      <PageHeader
        title={project.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <ProjectStatusBadge status={project.status} i18n={i18n} />
            <span>{genre ?? m.noGenre}</span>
            <span aria-hidden="true">·</span>
            <span>{updatedAt(project.updatedAt, i18n)}</span>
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
        {/* Five tabs can be wider than a phone: the strip scrolls instead of the page. */}
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview">{m.tabs.overview}</TabsTrigger>
          <TabsTrigger value="analyses">{m.tabs.analyses}</TabsTrigger>
          <TabsTrigger value="stories">{m.tabs.stories}</TabsTrigger>
          <TabsTrigger value="episodes">{m.tabs.episodes}</TabsTrigger>
          {media ? <TabsTrigger value="media">{m.tabs.media}</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          <ProjectOverview project={project} i18n={i18n} costs={costs} />
        </TabsContent>
        <TabsContent value="analyses" className="mt-6">
          <ProjectAnalyses project={project} page={analyses} i18n={i18n} costs={costs} />
        </TabsContent>
        <TabsContent value="stories" className="mt-6">
          <ProjectStories project={project} page={stories} i18n={i18n} costs={costs} />
        </TabsContent>
        <TabsContent value="episodes" className="mt-6">
          <ProjectEpisodes project={project} stories={stories} storyEpisodes={episodes} i18n={i18n} costs={costs} />
        </TabsContent>
        {media ? (
          <TabsContent value="media" className="mt-6">
            <ProjectMedia overview={media.overview} mode={media.mode} i18n={i18n} />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

type TabProps = { project: Project; i18n: AppI18n; costs: Costs };

function ProjectOverview({ project, i18n, costs }: TabProps) {
  const m = i18n.m.projects.detail.overview;
  const details = [
    { id: "genre", label: m.details.genre, value: genreDisplay(project.genre, i18n) ?? m.notSet },
    { id: "status", label: m.details.status, value: projectStatusDisplay(project.status, i18n) },
    {
      id: "created",
      label: m.details.created,
      value: <time dateTime={project.createdAt}>{formatDateTime(project.createdAt, i18n.locale)}</time>,
    },
    {
      id: "updated",
      label: m.details.lastUpdated,
      value: <time dateTime={project.updatedAt}>{formatDateTime(project.updatedAt, i18n.locale)}</time>,
    },
  ];

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-6">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2>{m.descriptionHeading}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {project.description ? (
              <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                {project.description}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">{m.noDescription}</p>
            )}
          </CardContent>
        </Card>

        <section aria-labelledby="project-actions-heading" className="space-y-3">
          <h2 id="project-actions-heading" className="text-sm font-semibold">
            {m.nextStepsHeading}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <ActionCard
              href={analyzeHref(project.id)}
              title={m.analyze.title}
              description={t(m.analyze.description, { cost: costs.analysis })}
              icon={ScanSearch}
              i18n={i18n}
            />
            <ActionCard
              href={newStoryHref(project.id)}
              title={m.story.title}
              description={t(m.story.description, { cost: costs.story })}
              icon={BookOpen}
              i18n={i18n}
            />
          </div>
        </section>
      </div>

      <Card className="h-fit shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>{m.detailsHeading}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="space-y-3 text-sm">
            {details.map((item) => (
              <div key={item.id} className="flex justify-between gap-4">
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
function ProjectAnalyses({ project, page, i18n, costs }: TabProps & { page: AnalysisPage | null }) {
  const { costNote } = i18n.m.projects.detail;
  const m = i18n.m.projects.detail.analyses;
  const analyzeLink = (
    <Button asChild>
      <Link href={analyzeHref(project.id)}>
        <ScanSearch aria-hidden="true" />
        {m.analyze}
      </Link>
    </Button>
  );

  return (
    <section aria-labelledby="project-analyses-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="project-analyses-heading">{m.heading}</h2>
          </CardTitle>
          <CardDescription>{m.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {page === null ? (
            <>
              <p className="text-sm text-muted-foreground" role="alert">
                {m.loadFailed}
              </p>
              {analyzeLink}
            </>
          ) : page.items.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={ScanSearch}
              title={m.emptyTitle}
              description={t(m.emptyDescription, { cost: costs.analysis })}
              action={analyzeLink}
            />
          ) : (
            <>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">{t(costNote, { cost: costs.analysis })}</p>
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

/**
 * The project's stories, newest first (the first page), each linking to its
 * workspace. Stories without a generated version yet are marked "Draft", as on
 * the Stories list (components/stories/story-status-badge.tsx).
 */
function ProjectStories({ project, page, i18n, costs }: TabProps & { page: StoryPage | null }) {
  const { costNote } = i18n.m.projects.detail;
  const m = i18n.m.projects.detail.stories;
  const newStoryLink = (
    <Button asChild>
      <Link href={newStoryHref(project.id)}>
        <BookOpen aria-hidden="true" />
        {m.create}
      </Link>
    </Button>
  );

  return (
    <section aria-labelledby="project-stories-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="project-stories-heading">{m.heading}</h2>
          </CardTitle>
          <CardDescription>{m.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {page === null ? (
            <>
              <p className="text-sm text-muted-foreground" role="alert">
                {m.loadFailed}
              </p>
              {newStoryLink}
            </>
          ) : page.items.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={BookOpen}
              title={m.emptyTitle}
              description={t(m.emptyDescription, { cost: costs.story })}
              action={newStoryLink}
            />
          ) : (
            <>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">{t(costNote, { cost: costs.story })}</p>
                {newStoryLink}
              </div>
              <ul className="-mx-2 divide-y">
                {page.items.map((story) => (
                  <li key={story.id}>
                    <Link
                      href={`/dashboard/stories/${story.id}`}
                      className="flex items-start justify-between gap-4 rounded-md px-2 py-3 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{story.title}</span>
                        {story.premisePreview ? (
                          <span className="mt-0.5 line-clamp-2 block text-sm text-muted-foreground">
                            {story.premisePreview}
                          </span>
                        ) : null}
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {storyMeta(story, i18n)} · {updatedAt(story.updatedAt, i18n)}
                        </span>
                      </span>
                      <StoryStatusBadge
                        state={story.hasVersion ? { kind: "generated", versionNumber: null } : { kind: "draft" }}
                        i18n={i18n}
                      />
                    </Link>
                  </li>
                ))}
              </ul>
              {page.nextCursor ? (
                <Button asChild variant="outline">
                  <Link href="/dashboard/stories">{m.viewAll}</Link>
                </Button>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

/** A story's genre and episode count, e.g. "Romance · 20 episodes". */
function storyMeta(story: StorySummary, i18n: AppI18n): string {
  const episodes = t(i18n.m.projects.detail.stories.episodes, { count: story.episodeCount });
  return [genreDisplay(story.genre, i18n), episodes].filter(Boolean).join(" · ");
}

/**
 * Episode scripts written for this project's stories, grouped by story (the
 * newest generated stories, bounded), each linking to its episode page.
 * Scripts are written from a story's outline, so the empty state points to
 * the project's stories.
 */
function ProjectEpisodes({
  project,
  stories,
  storyEpisodes,
  i18n,
  costs,
}: TabProps & {
  stories: StoryPage | null;
  storyEpisodes: StoryEpisodes[] | null;
}) {
  const m = i18n.m.projects.detail.episodes;
  const withScripts = (storyEpisodes ?? []).filter((entry) => entry.episodes === null || entry.episodes.length > 0);
  const latestGenerated = stories?.items.find((story) => story.hasVersion) ?? null;
  const generatedCount = stories?.items.filter((story) => story.hasVersion).length ?? 0;
  const truncated = generatedCount > EPISODE_STORIES_LIMIT || Boolean(stories?.nextCursor);

  const storyLink = latestGenerated ? (
    <Button asChild>
      <Link href={`/dashboard/stories/${latestGenerated.id}`}>
        <BookOpen aria-hidden="true" />
        {m.openLatestStory}
      </Link>
    </Button>
  ) : (
    <Button asChild>
      <Link href={newStoryHref(project.id)}>
        <BookOpen aria-hidden="true" />
        {m.createStory}
      </Link>
    </Button>
  );

  return (
    <section aria-labelledby="project-episodes-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="project-episodes-heading">{m.heading}</h2>
          </CardTitle>
          <CardDescription>{m.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {storyEpisodes === null ? (
            <p className="text-sm text-muted-foreground" role="alert">
              {m.loadFailed}
            </p>
          ) : withScripts.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={Clapperboard}
              title={m.emptyTitle}
              description={t(latestGenerated ? m.emptyWithStory : m.emptyWithoutStory, { cost: costs.episode })}
              action={storyLink}
            />
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{t(m.costNote, { cost: costs.episode })}</p>
              <div className="space-y-6">
                {withScripts.map(({ story, episodes }) => (
                  <div key={story.id} className="space-y-2">
                    <h3 className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm font-semibold">
                      <Link
                        href={`/dashboard/stories/${story.id}`}
                        className="min-w-0 truncate rounded-sm hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        {story.title}
                      </Link>
                      {episodes ? (
                        <span className="text-xs font-normal text-muted-foreground">
                          {t(m.scripted, { count: episodes.length, total: story.episodeCount })}
                        </span>
                      ) : null}
                    </h3>
                    {episodes === null ? (
                      <p className="text-sm text-muted-foreground" role="alert">
                        {m.storyLoadFailed}
                      </p>
                    ) : (
                      <ul className="-mx-2 divide-y">
                        {episodes.map((episode) => (
                          <li key={episode.id}>
                            <Link
                              href={`/dashboard/stories/${story.id}/episodes/${episode.episodeNumber}`}
                              className="flex items-center justify-between gap-4 rounded-md px-2 py-2.5 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                            >
                              <span className="min-w-0">
                                <span className="block text-sm font-medium">
                                  {t(m.episode, { number: episode.episodeNumber })}
                                </span>
                                <span className="mt-0.5 block text-xs text-muted-foreground">
                                  {updatedAt(episode.updatedAt, i18n)}
                                </span>
                              </span>
                              {episode.processing ? (
                                <Badge variant="outline">{m.generating}</Badge>
                              ) : (
                                <Badge variant="secondary">{m.script}</Badge>
                              )}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
              {truncated ? (
                <p className="text-xs text-muted-foreground">{m.truncated}</p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
