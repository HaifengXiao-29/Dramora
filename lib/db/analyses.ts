import "server-only";

import { cache } from "react";

import { parseDramaAnalysis, type DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { requireUser } from "@/lib/auth/session";
import { ANALYSIS_HISTORY_PAGE_SIZE } from "@/lib/config/analyzer";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { analysisIdSchema } from "@/lib/validation/analyzer";

/**
 * The signed-in user's Drama Analyzer results, read through their RLS client
 * (users can only ever see their own rows; internal columns aren't granted).
 */

export type AnalysisStatus = "processing" | "completed" | "failed";

export type AnalysisSummary = {
  id: string;
  title: string;
  projectId: string | null;
  sourceKind: string;
  genre: string | null;
  sourcePreview: string;
  sourceChars: number;
  status: AnalysisStatus;
  creditsCharged: number;
  creditsRefunded: boolean;
  createdAt: string;
};

export type AnalysisDetail = AnalysisSummary & {
  sourceText: string;
  errorCode: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** The validated analysis, or null when not completed (or the stored JSON is unreadable). */
  analysis: DramaAnalysis | null;
};

export type AnalysisPage = { items: AnalysisSummary[]; nextCursor: string | null };

const SUMMARY_COLUMNS =
  "id, title, project_id, source_kind, genre, source_preview, source_chars, status, credits_charged, credits_refunded, created_at" as const;

type SummaryRow = {
  id: string;
  title: string;
  project_id: string | null;
  source_kind: string;
  genre: string | null;
  source_preview: string | null;
  source_chars: number | null;
  status: string;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
};

function toSummary(row: SummaryRow): AnalysisSummary {
  return {
    id: row.id,
    title: row.title,
    projectId: row.project_id,
    sourceKind: row.source_kind,
    genre: row.genre,
    sourcePreview: row.source_preview ?? "",
    sourceChars: row.source_chars ?? 0,
    status: row.status as AnalysisStatus,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    createdAt: row.created_at,
  };
}

/** Cursor = "<created_at>|<id>" of the last row on the previous page. */
function parseCursor(cursor: string | undefined): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  const [createdAt, id] = cursor.split("|");
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt)) || !analysisIdSchema.safeParse(id).success) return null;
  return { createdAt, id };
}

/** One page of the user's analyses, newest first (optionally for one project). */
export async function listAnalyses(
  options: { projectId?: string; status?: AnalysisStatus; cursor?: string; limit?: number } = {},
): Promise<AnalysisPage> {
  const { supabase, user } = await requireUser();
  const limit = Math.min(options.limit ?? ANALYSIS_HISTORY_PAGE_SIZE, ANALYSIS_HISTORY_PAGE_SIZE);

  let query = supabase
    .from("drama_analyses")
    .select(SUMMARY_COLUMNS)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (options.projectId) query = query.eq("project_id", options.projectId);
  if (options.status) query = query.eq("status", options.status);
  const cursor = parseCursor(options.cursor);
  if (cursor) {
    query = query.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`);
  }

  const { data, error } = await query;
  if (error) {
    logger.error("analyses.list_failed", { userId: user.id, error });
    throw new AppError("DATABASE", { cause: error });
  }

  const rows = data as SummaryRow[];
  const items = rows.slice(0, limit).map(toSummary);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? `${last.createdAt}|${last.id}` : null };
}

/**
 * The analysis, or null if it doesn't exist or isn't the user's. Not memoized:
 * use after a write in the same request (e.g. settling an interrupted analysis).
 */
export async function readAnalysis(id: string): Promise<AnalysisDetail | null> {
  if (!analysisIdSchema.safeParse(id).success) return null;
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("drama_analyses")
    .select(`${SUMMARY_COLUMNS}, source_text, error_code, completed_at, updated_at, analysis`)
    .eq("id", id)
    .eq("user_id", user.id)
    // A page may settle an interrupted analysis and re-read it in the same render.
    .abortSignal(new AbortController().signal)
    .maybeSingle();

  if (error) {
    logger.error("analyses.get_failed", { userId: user.id, analysisId: id, error });
    throw new AppError("DATABASE", { cause: error });
  }
  if (!data) return null;

  const row = data as SummaryRow & {
    source_text: string;
    error_code: string | null;
    completed_at: string | null;
    updated_at: string;
    analysis: unknown;
  };

  let analysis: DramaAnalysis | null = null;
  if (row.status === "completed") {
    const parsed = parseDramaAnalysis(row.analysis);
    if (parsed.success) analysis = parsed.data;
    else logger.error("analyses.stored_analysis_invalid", { analysisId: id });
  }

  return {
    ...toSummary(row),
    sourceText: row.source_text,
    errorCode: row.error_code,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
    analysis,
  };
}

/** readAnalysis, memoized per request (metadata and page share one query). */
export const getAnalysis = cache(readAnalysis);
