import { z } from "zod";

import {
  GENRE_VALUES,
  PROJECT_LIMITS,
  STATUS_VALUES,
} from "@/lib/projects/constants";

/** Project ids are UUIDs; anything else can never match a row. */
export const projectIdSchema = z.guid();

const name = z
  .string({ error: "Enter a project name." })
  .trim()
  .min(1, "Enter a project name.")
  .max(
    PROJECT_LIMITS.nameMax,
    `Name must be at most ${PROJECT_LIMITS.nameMax} characters.`,
  );

/** Optional free text: blank input is stored as null. */
const description = z
  .string()
  .trim()
  .max(
    PROJECT_LIMITS.descriptionMax,
    `Description must be at most ${PROJECT_LIMITS.descriptionMax} characters.`,
  )
  .transform((value) => (value === "" ? null : value));

/** Optional genre: blank input is stored as null. */
const genre = z
  .union([z.literal(""), z.enum(GENRE_VALUES, "Choose a genre from the list.")])
  .transform((value) => (value === "" ? null : value));

export const createProjectSchema = z.object({
  name,
  description: description.prefault(""),
  genre: genre.prefault(""),
});

export const updateProjectSchema = createProjectSchema.extend({
  status: z.enum(STATUS_VALUES, "Choose a valid status."),
});

export type CreateProjectInput = z.output<typeof createProjectSchema>;
export type UpdateProjectInput = z.output<typeof updateProjectSchema>;
