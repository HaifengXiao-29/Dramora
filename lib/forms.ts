import { z } from "zod";

/**
 * State returned by form Server Actions and consumed with `useActionState`.
 * `values` echoes back non-sensitive input so fields keep their content after
 * a failed submission (never include passwords).
 */
export type FormState<TField extends string = string> = {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Partial<Record<TField, string[]>>;
  values?: Partial<Record<TField, string>>;
};

export const idleState: FormState = { status: "idle" };

/** Reads a text field from FormData; files and missing fields become "". */
export function getFormString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

/** Converts a failed Zod parse into a FormState with per-field errors. */
export function validationErrorState<TField extends string>(
  error: z.ZodError,
  values?: Partial<Record<TField, string>>,
): FormState<TField> {
  const { fieldErrors, formErrors } = z.flattenError(error);
  return {
    status: "error",
    message: formErrors[0] ?? "Please fix the highlighted fields.",
    fieldErrors: fieldErrors as Partial<Record<TField, string[]>>,
    values,
  };
}
