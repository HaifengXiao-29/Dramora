import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

/**
 * What deleting a project does. Only the project row goes: analyses and
 * stories keep their rows with no project (foreign keys `on delete set null`),
 * and episode scripts belong to their story, so they stay too.
 *
 * A plain module (not the "use client" dialog) so server code and tests can
 * call it directly.
 */
export function deleteProjectDescription(projectName: string, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.projects.deleteDialog.description, { name: projectName });
}
