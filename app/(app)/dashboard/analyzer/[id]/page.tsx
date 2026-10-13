import { BookOpen, CircleAlert, Copy, Info, Plus, RotateCcw } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnalysisReport, reportSections } from "@/components/analyzer/analysis-report";
import { AnalysisStatusBadge } from "@/components/analyzer/analysis-status-badge";
import { creditOutcome } from "@/components/analyzer/labels";
import { ProcessingState } from "@/components/analyzer/processing-state";
import { SourceText } from "@/components/analyzer/source-text";
import { PageHeader } from "@/components/dashboard/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { describeFailure } from "@/lib/analyzer/errors";
import { getAnalyzerService } from "@/lib/analyzer/service";
import { requireUser } from "@/lib/auth/session";
import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { getAnalysis, readAnalysis, type AnalysisDetail } from "@/lib/db/analyses";
import { getProject } from "@/lib/db/projects";
import { formatDateTime } from "@/lib/format";
import { creditsLabel, genreDisplay, sourceKindDisplay, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { logger } from "@/lib/logger";

export async function generateMetadata(props: PageProps<"/dashboard/analyzer/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  const analysis = await getAnalysis(id).catch(() => null);
  // The analysis's own title is data (shown as written); only a missing one gets the page's language.
  if (analysis) return { title: analysis.title };
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.analyzer.notFound.title };
}

/** Interrupted (processing past the point it could still be running) or a refund that didn't go through. */
function needsSettling(analysis: AnalysisDetail, now = Date.now()): boolean {
  if (analysis.status === "failed") return !analysis.creditsRefunded;
  return analysis.status === "processing" && now - Date.parse(analysis.updatedAt) > ANALYSIS_STALE_AFTER_MS;
}

/**
 * Lazy recovery: settle this user's unfinished analyses (fail + refund,
 * idempotent) and read this one again, uncached.
 */
async function settleAndReload(userId: string, analysis: AnalysisDetail): Promise<AnalysisDetail> {
  try {
    await getAnalyzerService().settleUnfinished(userId);
    return (await readAnalysis(analysis.id)) ?? analysis;
  } catch (error) {
    logger.error("analyzer.detail_settle_failed", { analysisId: analysis.id, error });
    return analysis;
  }
}

