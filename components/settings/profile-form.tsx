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
import { useAppI18n } from "@/lib/i18n/app-client";
import { updateProfileAction, type ProfileFormState } from "@/lib/profile/actions";
import { DISPLAY_NAME_MAX } from "@/lib/validation/profile";

type ProfileFormProps = {
  displayName: string | null;
  email: string | null;
};

export function ProfileForm({ displayName, email }: ProfileFormProps) {
  const { account } = useAppI18n().m;
  const m = account.profileForm;

  async function submit(state: ProfileFormState, formData: FormData) {
    const result = await updateProfileAction(state, formData);
    // The action's own message (server copy) wins; these only fill in when it has none.
    if (result.status === "success") toast.success(result.message ?? m.updated);
    if (result.status === "error" && !result.fieldErrors) {
      toast.error(result.message ?? m.updateFailed);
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
        <Label htmlFor="display-name">{m.displayName}</Label>
        <Input
          id="display-name"
          name="displayName"
          autoComplete="nickname"
          maxLength={DISPLAY_NAME_MAX}
          placeholder={m.displayNamePlaceholder}
          defaultValue={state.values?.displayName ?? displayName ?? ""}
          aria-invalid={errors.displayName?.length ? true : undefined}
          aria-describedby={
            errors.displayName?.length ? "display-name-error display-name-hint" : "display-name-hint"
          }
        />
        <p id="display-name-hint" className="text-xs text-muted-foreground">
          {m.displayNameHint}
        </p>
        <FieldError id="display-name-error" errors={errors.displayName} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="email">{account.fields.email}</Label>
        <Input
          id="email"
          type="email"
          value={email ?? ""}
          readOnly
          aria-describedby="email-hint"
          className="bg-muted/50 text-muted-foreground"
        />
        <p id="email-hint" className="text-xs text-muted-foreground">
          {m.emailHint}
        </p>
      </div>

      <div className="flex justify-end">
        <SubmitButton pending={pending} pendingLabel={m.submitting}>
          {m.submit}
        </SubmitButton>
      </div>
    </form>
  );
}
