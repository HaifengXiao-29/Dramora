import { z } from "zod";

export const DISPLAY_NAME_MAX = 100;

/**
 * Display name: trimmed, at most 100 characters (matches the DB constraint),
 * no control characters. Blank clears the name (the app then shows the email).
 */
export const updateProfileSchema = z.object({
  displayName: z
    .string({ error: "Enter a display name." })
    .trim()
    .max(DISPLAY_NAME_MAX, `Display name must be at most ${DISPLAY_NAME_MAX} characters.`)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Display name contains invalid characters.")
    .transform((value) => (value === "" ? null : value)),
});

export type UpdateProfileInput = z.output<typeof updateProfileSchema>;
