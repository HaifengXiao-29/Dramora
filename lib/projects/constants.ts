/**
 * Project domain constants. Safe to import from client and server code.
 * Status values must match the CHECK constraint on public.projects.status.
 */

export const PROJECT_GENRES = [
  { value: "romance", label: "Romance" },
  { value: "revenge", label: "Revenge" },
  { value: "family", label: "Family" },
  { value: "mystery", label: "Mystery" },
  { value: "thriller", label: "Thriller" },
  { value: "comedy", label: "Comedy" },
  { value: "fantasy", label: "Fantasy" },
  { value: "sci_fi", label: "Sci-Fi" },
  { value: "crime", label: "Crime" },
  { value: "historical", label: "Historical" },
  { value: "other", label: "Other" },
] as const;

export const PROJECT_STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "in_progress", label: "In progress" },
  { value: "completed", label: "Completed" },
  { value: "archived", label: "Archived" },
] as const;

export type ProjectGenre = (typeof PROJECT_GENRES)[number]["value"];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]["value"];

export const GENRE_VALUES = PROJECT_GENRES.map((g) => g.value) as [
  ProjectGenre,
  ...ProjectGenre[],
];
export const STATUS_VALUES = PROJECT_STATUSES.map((s) => s.value) as [
  ProjectStatus,
  ...ProjectStatus[],
];

export const PROJECT_LIMITS = {
  nameMax: 100,
  descriptionMax: 2000,
} as const;

export function isProjectStatus(value: string): value is ProjectStatus {
  return (STATUS_VALUES as string[]).includes(value);
}

export function genreLabel(value: string | null): string | null {
  if (!value) return null;
  return PROJECT_GENRES.find((g) => g.value === value)?.label ?? value;
}

export function statusLabel(value: ProjectStatus): string {
  return PROJECT_STATUSES.find((s) => s.value === value)?.label ?? value;
}
