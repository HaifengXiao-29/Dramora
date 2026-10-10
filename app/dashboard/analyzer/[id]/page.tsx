import { BookOpen, CircleAlert, Copy, Info, Plus, RotateCcw } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnalysisReport, REPORT_SECTIONS } from "@/components/analyzer/analysis-report";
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
import { ANALYSIS_STALE_AFTER_MS, sourceKindLabel } from "@/lib/config/analyzer";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { getAnalysis, readAnalysis, type AnalysisDetail } from "@/lib/db/analyses";
import { getProject } from "@/lib/db/projects";
import { formatDateTime } from "@/lib/format";
import { logger } from "@/lib/logger";
import { genreLabel } from "@/lib/projects/constants";

export async function generateMetadata(props: PageProps<"/dashboard/analyzer/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  const analysis = await getAnalysis(id).catch(() => null);
  return { title: analysis?.title ?? "Analysis not found" };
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

/** Running an analysis again starts a new one (display only — the server charges). */
const RERUN_COST = `${formatCredits(CREDIT_COSTS.ANALYZE_DRAMA)} credits`;

const STATUS_ANNOUNCEMENTS: Record<AnalysisDetail["status"], string> = {
  processing: "Analysis in progress.",
  completed: "Analysis complete.",
  failed: "Analysis failed.",
};

export default async function AnalysisPage(props: PageProps<"/dashboard/analyzer/[id]">) {
  const { user } = await requireUser();
  const { id } = await props.params;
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

  return (
    <div className="space-y-8">
      {/* Same element across refreshes, so the status change is announced. */}
      <p className="sr-only" role="status">
        {STATUS_ANNOUNCEMENTS[analysis.status]}
      </p>

      <PageHeader
        title={analysis.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <AnalysisStatusBadge status={analysis.status} />
            {/* One item, so the separator never dangles when the line wraps. */}
            <span>
              {sourceKindLabel(analysis.sourceKind)}
              <span aria-hidden="true" className="mx-2">
                ·
              </span>
              <time dateTime={analysis.createdAt}>{formatDateTime(analysis.createdAt)}</time>
            </span>
          </span>
        }
        actions={
          <>
            {newStoryHref ? (
              <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                <Link href={newStoryHref}>
                  <BookOpen aria-hidden="true" />
                  Write a story inspired by this
                </Link>
              </Button>
            ) : null}
            {rerunHref ? (
              <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                <Link href={rerunHref}>
                  <Copy aria-hidden="true" />
                  Run again · {RERUN_COST}
                  <span className="sr-only"> (a new analysis)</span>
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
              <Link href={newAnalysisHref}>
                <Plus aria-hidden="true" />
                New analysis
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
            <FailedState analysis={analysis} />
          ) : analysis.analysis ? (
            <>
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Info className="size-4 shrink-0" aria-hidden="true" />
                AI analysis — interpretations, not guarantees.
              </p>
              <AnalysisReport analysis={analysis.analysis} />
            </>
          ) : (
            <Alert>
              <CircleAlert />
              <AlertTitle>This analysis can&apos;t be displayed</AlertTitle>
              <AlertDescription>
                It was saved in a format this version of the app can&apos;t read. Your other analyses are unaffected.
              </AlertDescription>
            </Alert>
          )}
          <SourceText text={analysis.sourceText} sourceKind={analysis.sourceKind} />
        </div>

        <aside className="space-y-6 lg:sticky lg:top-20 lg:self-start" aria-label="Analysis details">
          <DetailsCard analysis={analysis} projectName={project?.name ?? null} />
          {analysis.status === "completed" && analysis.analysis ? (
            <nav aria-labelledby="analysis-contents-heading" className="hidden rounded-xl border p-4 lg:block">
              <h2 id="analysis-contents-heading" className="text-sm font-semibold">
                On this page
              </h2>
              <ul className="mt-2 space-y-0.5 text-sm">
                {REPORT_SECTIONS.map((section) => (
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

function FailedState({ analysis }: { analysis: AnalysisDetail }) {
  const credits = creditOutcome(analysis);
  return (
    <Card className="shadow-xs">
      <CardHeader>
        <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <CircleAlert className="size-5" aria-hidden="true" />
        </div>
        <CardTitle>
          <h2 className="text-lg font-semibold">This analysis didn&apos;t complete</h2>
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
            Try again
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function DetailsCard({ analysis, projectName }: { analysis: AnalysisDetail; projectName: string | null }) {
  const credits = creditOutcome(analysis);
  const rows: { label: string; value: React.ReactNode }[] = [
    { label: "Created", value: <time dateTime={analysis.createdAt}>{formatDateTime(analysis.createdAt)}</time> },
    { label: "Source", value: sourceKindLabel(analysis.sourceKind) },
    { label: "Genre", value: genreLabel(analysis.genre) ?? "Not specified" },
    {
      label: "Project",
      value:
        analysis.projectId && projectName ? (
          <Link
            href={`/dashboard/projects/${analysis.projectId}`}
            className="rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {projectName}
          </Link>
        ) : (
          "None"
        ),
    },
    {
      label: "Credits",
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
          <h2>Details</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="space-y-3 text-sm">
          {rows.map((row) => (
            <div key={row.label} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 text-right font-medium break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
