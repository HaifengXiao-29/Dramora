import { BookOpen, Coins, FolderKanban, Plus, ScanSearch, Sparkles } from "lucide-react";
import Link from "next/link";

import { AnalysisStatusBadge } from "@/components/analyzer/analysis-status-badge";
import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { ActionCard } from "@/components/dashboard/action-card";
import { cannotAffordAnyAIRun } from "@/components/dashboard/credit-costs";
import { EmptyState } from "@/components/dashboard/empty-state";
import { OnboardingGuide } from "@/components/dashboard/onboarding-guide";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { StoryStatusBadge } from "@/components/stories/story-status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { getCreditTopUpPath } from "@/lib/billing/credit-path.server";
import { sourceKindLabel } from "@/lib/config/analyzer";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { getPlan } from "@/lib/config/plans";
import { listAnalyses, type AnalysisSummary } from "@/lib/db/analyses";
import { listStories, type StorySummary } from "@/lib/db/stories";
import { getBillingState } from "@/lib/db/billing";
import { getCreditSummary } from "@/lib/db/credits";
import { getOnboardingFacts } from "@/lib/db/onboarding";
import { getCurrentProfile } from "@/lib/db/profiles";
import { countProjects, getProjects } from "@/lib/db/projects";
import { formatRelativeDate } from "@/lib/format";
import { logger } from "@/lib/logger";
import { deriveOnboarding, type Onboarding } from "@/lib/onboarding";
import { genreLabel } from "@/lib/projects/constants";

const RECENT_LIMIT = 5;

const ANALYZE_COST = `${formatCredits(CREDIT_COSTS.ANALYZE_DRAMA)} credits per analysis`;
const STORY_COST = `${formatCredits(CREDIT_COSTS.GENERATE_STORY)} credits per story, ${formatCredits(CREDIT_COSTS.GENERATE_EPISODE_OUTLINE)} per 10-episode outline`;

/** The newest analyses, or null if they can't be loaded (the rest of the page still renders). */
async function loadRecentAnalyses(): Promise<AnalysisSummary[] | null> {
  try {
    const page = await listAnalyses({ limit: RECENT_LIMIT });
    return page.items;
  } catch (error) {
    logger.error("dashboard.recent_analyses_failed", { error });
    return null;
  }
}

/** The newest stories, or null if they can't be loaded (the rest of the page still renders). */
async function loadRecentStories(): Promise<StorySummary[] | null> {
  try {
    const page = await listStories({ limit: RECENT_LIMIT });
    return page.items;
  } catch (error) {
    logger.error("dashboard.recent_stories_failed", { error });
    return null;
  }
}

/** The getting-started guide, or null if it can't be loaded (it's optional; the page still renders). */
async function loadOnboarding(): Promise<Onboarding | null> {
  try {
    return deriveOnboarding(await getOnboardingFacts());
  } catch (error) {
    logger.error("dashboard.onboarding_failed", { error });
    return null;
  }
}

