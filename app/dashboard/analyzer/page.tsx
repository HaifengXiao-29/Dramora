import { RotateCcw } from "lucide-react";
import type { Metadata } from "next";

import { AnalysisHistory } from "@/components/analyzer/analysis-history";
import { AnalyzerForm, type AnalyzerFormDefaults } from "@/components/analyzer/analyzer-form";
import { PageHeader } from "@/components/dashboard/page-header";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { isAIConfigured } from "@/lib/ai/config";
import { getAnalyzerService } from "@/lib/analyzer/service";
import { requireUser } from "@/lib/auth/session";
import { SOURCE_KINDS, type SourceKind } from "@/lib/config/analyzer";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { getAnalysis, listAnalyses } from "@/lib/db/analyses";
import { getCreditSummary } from "@/lib/db/credits";
import { getProjects } from "@/lib/db/projects";
import { logger } from "@/lib/logger";
import { GENRE_VALUES } from "@/lib/projects/constants";

export const metadata: Metadata = {
  title: "Analyzer",
};

/**
 * The analyze server action runs on this page and waits for the model (up to
 * two attempts, see lib/ai/operations.ts), so give it room beyond the platform
 * default. Analyses still running past this are settled as interrupted.
 */
export const maxDuration = 300;

const COVERS = [
  { title: "Hook & premise", description: "What grabs attention in the first seconds, and why." },
  { title: "Story structure", description: "Setup to cliffhanger on a timeline, with missing beats marked." },
  { title: "Characters", description: "Roles, goals, motivations, conflicts and arcs." },
  { title: "Retention", description: "Curiosity gaps, reveals, reversals and episode-ending hooks." },
  { title: "Pacing & emotion", description: "Where it speeds up or drags, and the emotions it targets." },
  { title: "Reusable patterns", description: "Observations turned into patterns you can write with." },
];

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isSourceKind(value: string): value is SourceKind {
  return SOURCE_KINDS.some((kind) => kind.value === value);
}

async function settleInterrupted(userId: string) {
  // Fails and refunds analyses that were interrupted mid-run, so the balance
  // and history below are accurate. Idempotent; never blocks the page.
  try {
    await getAnalyzerService().settleUnfinished(userId);
  } catch (error) {
    logger.error("analyzer.page_settle_failed", { userId, error });
  }
}

async function loadFirstPage() {
  try {
    return await listAnalyses();
  } catch (error) {
    logger.error("analyzer.history_page_failed", { error });
    return null;
  }
}

/** "Try again" from a failed analysis restores what was submitted (read through RLS, so only the user's own). */
async function loadRetrySource(id: string | undefined) {
  if (!id) return null;
  try {
    const analysis = await getAnalysis(id);
    return analysis?.status === "failed" ? analysis : null;
  } catch (error) {
    logger.warn("analyzer.retry_source_failed", { error });
    return null;
  }
}

export default async function AnalyzerPage(props: PageProps<"/dashboard/analyzer">) {
  const { user } = await requireUser();
  const searchParams = await props.searchParams;

  await settleInterrupted(user.id);

  const [projects, credits, firstPage, retry] = await Promise.all([
    getProjects(),
    getCreditSummary(),
    loadFirstPage(),
    loadRetrySource(firstParam(searchParams.retry)),
  ]);

  const projectNames: Record<string, string> = Object.fromEntries(projects.map((p) => [p.id, p.name]));
  const isOwnProject = (id: string | null | undefined): id is string => Boolean(id && projectNames[id]);
  const requestedProject = firstParam(searchParams.project);

  const defaults: AnalyzerFormDefaults = retry
    ? {
        projectId: isOwnProject(retry.projectId) ? retry.projectId : "",
        title: retry.title,
        sourceKind: isSourceKind(retry.sourceKind) ? retry.sourceKind : "other",
        genre: retry.genre && (GENRE_VALUES as readonly string[]).includes(retry.genre) ? retry.genre : "",
        sourceText: retry.sourceText,
      }
    : {
        projectId: isOwnProject(requestedProject) ? requestedProject : "",
        title: "",
        sourceKind: "script",
        genre: "",
        sourceText: "",
      };

  return (
    <div className="space-y-8">
      <PageHeader
        title="Drama Analyzer"
        description="Paste a short drama to see how it hooks viewers, how it's built, and why people keep watching."
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2>New analysis</h2>
            </CardTitle>
            <CardDescription>
              Paste a script, transcript or synopsis. The analysis is saved to your history.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {retry ? (
              <Alert role="status">
                <RotateCcw />
                <AlertDescription>
                  We restored the text from your failed analysis. Review it and try again.
                </AlertDescription>
              </Alert>
            ) : null}
            <AnalyzerForm
              // Remount when the restored source or preselected project changes.
              key={retry?.id ?? (defaults.projectId || "new")}
              projects={projects.map((p) => ({ id: p.id, name: p.name }))}
              defaults={defaults}
              cost={CREDIT_COSTS.ANALYZE_DRAMA}
              balance={credits.status === "ready" ? credits.balance : null}
              available={isAIConfigured()}
            />
          </CardContent>
        </Card>

        <aside aria-labelledby="analyzer-covers-heading" className="h-fit rounded-xl border bg-muted/30 p-5">
          <h2 id="analyzer-covers-heading" className="text-sm font-semibold">
            What you&apos;ll get
          </h2>
          <ul className="mt-4 space-y-4">
            {COVERS.map((item) => (
              <li key={item.title}>
                <p className="text-sm font-medium">{item.title}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{item.description}</p>
              </li>
            ))}
          </ul>
          <p className="mt-5 border-t pt-4 text-xs text-muted-foreground">
            The analysis is an AI interpretation, not a guarantee of performance. If it fails, your credits are
            refunded automatically.
          </p>
        </aside>
      </div>

      <section aria-labelledby="analyzer-history-heading">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2 id="analyzer-history-heading">History</h2>
            </CardTitle>
            <CardDescription>Your previous analyses, newest first.</CardDescription>
          </CardHeader>
          <CardContent>
            {firstPage ? (
              <AnalysisHistory initialPage={firstPage} projectNames={projectNames} />
            ) : (
              <p className="text-sm text-muted-foreground" role="alert">
                We couldn&apos;t load your analyses. Please refresh to try again.
              </p>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
