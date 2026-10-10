import { Copy, RotateCcw } from "lucide-react";
import type { Metadata } from "next";

import { AnalysisHistory } from "@/components/analyzer/analysis-history";
import { AnalyzerForm, type AnalyzerFormDefaults } from "@/components/analyzer/analyzer-form";
import { PageHeader } from "@/components/dashboard/page-header";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { isAIConfigured } from "@/lib/ai/config";
import { getAnalyzerService } from "@/lib/analyzer/service";
import { requireUser } from "@/lib/auth/session";
import { getCreditTopUpPath } from "@/lib/billing/credit-path.server";
import { SOURCE_KINDS, type SourceKind } from "@/lib/config/analyzer";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { getAnalysis, listAnalyses, type AnalysisDetail } from "@/lib/db/analyses";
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

/**
 * An earlier analysis whose inputs prefill the form: "Try again" from a failed
 * one (?retry=) or "Run again" from a completed one (?rerun=). Read through
 * RLS, so only the user's own. Submitting is always a new analysis with its own
 * request id, charged separately.
 */
type PrefillSource = { mode: "retry" | "rerun"; analysis: AnalysisDetail };

const PREFILL_STATUS: Record<PrefillSource["mode"], AnalysisDetail["status"]> = {
  retry: "failed",
  rerun: "completed",
};

async function loadPrefillSource(
  retryId: string | undefined,
  rerunId: string | undefined,
): Promise<PrefillSource | null> {
  const mode = retryId ? "retry" : rerunId ? "rerun" : null;
  const id = mode === "retry" ? retryId : rerunId;
  if (!mode || !id) return null;
  try {
    const analysis = await getAnalysis(id);
    return analysis?.status === PREFILL_STATUS[mode] ? { mode, analysis } : null;
  } catch (error) {
    logger.warn("analyzer.retry_source_failed", { mode, error });
    return null;
  }
}

export default async function AnalyzerPage(props: PageProps<"/dashboard/analyzer">) {
  const { user } = await requireUser();
  const searchParams = await props.searchParams;

  await settleInterrupted(user.id);

  const [projects, credits, firstPage, prefill, creditPath] = await Promise.all([
    getProjects(),
    getCreditSummary(),
    loadFirstPage(),
    loadPrefillSource(firstParam(searchParams.retry), firstParam(searchParams.rerun)),
    getCreditTopUpPath(),
  ]);
  const source = prefill?.analysis ?? null;

  const projectNames: Record<string, string> = Object.fromEntries(projects.map((p) => [p.id, p.name]));
  const isOwnProject = (id: string | null | undefined): id is string => Boolean(id && projectNames[id]);
  const requestedProject = firstParam(searchParams.project);

  const defaults: AnalyzerFormDefaults = source
    ? {
        projectId: isOwnProject(source.projectId) ? source.projectId : "",
        title: source.title,
        sourceKind: isSourceKind(source.sourceKind) ? source.sourceKind : "other",
        genre: source.genre && (GENRE_VALUES as readonly string[]).includes(source.genre) ? source.genre : "",
        sourceText: source.sourceText,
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
            {prefill?.mode === "retry" ? (
              <Alert role="status">
                <RotateCcw />
                <AlertDescription>
                  We restored the text from your failed analysis. Review it and try again.
                </AlertDescription>
              </Alert>
            ) : prefill?.mode === "rerun" ? (
              <Alert role="status">
                <Copy />
                <AlertDescription>
                  We copied the details and text of &ldquo;{prefill.analysis.title}&rdquo;. Running it again is a new
                  analysis that costs {formatCredits(CREDIT_COSTS.ANALYZE_DRAMA)} credits; the earlier one stays in
                  your history.
                </AlertDescription>
              </Alert>
            ) : null}
            <AnalyzerForm
              // Remount when the restored source or preselected project changes.
              key={prefill ? `${prefill.mode}:${prefill.analysis.id}` : defaults.projectId || "new"}
              projects={projects.map((p) => ({ id: p.id, name: p.name }))}
              defaults={defaults}
              cost={CREDIT_COSTS.ANALYZE_DRAMA}
              balance={credits.status === "ready" ? credits.balance : null}
              creditPath={creditPath}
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
