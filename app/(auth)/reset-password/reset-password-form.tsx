"use client";

import Link from "next/link";
import { useActionState } from "react";

import { FieldError, FormMessage, SubmitButton } from "@/components/forms/form-fields";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resetPassword, type ResetPasswordState } from "@/lib/auth/password-actions";
import { PASSWORD_RESET_MESSAGES } from "@/lib/auth/password-errors";
import { PASSWORD_MIN } from "@/lib/validation/auth";

const initialState: ResetPasswordState = { status: "idle" };

export function ResetPasswordForm({ email }: { email: string | null }) {
  const [state, formAction, pending] = useActionState(resetPassword, initialState);
  const errors = state.fieldErrors ?? {};
  const passwordInvalid = Boolean(errors.password?.length);
  const confirmInvalid = Boolean(errors.confirmPassword?.length);
  const linkExpired = state.status === "error" && state.message === PASSWORD_RESET_MESSAGES.LINK_EXPIRED;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormMessage state={state} />
      {linkExpired ? (
        <p className="text-sm">
          <Link href="/forgot-password" className="font-medium underline underline-offset-4">
            Request a new reset link
          </Link>
        </p>
      ) : null}

      {/* Lets password managers save the new password for the right account. */}
      {email ? (
        <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="password">New password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN}
          aria-invalid={passwordInvalid || undefined}
          aria-describedby={passwordInvalid ? "password-error password-hint" : "password-hint"}
        />
        <p id="password-hint" className="text-xs text-muted-foreground">
          At least {PASSWORD_MIN} characters.
        </p>
        <FieldError id="password-error" errors={errors.password} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="confirmPassword">Confirm new password</Label>
        <Input
          id="confirmPassword"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          aria-invalid={confirmInvalid || undefined}
          aria-describedby={confirmInvalid ? "confirmPassword-error" : undefined}
        />
        <FieldError id="confirmPassword-error" errors={errors.confirmPassword} />
      </div>

      <SubmitButton pending={pending} pendingLabel="Saving…" className="w-full">
        Save new password
      </SubmitButton>
    </form>
  );
}
