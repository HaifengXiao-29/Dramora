"use client";

import { useActionState } from "react";
import { toast } from "sonner";

import {
  FieldError,
  FormMessage,
  SubmitButton,
} from "@/components/forms/form-fields";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateProfileAction, type ProfileFormState } from "@/lib/profile/actions";
import { DISPLAY_NAME_MAX } from "@/lib/validation/profile";

type ProfileFormProps = {
  displayName: string | null;
  email: string | null;
};

export function ProfileForm({ displayName, email }: ProfileFormProps) {
  async function submit(state: ProfileFormState, formData: FormData) {
    const result = await updateProfileAction(state, formData);
    if (result.status === "success") toast.success(result.message ?? "Profile updated.");
    if (result.status === "error" && !result.fieldErrors) {
      toast.error(result.message ?? "Could not update your profile.");
    }
    return result;
  }

  const [state, formAction, pending] = useActionState(submit, { status: "idle" });
  const errors = state.fieldErrors ?? {};
  // Successful saves are confirmed by toast; only show errors inline.
  const inlineState = state.status === "error" ? state : { status: "idle" as const };

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <FormMessage state={inlineState} />

      <div className="space-y-2">
        <Label htmlFor="display-name">Display name</Label>
        <Input
          id="display-name"
          name="displayName"
          autoComplete="nickname"
          maxLength={DISPLAY_NAME_MAX}
          placeholder="How should we greet you?"
          defaultValue={state.values?.displayName ?? displayName ?? ""}
          aria-invalid={errors.displayName?.length ? true : undefined}
          aria-describedby={
            errors.displayName?.length ? "display-name-error display-name-hint" : "display-name-hint"
          }
        />
        <p id="display-name-hint" className="text-xs text-muted-foreground">
          Shown in the app. Leave blank to use your email address.
        </p>
        <FieldError id="display-name-error" errors={errors.displayName} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          value={email ?? ""}
          readOnly
          aria-describedby="email-hint"
          className="bg-muted/50 text-muted-foreground"
        />
        <p id="email-hint" className="text-xs text-muted-foreground">
          Your sign-in email can&apos;t be changed here.
        </p>
      </div>

      <div className="flex justify-end">
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save changes
        </SubmitButton>
      </div>
    </form>
  );
}
