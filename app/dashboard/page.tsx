import { BookOpen, Coins, FolderKanban, Plus, ScanSearch, Sparkles } from "lucide-react";
import Link from "next/link";

import { AnalysisStatusBadge } from "@/components/analyzer/analysis-status-badge";
import { ActionCard } from "@/components/dashboard/action-card";
import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { sourceKindLabel } from "@/lib/config/analyzer";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { getPlan } from "@/lib/config/plans";
import { listAnalyses, type AnalysisSummary } from "@/lib/db/analyses";
import { getBillingState } from "@/lib/db/billing";
import { getCreditSummary } from "@/lib/db/credits";
import { getCurrentProfile } from "@/lib/db/profiles";
import { countProjects, getProjects } from "@/lib/db/projects";
import { formatRelativeDate } from "@/lib/format";
import { logger } from "@/lib/logger";

const RECENT_LIMIT = 5;

const ANALYZE_COST = `${formatCredits(CREDIT_COSTS.ANALYZE_DRAMA)} credits per analysis`;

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

export default async function DashboardPage() {
  const { user } = await requireUser();
  const [profile, projectCount, recent, credits, billing, analyses] = await Promise.all([
    getCurrentProfile(),
    countProjects(),
    getProjects({ limit: RECENT_LIMIT }),
    getCreditSummary(),
    getBillingState(),
    loadRecentAnalyses(),
  ]);

  const name = profile?.displayName || user.email?.split("@")[0];
  const plan = getPlan(billing.effectivePlanId);

  return (
    <div className="space-y-10">
      <PageHeader
        title={name ? `Welcome back, ${name}` : "Welcome back"}
        description="Turn your next idea into a short-drama series."
      />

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
              <Link href="/dashboard/credits" className="font-medium text-foreground underline-offset-4 hover:underline">
                View usage →
              </Link>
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
            title="Create a Project"
            description="Start a new short-drama production."
            icon={Plus}
            primary
          />
          <ActionCard
            href="/dashboard/analyzer"
            title="Analyze a Drama"
            description={`Break down the hooks, twists and pacing of a successful drama. ${ANALYZE_COST}.`}
            icon={ScanSearch}
          />
          <ActionCard
            href="/dashboard/stories"
            title="Create a Story"
            description="Turn an idea into a season arc and episode outline."
            icon={BookOpen}
            comingSoon
          />
        </div>
      </section>

      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-labelledby="recent-heading">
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
                  icon={FolderKanban}
                  title="No projects yet"
                  description="Create your first short-drama project to get started."
                  action={
                    <Button asChild>
                      <Link href="/dashboard/projects/new">
                        <Plus aria-hidden="true" />
                        Create Project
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
