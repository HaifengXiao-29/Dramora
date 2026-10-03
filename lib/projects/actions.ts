"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { getAuthContext } from "@/lib/auth/session";
import { createProject, deleteProject, updateProject } from "@/lib/db/projects";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import {
  getFormString,
  validationErrorState,
  type FormState,
} from "@/lib/forms";
import { logger } from "@/lib/logger";
import { withNotice } from "@/lib/notices";
import {
  createProjectSchema,
  updateProjectSchema,
} from "@/lib/validation/project";

export type ProjectField = "name" | "description" | "genre" | "status";
export type ProjectFormState = FormState<ProjectField>;

function readProjectForm(formData: FormData) {
  return {
    name: getFormString(formData, "name"),
    description: getFormString(formData, "description"),
    genre: getFormString(formData, "genre"),
    status: getFormString(formData, "status"),
  };
}

/** Converts a thrown error into a user-safe FormState. */
function errorState(
  error: unknown,
  values?: ProjectFormState["values"],
): ProjectFormState {
  if (isAppError(error)) {
    return { status: "error", message: error.message, values };
  }
  logger.error("projects.unexpected_error", { error });
  return { status: "error", message: ERROR_MESSAGES.DATABASE, values };
}

export async function createProjectAction(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const values = readProjectForm(formData);
  const parsed = createProjectSchema.safeParse(values);
  if (!parsed.success) {
    return validationErrorState<ProjectField>(parsed.error, values);
  }

  let projectId: string;
  try {
    const project = await createProject(parsed.data);
    projectId = project.id;
  } catch (error) {
    return errorState(error, values);
  }

  // The session was verified by createProject (memoized per request).
  const context = await getAuthContext().catch(() => null);
  if (context) await track("project_created", { userId: context.user.id });

  revalidatePath("/dashboard", "layout");
  redirect(withNotice(`/dashboard/projects/${projectId}`, "project-created"));
}

/** Bind the project id on the server-rendered page: action.bind(null, id). */
export async function updateProjectAction(
  projectId: string,
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const values = readProjectForm(formData);
  const parsed = updateProjectSchema.safeParse(values);
  if (!parsed.success) {
    return validationErrorState<ProjectField>(parsed.error, values);
  }

  try {
    await updateProject(projectId, parsed.data);
  } catch (error) {
    return errorState(error, values);
  }

  revalidatePath("/dashboard", "layout");
  return { status: "success", message: "Project updated." };
}

/** Bind the project id on the server-rendered page: action.bind(null, id). */
export async function deleteProjectAction(
  projectId: string,
): Promise<ProjectFormState> {
  try {
    await deleteProject(projectId);
  } catch (error) {
    return errorState(error);
  }

  revalidatePath("/dashboard", "layout");
  redirect(withNotice("/dashboard/projects", "project-deleted"));
}
