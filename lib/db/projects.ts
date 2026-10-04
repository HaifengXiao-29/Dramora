import "server-only";

import { cache } from "react";

import { getAuthContext, type AuthContext } from "@/lib/auth/session";
import { USER_ROW_LIMIT_HINTS } from "@/lib/config/limits";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { isProjectStatus, type ProjectStatus } from "@/lib/projects/constants";
import {
  projectIdSchema,
  type CreateProjectInput,
  type UpdateProjectInput,
} from "@/lib/validation/project";
import type { Tables } from "@/types/database";

/**
 * Project data access. The only module that queries `public.projects`.
 *
 * Every function runs as the signed-in user, so PostgreSQL RLS is the final
 * authority on access. Queries additionally filter by user_id as defense in
 * depth, and ownership is always taken from the session — never from input.
 */

export type Project = {
  id: string;
  name: string;
  description: string | null;
  genre: string | null;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
};

const PROJECT_COLUMNS =
  "id, name, description, genre, status, created_at, updated_at" as const;

type ProjectRow = Pick<
  Tables<"projects">,
  | "id"
  | "name"
  | "description"
  | "genre"
  | "status"
  | "created_at"
  | "updated_at"
>;

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    genre: row.genre,
    status: isProjectStatus(row.status) ? row.status : "draft",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function requireAuth(): Promise<AuthContext> {
  const context = await getAuthContext();
  if (!context) {
    throw new AppError("UNAUTHORIZED");
  }
  return context;
}

/**
 * Hint of the error the database raises when a user already has the maximum
 * number of projects (projects_enforce_user_limit,
 * supabase/migrations/20261009120000_hardening.sql; lib/config/limits.ts).
 */
export const PROJECT_LIMIT_HINT = USER_ROW_LIMIT_HINTS.projects;

function databaseError(
  operation: string,
  error: unknown,
  context: Record<string, unknown>,
): AppError {
  logger.error(`projects.${operation}_failed`, { ...context, error });
  return new AppError("DATABASE", { cause: error });
}

/** The user's projects, most recently updated first. */
export async function getProjects(options: { limit?: number } = {}): Promise<Project[]> {
  const { supabase, user } = await requireAuth();

  let query = supabase
    .from("projects")
    .select(PROJECT_COLUMNS)
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false });
  if (options.limit) query = query.limit(options.limit);

  const { data, error } = await query;

  if (error) throw databaseError("list", error, { userId: user.id });
  return data.map(toProject);
}

/**
 * Returns the project, or null if it does not exist or is not the user's.
 * Memoized per request (metadata and page share one query).
 */
export const getProject = cache(async (id: string): Promise<Project | null> => {
  const { supabase, user } = await requireAuth();

  if (!projectIdSchema.safeParse(id).success) {
    return null;
  }

  const { data, error } = await supabase
    .from("projects")
    .select(PROJECT_COLUMNS)
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) throw databaseError("get", error, { userId: user.id, projectId: id });
  return data ? toProject(data) : null;
});

export async function countProjects(): Promise<number> {
  const { supabase, user } = await requireAuth();

  const { count, error } = await supabase
    .from("projects")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);

  if (error) throw databaseError("count", error, { userId: user.id });
  return count ?? 0;
}

export async function createProject(input: CreateProjectInput): Promise<Project> {
  const { supabase, user } = await requireAuth();

  const { data, error } = await supabase
    .from("projects")
    .insert({
      user_id: user.id,
      name: input.name,
      description: input.description,
      genre: input.genre,
    })
    .select(PROJECT_COLUMNS)
    .single();

  if (error) {
    if (error.hint === PROJECT_LIMIT_HINT) {
      // The user is at the cap: expected, not a server failure.
      logger.warn("projects.limit_reached", { userId: user.id });
      throw new AppError("PROJECT_LIMIT", { cause: error });
    }
    throw databaseError("create", error, { userId: user.id });
  }

  logger.info("project.created", { userId: user.id, projectId: data.id });
  return toProject(data);
}

export async function updateProject(
  id: string,
  input: UpdateProjectInput,
): Promise<Project> {
  const { supabase, user } = await requireAuth();

  if (!projectIdSchema.safeParse(id).success) {
    throw new AppError("NOT_FOUND");
  }

  const { data, error } = await supabase
    .from("projects")
    .update({
      name: input.name,
      description: input.description,
      genre: input.genre,
      status: input.status,
    })
    .eq("id", id)
    .eq("user_id", user.id)
    .select(PROJECT_COLUMNS)
    .maybeSingle();

  if (error) throw databaseError("update", error, { userId: user.id, projectId: id });
  // RLS hides other users' rows, so "not yours" is indistinguishable from
  // "does not exist" — intentionally.
  if (!data) throw new AppError("NOT_FOUND");

  logger.info("project.updated", { userId: user.id, projectId: id });
  return toProject(data);
}

export async function deleteProject(id: string): Promise<void> {
  const { supabase, user } = await requireAuth();

  if (!projectIdSchema.safeParse(id).success) {
    throw new AppError("NOT_FOUND");
  }

  const { data, error } = await supabase
    .from("projects")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id");

  if (error) throw databaseError("delete", error, { userId: user.id, projectId: id });
  if (data.length === 0) throw new AppError("NOT_FOUND");

  logger.info("project.deleted", { userId: user.id, projectId: id });
}