export default async function AnalysisPage(props: PageProps<"/dashboard/analyzer/[id]">) {
  const { user } = await requireUser();
  const { id } = await props.params;
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.analyzer.detail;
  // Memoized: generateMetadata above shares this query.
  let analysis = await getAnalysis(id);
  if (!analysis) notFound();

  if (needsSettling(analysis)) analysis = await settleAndReload(user.id, analysis);

  const project = analysis.projectId ? await getProject(analysis.projectId).catch(() => null) : null;
  const newAnalysisHref = project ? `/dashboard/analyzer?project=${project.id}` : "/dashboard/analyzer";
  // A completed, readable analysis can inspire a new story (its patterns, not its plot), in the same project.
  const storyParams = new URLSearchParams({ analysis: analysis.id });
  if (project) storyParams.set("project", project.id);
  const newStoryHref =
    analysis.status === "completed" && analysis.analysis ? `/dashboard/stories/new?${storyParams.toString()}` : null;
  // The same inputs, prefilled on the analyzer: submitting them is a new analysis, charged again.
  const rerunHref =
    analysis.status === "completed" ? `/dashboard/analyzer?rerun=${encodeURIComponent(analysis.id)}` : null;
  /** Running an analysis again starts a new one (display only — the server charges). */
  const rerunCost = creditsLabel(CREDIT_COSTS.ANALYZE_DRAMA, i18n);

  return (
    <div className="space-y-8">
      {/* Same element across refreshes, so the status change is announced. */}
      <p className="sr-only" role="status">
        {m.statusAnnouncements[analysis.status]}
      </p>

      <PageHeader
        title={analysis.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <AnalysisStatusBadge status={analysis.status} i18n={i18n} />
            {/* One item, so the separator never dangles when the line wraps. */}
            <span>
              {sourceKindDisplay(analysis.sourceKind, i18n)}
              <span aria-hidden="true" className="mx-2">
                ·
              </span>
              <time dateTime={analysis.createdAt}>{formatDateTime(analysis.createdAt, i18n.locale)}</time>
            </span>
          </span>
        }
        actions={
          <>
            {newStoryHref ? (
              <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                <Link href={newStoryHref}>
                  <BookOpen aria-hidden="true" />
                  {m.writeStory}
                </Link>
              </Button>
            ) : null}
            {rerunHref ? (
              <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                <Link href={rerunHref}>
                  <Copy aria-hidden="true" />
                  {t(m.runAgain, { cost: rerunCost })}
                  <span className="sr-only">
                    {" "}
                    {m.runAgainNew}
                  </span>
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
              <Link href={newAnalysisHref}>
                <Plus aria-hidden="true" />
                {m.newAnalysis}
              </Link>
            </Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem] xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-6">
          {analysis.status === "processing" ? (
            <ProcessingState />
          ) : analysis.status === "failed" ? (
            <FailedState analysis={analysis} i18n={i18n} />
          ) : analysis.analysis ? (
            <>
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Info className="size-4 shrink-0" aria-hidden="true" />
                {m.aiNote}
              </p>
              <AnalysisReport analysis={analysis.analysis} i18n={i18n} />
            </>
          ) : (
            <Alert>
              <CircleAlert />
              <AlertTitle>{m.unreadableTitle}</AlertTitle>
              <AlertDescription>{m.unreadableDescription}</AlertDescription>
            </Alert>
          )}
          <SourceText text={analysis.sourceText} sourceKind={analysis.sourceKind} i18n={i18n} />
        </div>

        <aside className="space-y-6 lg:sticky lg:top-20 lg:self-start" aria-label={m.asideLabel}>
          <DetailsCard analysis={analysis} projectName={project?.name ?? null} i18n={i18n} />
          {analysis.status === "completed" && analysis.analysis ? (
            <nav aria-labelledby="analysis-contents-heading" className="hidden rounded-xl border p-4 lg:block">
              <h2 id="analysis-contents-heading" className="text-sm font-semibold">
                {m.contentsHeading}
              </h2>
              <ul className="mt-2 space-y-0.5 text-sm">
                {reportSections(i18n).map((section) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className="block rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      {section.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function FailedState({ analysis, i18n }: { analysis: AnalysisDetail; i18n: AppI18n }) {
  const m = i18n.m.analyzer.detail;
  const credits = creditOutcome(analysis, i18n);
  return (
    <Card className="shadow-xs">
      <CardHeader>
        <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <CircleAlert className="size-5" aria-hidden="true" />
        </div>
        <CardTitle>
          <h2 className="text-lg font-semibold">{m.failedTitle}</h2>
        </CardTitle>
        <CardDescription className="space-y-1">
          <span className="block">{describeFailure(analysis.errorCode)}</span>
          <span className="block">{credits.description}</span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild className="h-11 px-4">
          <Link href={`/dashboard/analyzer?retry=${analysis.id}`}>
            <RotateCcw aria-hidden="true" />
            {m.tryAgain}
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function DetailsCard({
  analysis,
  projectName,
  i18n,
}: {
  analysis: AnalysisDetail;
  projectName: string | null;
  i18n: AppI18n;
}) {
  const m = i18n.m.analyzer.detail.details;
  const credits = creditOutcome(analysis, i18n);
  const rows: { key: string; label: string; value: React.ReactNode }[] = [
    {
      key: "created",
      label: m.created,
      value: <time dateTime={analysis.createdAt}>{formatDateTime(analysis.createdAt, i18n.locale)}</time>,
    },
    { key: "source", label: m.source, value: sourceKindDisplay(analysis.sourceKind, i18n) },
    { key: "genre", label: m.genre, value: genreDisplay(analysis.genre, i18n) ?? m.genreNone },
    {
      key: "project",
      label: m.project,
      value:
        analysis.projectId && projectName ? (
          <Link
            href={`/dashboard/projects/${analysis.projectId}`}
            className="rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {projectName}
          </Link>
        ) : (
          m.projectNone
        ),
    },
    {
      key: "credits",
      label: m.credits,
      value: (
        <>
          <span aria-hidden="true">{credits.label}</span>
          <span className="sr-only">{credits.description}</span>
        </>
      ),
    },
  ];

  return (
    <Card className="shadow-xs">
      <CardHeader>
        <CardTitle>
          <h2>{m.title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="space-y-3 text-sm">
          {rows.map((row) => (
            <div key={row.key} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 text-right font-medium break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