export default async function DashboardPage() {
  const { user } = await requireUser();
  const [profile, projectCount, recent, credits, billing, analyses, stories, onboarding, creditPath] =
    await Promise.all([
      getCurrentProfile(),
      countProjects(),
      getProjects({ limit: RECENT_LIMIT }),
      getCreditSummary(),
      getBillingState(),
      loadRecentAnalyses(),
      loadRecentStories(),
      loadOnboarding(),
      getCreditTopUpPath(),
    ]);

  const name = profile?.displayName || user.email?.split("@")[0];
  const plan = getPlan(billing.effectivePlanId);
  const lowBalance = credits.status === "ready" && cannotAffordAnyAIRun(credits.balance);

  return (
    <div className="space-y-10">
      <PageHeader
        title={name ? `Welcome back, ${name}` : "Welcome back"}
        description="Turn your next idea into a short-drama series."
      />

      {onboarding ? (
        <OnboardingGuide
          onboarding={onboarding}
          balance={credits.status === "ready" ? credits.balance : null}
        />
      ) : null}

      <section aria-labelledby="overview-heading" className="space-y-4">
        <h2 id="overview-heading" className="sr-only">Overview</h2>
        <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
          <StatCard
            label="Projects"
            value={projectCount}
            icon={FolderKanban}
            footer={
              <Link href="/dashboard/projects" className="font-medium text-foreground underline-offset-4 hover:underline">
                View all projects
              </Link>
            }
          />
          <StatCard
            label="Credits"
            value={
              credits.status === "ready" ? (
                <>
                  {formatCredits(credits.balance)}{" "}
                  <span className="text-sm font-normal text-muted-foreground">available</span>
                </>
              ) : (
                "Unavailable"
              )
            }
            icon={Coins}
            footer={
              <div className="space-y-2">
                {lowBalance ? (
                  <p>
                    Not enough credits for a new analysis, story or episode script.{" "}
                    <CreditTopUpHint path={creditPath} />
                  </p>
                ) : null}
                <Link
                  href="/dashboard/credits"
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                >
                  View usage
                </Link>
              </div>
            }
          />
          <StatCard
            label="Plan"
            value={!billing.available ? "Unavailable" : billing.unknownPlan ? "Unrecognized plan" : plan.name}
            icon={Sparkles}
            footer={
              <Link href="/dashboard/billing" className="font-medium text-foreground underline-offset-4 hover:underline">
                View plans
              </Link>
            }
          />
        </div>
      </section>

      <section aria-labelledby="actions-heading" className="space-y-4">
        <h2 id="actions-heading" className="text-base font-semibold">Quick actions</h2>
        <div className="grid gap-4 md:grid-cols-3">
          <ActionCard
            href="/dashboard/projects/new"
            title="Create a project"
            description="Start a new short-drama production."
            icon={Plus}
            primary
          />
          <ActionCard
            href="/dashboard/analyzer"
            title="Analyze a drama"
            description={`Break down the hooks, twists and pacing of a successful drama. ${ANALYZE_COST}.`}
            icon={ScanSearch}
          />
          <ActionCard
            href="/dashboard/stories/new"
            title="Create a story"
            description={`Turn an idea into a story bible and an episode-by-episode outline. ${STORY_COST}.`}
            icon={BookOpen}
          />
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2 2xl:grid-cols-3">
        <section aria-labelledby="recent-heading" className="lg:col-span-2 2xl:col-span-1">
          <Card className="h-full shadow-xs">
            <CardHeader>
              <CardTitle>
                <h2 id="recent-heading">Recently updated</h2>
              </CardTitle>
              {recent.length > 0 ? (
                <CardAction>
                  <Button asChild variant="ghost" size="sm">
                    <Link href="/dashboard/projects">View all</Link>
                  </Button>
                </CardAction>
              ) : null}
            </CardHeader>
            <CardContent>
              {recent.length === 0 ? (
                <EmptyState
                  headingLevel="h3"
                  icon={FolderKanban}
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
                />
              ) : (
                <ul className="-mx-2 divide-y">
                  {recent.map((project) => (
                    <li key={project.id}>
                      <Link
                        href={`/dashboard/projects/${project.id}`}
                        className="flex items-center justify-between gap-4 rounded-md px-2 py-3 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{project.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            Updated{" "}
                            <time dateTime={project.updatedAt}>{formatRelativeDate(project.updatedAt)}</time>
                          </span>
                        </span>
                        <ProjectStatusBadge status={project.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </section>

        <RecentAnalyses analyses={analyses} />
        <RecentStories stories={stories} />
      </div>
    </div>
  );
}

function RecentAnalyses({ analyses }: { analyses: AnalysisSummary[] | null }) {
  return (
    <section aria-labelledby="recent-analyses-heading">
      <Card className="h-full shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="recent-analyses-heading">Recent analyses</h2>
          </CardTitle>
          {analyses && analyses.length > 0 ? (
            <CardAction>
              <Button asChild variant="ghost" size="sm">
                <Link href="/dashboard/analyzer">View all</Link>
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {analyses === null ? (
            <p className="text-sm text-muted-foreground" role="alert">
              We couldn&apos;t load your analyses. Please refresh to try again.
            </p>
          ) : analyses.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={ScanSearch}
              title="No analyses yet"
              description={`Paste a script, transcript or synopsis to see its hook, structure and likely retention mechanisms. ${ANALYZE_COST}.`}
              action={
                <Button asChild>
                  <Link href="/dashboard/analyzer">
                    <ScanSearch aria-hidden="true" />
                    Analyze a drama
                  </Link>
                </Button>
              }
            />
          ) : (
            <ul className="-mx-2 divide-y">
              {analyses.map((analysis) => (
                <li key={analysis.id}>
                  <Link
                    href={`/dashboard/analyzer/${analysis.id}`}
                    className="flex items-center justify-between gap-4 rounded-md px-2 py-3 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{analysis.title}</span>
                      <span className="block text-xs text-muted-foreground">
                        {sourceKindLabel(analysis.sourceKind)} ·{" "}
                        <time dateTime={analysis.createdAt}>{formatRelativeDate(analysis.createdAt)}</time>
                      </span>
                    </span>
                    <AnalysisStatusBadge status={analysis.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function RecentStories({ stories }: { stories: StorySummary[] | null }) {
  return (
    <section aria-labelledby="recent-stories-heading">
      <Card className="h-full shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="recent-stories-heading">Recent stories</h2>
          </CardTitle>
          {stories && stories.length > 0 ? (
            <CardAction>
              <Button asChild variant="ghost" size="sm">
                <Link href="/dashboard/stories">View all</Link>
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {stories === null ? (
            <p className="text-sm text-muted-foreground" role="alert">
              We couldn&apos;t load your stories. Please refresh to try again.
            </p>
          ) : stories.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={BookOpen}
              title="No stories yet"
              description={`Write a short brief and get a story bible, then an episode-by-episode outline. ${STORY_COST}.`}
              action={
                <Button asChild>
                  <Link href="/dashboard/stories/new">
                    <BookOpen aria-hidden="true" />
                    Create a story
                  </Link>
                </Button>
              }
            />
          ) : (
            <ul className="-mx-2 divide-y">
              {stories.map((story) => (
                <li key={story.id}>
                  <Link
                    href={`/dashboard/stories/${story.id}`}
                    className="flex items-center justify-between gap-4 rounded-md px-2 py-3 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{story.title}</span>
                      <span className="block text-xs text-muted-foreground">
                        {[genreLabel(story.genre), `${story.episodeCount} episodes`].filter(Boolean).join(" · ")} ·{" "}
                        <time dateTime={story.updatedAt}>{formatRelativeDate(story.updatedAt)}</time>
                      </span>
                    </span>
                    <StoryStatusBadge
                      state={story.hasVersion ? { kind: "generated", versionNumber: null } : { kind: "draft" }}
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
