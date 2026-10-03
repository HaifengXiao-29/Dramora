"use server";

import { z } from "zod";

import { getAuthContext } from "@/lib/auth/session";
import { listAnalyses, type AnalysisPage } from "@/lib/db/analyses";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { analysisIdSchema } from "@/lib/validation/analyzer";

/**
 * Read-only: the next page of the signed-in user's analysis history. The
 * cursor is opaque to the browser ("<created_at>|<id>" of the last row shown)
 * and is validated here, so a tampered cursor is an error rather than a
 * silent jump back to the first page. RLS scopes every row to the user.
 */

export type LoadMoreAnalysesResult =
  | { status: "ok"; page: AnalysisPage }
  | { status: "error"; message: string };

const cursorSchema = z
  .string()
  .max(100)
  .refine((value) => {
    const [createdAt, id, ...rest] = value.split("|");
    return (
      rest.length === 0 &&
      Boolean(createdAt) &&
      /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}(:?\d{2})?)?$/.test(createdAt) &&
      !Number.isNaN(Date.parse(createdAt)) &&
      analysisIdSchema.safeParse(id).success
    );
  });

const projectFilterSchema = analysisIdSchema.optional();

export async function loadMoreAnalyses(cursor: string, projectId?: string): Promise<LoadMoreAnalysesResult> {
  const context = await getAuthContext();
  if (!context) return { status: "error", message: ERROR_MESSAGES.UNAUTHORIZED };

  const parsedCursor = cursorSchema.safeParse(cursor);
  const parsedProject = projectFilterSchema.safeParse(projectId);
  if (!parsedCursor.success || !parsedProject.success) {
    logger.warn("analyses.invalid_cursor", { userId: context.user.id, source: "load_more" });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }

  try {
    const page = await listAnalyses({ cursor: parsedCursor.data, projectId: parsedProject.data });
    return { status: "ok", page };
  } catch (error) {
    if (isAppError(error)) return { status: "error", message: error.message };
    logger.error("analyses.load_more_unexpected", { userId: context.user.id, error });
    return { status: "error", message: ERROR_MESSAGES.DATABASE };
  }
}
