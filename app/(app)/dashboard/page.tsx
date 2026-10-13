import { BookOpen, Coins, FolderKanban, Plus, ScanSearch, Sparkles } from "lucide-react";
import Link from "next/link";

import { AnalysisStatusBadge } from "@/components/analyzer/analysis-status-badge";
import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { ActionCard } from "@/components/dashboard/action-card";
import { analysisCostLabel, cannotAffordAnyAIRun, storyCostLabel } from "@/components/dashboard/credit-costs";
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
import { listAnalyses, type AnalysisSummary } from "@/lib/db/analyses";
import { listStories, type StorySummary } from "@/lib/db/stories";
import { getBillingState } from "@/lib/db/billing";
import { getCreditSummary } from "@/lib/db/credits";
import { getOnboardingFacts } from "@/lib/db/onboarding";
import { getCurrentProfile } from "@/lib/db/profiles";
import { countProjects, getProjects } from "@/lib/db/projects";
import { formatRelativeDate } from "@/lib/format";
import { genreDisplay, sourceKindDisplay, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";
import { logger } from "@/lib/logger";
import { deriveOnboarding, type Onboarding } from "@/lib/onboarding";

const RECENT_LIMIT = 5;

const linkClass = "font-medium text-foreground underline-offset-4 hover:underline";

/** "Updated 5 minutes ago" (the time in a <time> element). */
function updatedAt(iso: string, i18n: AppI18n) {
  return rich(
    i18n.m.dashboard.home.updated,
    { time: (date) => <time dateTime={iso}>{date}</time> },
    { date: formatRelativeDate(iso, undefined, i18n) },
  );
}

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
async function loadOnboarding(i18n: AppI18n): Promise<Onboarding | null> {
  try {
    return deriveOnboarding(await getOnboardingFacts(), i18n);
  } catch (error) {
    logger.error("dashboard.onboarding_failed", { error });
    return null;
  }
}

export default async function DashboardPage() {
  const { user } = await requireUser();
  const locale = await getRequestLocale();
  const i18n = getAppI18n(locale);
  const m = i18n.m.dashboard.home;
  const [profile, projectCount, recent, credits, billing, analyses, stories, onboarding, creditPath] =
    await Promise.all([
      getCurrentProfile(),
      countProjects(),
      getProjects({ limit: RECENT_LIMIT }),
      getCreditSummary(),
      getBillingState(),
      loadRecentAnalyses(),
      loadRecentStories(),
      loadOnboarding(i18n),
      getCreditTopUpPath(),
    ]);

  const name = profile?.displayName || user.email?.split("@")[0];
  const lowBalance = credits.status === "ready" && cannotAffordAnyAIRun(credits.balance);
  const analysisCost = analysisCostLabel(i18n);
  const storyCost = storyCostLabel(i18n);

  return (
    <div className="space-y-10">
      <PageHeader title={name ? t(m.welcome, { name }) : m.welcomeNoName} description={m.description} />

      {onboarding ? (
        <OnboardingGuide
          onboarding={onboarding}
          balance={credits.status === "ready" ? credits.balance : null}
          i18n={i18n}
        />
      ) : null}

      <section aria-labelledby="overview-heading" className="space-y-4">
        <h2 id="overview-heading" className="sr-only">{m.overviewHeading}</h2>
        <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
          <StatCard
            label={m.projects.label}
            value={projectCount}
            icon={FolderKanban}
            footer={
              <Link href="/dashboard/projects" className={linkClass}>
                {m.projects.viewAll}
              </Link>
            }
          />
          <StatCard
            label={m.credits.label}
            value={
              credits.status === "ready"
                ? rich(
                    m.credits.balance,
                    { muted: (text) => <span className="text-sm font-normal text-muted-foreground">{text}</span> },
                    { balance: formatNumber(credits.balance, locale) },
                  )
                : m.credits.unavailable
            }
            icon={Coins}
            footer={
              <div className="space-y-2">
                {lowBalance ? (
                  <p>{rich(m.credits.lowBalance, { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> })}</p>
                ) : null}
                <Link href="/dashboard/credits" className={linkClass}>
                  {m.credits.viewUsage}
                </Link>
              </div>
            }
          />
          <StatCard
            label={m.plan.label}
            value={
              !billing.available
                ? m.plan.unavailable
                : billing.unknownPlan
                  ? m.plan.unknown
                  : i18n.m.plans.plan[billing.effectivePlanId].name
            }
            icon={Sparkles}
            footer={
              <Link href="/dashboard/billing" className={linkClass}>
                {m.plan.viewPlans}
              </Link>
            }
          />
        </div>
      </section>

      <section aria-labelledby="actions-heading" className="space-y-4">
        <h2 id="actions-heading" className="text-base font-semibold">{m.quickActionsHeading}</h2>
        <div className="grid gap-4 md:grid-cols-3">
          <ActionCard
            href="/dashboard/projects/new"
            title={m.actions.project.title}
            description={m.actions.project.description}
            icon={Plus}
            primary
            i18n={i18n}
          />
          <ActionCard
            href="/dashboard/analyzer"
            title={m.actions.analyze.title}
            description={t(m.actions.analyze.description, { cost: analysisCost })}
            icon={ScanSearch}
            i18n={i18n}
          />
          <ActionCard
            href="/dashboard/stories/new"
            title={m.actions.story.title}
            description={t(m.actions.story.description, { cost: storyCost })}
            icon={BookOpen}
            i18n={i18n}
          />
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2 2xl:grid-cols-3">
        <section aria-labelledby="recent-heading" className="lg:col-span-2 2xl:col-span-1">
          <Card className="h-full shadow-xs">
            <CardHeader>
              <CardTitle>
                <h2 id="recent-heading">{m.recentProjects.heading}</h2>
              </CardTitle>
              {recent.length > 0 ? (
                <CardAction>
                  <Button asChild variant="ghost" size="sm">
                    <Link href="/dashboard/projects">{m.viewAll}</Link>
                  </Button>
                </CardAction>
              ) : null}
            </CardHeader>
            <CardContent>
              {recent.length === 0 ? (
                <EmptyState
                  headingLevel="h3"
                  icon={FolderKanban}
                  title={m.recentProjects.emptyTitle}
                  description={m.recentProjects.emptyDescription}
                  action={
                    <Button asChild>
                      <Link href="/dashboard/projects/new">
                        <Plus aria-hidden="true" />
                        {m.recentProjects.create}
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
                          <span className="block text-xs text-muted-foreground">{updatedAt(project.updatedAt, i18n)}</span>
                        </span>
                        <ProjectStatusBadge status={project.status} i18n={i18n} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </section>

        <RecentAnalyses analyses={analyses} i18n={i18n} cost={analysisCost} />
        <RecentStories stories={stories} i18n={i18n} cost={storyCost} />
      </div>
    </div>
  );
}

function RecentAnalyses({ analyses, i18n, cost }: { analyses: AnalysisSummary[] | null; i18n: AppI18n; cost: string }) {
  const m = i18n.m.dashboard.home;
  return (
    <section aria-labelledby="recent-analyses-heading">
      <Card className="h-full shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="recent-analyses-heading">{m.recentAnalyses.heading}</h2>
          </CardTitle>
          {analyses && analyses.length > 0 ? (
            <CardAction>
              <Button asChild variant="ghost" size="sm">
                <Link href="/dashboard/analyzer">{m.viewAll}</Link>
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {analyses === null ? (
            <p className="text-sm text-muted-foreground" role="alert">
              {m.recentAnalyses.loadFailed}
            </p>
          ) : analyses.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={ScanSearch}
              title={m.recentAnalyses.emptyTitle}
              description={t(m.recentAnalyses.emptyDescription, { cost })}
              action={
                <Button asChild>
                  <Link href="/dashboard/analyzer">
                    <ScanSearch aria-hidden="true" />
                    {m.recentAnalyses.analyze}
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
                        {sourceKindDisplay(analysis.sourceKind, i18n)} ·{" "}
                        <time dateTime={analysis.createdAt}>{formatRelativeDate(analysis.createdAt, undefined, i18n)}</time>
                      </span>
                    </span>
                    <AnalysisStatusBadge status={analysis.status} i18n={i18n} />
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

/** A story's genre and episode count, e.g. "Romance · 20 episodes". */
function storyMeta(story: StorySummary, i18n: AppI18n): string {
  const episodes = t(i18n.m.dashboard.home.recentStories.episodes, { count: story.episodeCount });
  return [genreDisplay(story.genre, i18n), episodes].filter(Boolean).join(" · ");
}

function RecentStories({ stories, i18n, cost }: { stories: StorySummary[] | null; i18n: AppI18n; cost: string }) {
  const m = i18n.m.dashboard.home;
  return (
    <section aria-labelledby="recent-stories-heading">
      <Card className="h-full shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="recent-stories-heading">{m.recentStories.heading}</h2>
          </CardTitle>
          {stories && stories.length > 0 ? (
            <CardAction>
              <Button asChild variant="ghost" size="sm">
                <Link href="/dashboard/stories">{m.viewAll}</Link>
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {stories === null ? (
            <p className="text-sm text-muted-foreground" role="alert">
              {m.recentStories.loadFailed}
            </p>
          ) : stories.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={BookOpen}
              title={m.recentStories.emptyTitle}
              description={t(m.recentStories.emptyDescription, { cost })}
              action={
                <Button asChild>
                  <Link href="/dashboard/stories/new">
                    <BookOpen aria-hidden="true" />
                    {m.recentStories.create}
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
                        {storyMeta(story, i18n)} ·{" "}
                        <time dateTime={story.updatedAt}>{formatRelativeDate(story.updatedAt, undefined, i18n)}</time>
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
          )}
        </CardContent>
      </Card>
    </section>
  );
}
