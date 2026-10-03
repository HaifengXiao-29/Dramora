"use server";

import { revalidatePath } from "next/cache";

import { updateDisplayName } from "@/lib/db/profiles";
import { ERROR_MESSAGES, isAppError } from "@/lib/errors";
import {
  getFormString,
  validationErrorState,
  type FormState,
} from "@/lib/forms";
import { logger } from "@/lib/logger";
import { updateProfileSchema } from "@/lib/validation/profile";

export type ProfileField = "displayName";
export type ProfileFormState = FormState<ProfileField>;

export async function updateProfileAction(
  _prev: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const values = { displayName: getFormString(formData, "displayName") };
  const parsed = updateProfileSchema.safeParse(values);
  if (!parsed.success) {
    return validationErrorState<ProfileField>(parsed.error, values);
  }

  try {
    await updateDisplayName(parsed.data.displayName);
  } catch (error) {
    if (!isAppError(error)) logger.error("profile.unexpected_error", { error });
    const message = isAppError(error) ? error.message : ERROR_MESSAGES.DATABASE;
    return { status: "error", message, values };
  }

  // The sidebar and dashboard greeting show the display name.
  revalidatePath("/dashboard", "layout");
  return {
    status: "success",
    message: "Profile updated.",
    values: { displayName: parsed.data.displayName ?? "" },
  };
}
