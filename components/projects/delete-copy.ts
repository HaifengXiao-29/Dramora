/**
 * What deleting a project does. Only the project row goes: analyses and
 * stories keep their rows with no project (foreign keys `on delete set null`),
 * and episode scripts belong to their story, so they stay too.
 *
 * A plain module (not the "use client" dialog) so server code and tests can
 * call it directly.
 */
export function deleteProjectDescription(projectName: string): string {
  return `“${projectName}” will be deleted. Its analyses, stories and episode scripts are kept and stay in your account without a project. This cannot be undone.`;
}
