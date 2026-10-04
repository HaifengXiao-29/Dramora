"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { ANALYZER_ERROR_MESSAGES, isAnalyzerError, type AnalyzerErrorCode } from "@/lib/analyzer/errors";
import { getAnalyzerService } from "@/lib/analyzer/service";
import { getAuthContext } from "@/lib/auth/session";
import { getProject } from "@/lib/db/projects";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { logger } from "@/lib/logger";
import { analyzeFormSchema, type AnalyzeFormField } from "@/lib/validation/analyzer";

/**
 * Drama Analyzer server action. The browser sends only the form: the user
 * comes from the session, the project is checked against the user's own
 * projects (RLS), and the cost, model and limits are decided on the server.
 */

export type AnalyzeFormState = FormState<AnalyzeFormField> & {
  /** Set when the failure was settled without a charge (or refunded), so the form can offer a fresh retry. */
  retryable?: boolean;
};

/**
 * Refusals by the per-user limits: nothing was claimed or charged, and
 * resubmitting right away would only be refused again.
 */
const NOT_RETRYABLE: readonly AnalyzerErrorCode[] = ["RUNNING_LIMIT", "FAILURE_LIMIT", "ATTEMPT_LIMIT"];

/**
 * Refusals that started nothing — no run claimed (or the claim undone at
 * once), nothing charged, no AI call — so they record no analytics: a client
 * resubmitting them can't write rows. INSUFFICIENT_CREDITS is still recorded
 * (a funnel signal); each one used an attempt, so the hourly limit bounds it.
 */
const PRE_CLAIM: readonly AnalyzerErrorCode[] = ["ANALYZER_UNAVAILABLE", ...NOT_RETRYABLE];

function readForm(formData: FormData) {
  return {
    requestId: getFormString(formData, "requestId"),
    projectId: getFormString(formData, "projectId"),
    title: getFormString(formData, "title"),
    sourceKind: getFormString(formData, "sourceKind") || "other",
    genre: getFormString(formData, "genre"),
    sourceText: getFormString(formData, "sourceText"),
  };
}

/** Analytics for a new (not replayed, not refused) analysis: started, then completed or failed. No content. */
async function trackAnalysis(
  userId: string,
  input: { sourceKind: string; projectId: string | null },
  failure: AnalyzerErrorCode | "INTERNAL" | null,
) {
  const base = { source_kind: input.sourceKind };
  await track("analyzer_started", { userId, properties: { ...base, with_project: input.projectId !== null } });
  if (failure) await track("analyzer_failed", { userId, properties: { ...base, reason: failure } });
  else await track("analyzer_completed", { userId, properties: base });
}

export async function analyzeDrama(_prev: AnalyzeFormState, formData: FormData): Promise<AnalyzeFormState> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: ANALYZER_ERROR_MESSAGES.UNAUTHORIZED };

  const values = readForm(formData);
  const parsed = analyzeFormSchema.safeParse(values);
  // Echo back everything except the request id (a new one is issued per attempt).
  const echo = {
    projectId: values.projectId,
    title: values.title,
    sourceKind: values.sourceKind,
    genre: values.genre,
    sourceText: values.sourceText,
  };
  if (!parsed.success) {
    const state: AnalyzeFormState = validationErrorState<AnalyzeFormField>(parsed.error, echo);
    // The request id is a hidden field: report its problem at the form level.
    const requestIdError = state.fieldErrors?.requestId?.[0];
    if (requestIdError) return { ...state, message: requestIdError, retryable: true };
    return state;
  }

  const input = parsed.data;
  if (input.projectId && !(await getProject(input.projectId))) {
    return { status: "error", message: ANALYZER_ERROR_MESSAGES.PROJECT_NOT_FOUND, values: echo };
  }

  let analysisId: string;
  try {
    const outcome = await getAnalyzerService().analyze({
      userId: context.user.id,
      requestId: input.requestId,
      projectId: input.projectId,
      title: input.title,
      sourceKind: input.sourceKind as "script" | "transcript" | "synopsis" | "other",
      genre: input.genre,
      sourceText: input.sourceText,
    });
    analysisId = outcome.analysisId;
    if (!outcome.replayed) await trackAnalysis(context.user.id, input, null);
  } catch (error) {
    if (!(isAnalyzerError(error) && PRE_CLAIM.includes(error.code))) {
      await trackAnalysis(context.user.id, input, isAnalyzerError(error) ? error.code : "INTERNAL");
    }
    // Credits changed (charged and refunded) or not; either way refresh the balance shown.
    revalidatePath("/dashboard", "layout");
    if (isAnalyzerError(error)) {
      return { status: "error", message: error.message, values: echo, retryable: !NOT_RETRYABLE.includes(error.code) };
    }
    logger.error("analyzer.action_failed", { userId: context.user.id, error });
    return { status: "error", message: ANALYZER_ERROR_MESSAGES.ANALYSIS_FAILED, values: echo, retryable: true };
  }

  revalidatePath("/dashboard", "layout");
  redirect(`/dashboard/analyzer/${analysisId}`);
}
