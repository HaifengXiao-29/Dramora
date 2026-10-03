"use client";

import Link from "next/link";
import { useActionState } from "react";

import {
  FieldError,
  FormMessage,
  SubmitButton,
  fieldA11y,
} from "@/components/forms/form-fields";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signup, type AuthFormState } from "@/lib/auth/actions";
import { PASSWORD_MIN } from "@/lib/validation/auth";

const initialState: AuthFormState = { status: "idle" };

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signup, initialState);
  const errors = state.fieldErrors ?? {};

  // After a successful signup that needs email confirmation, replace the form
  // with the confirmation message so it cannot be resubmitted by accident.
  if (state.status === "success") {
    return <FormMessage state={state} />;
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormMessage state={state} />

      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          defaultValue={state.values?.email}
          {...fieldA11y("email", errors.email)}
        />
        <FieldError id="email-error" errors={errors.email} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN}
          aria-invalid={errors.password?.length ? true : undefined}
          aria-describedby={
            errors.password?.length ? "password-error password-hint" : "password-hint"
          }
        />
        <p id="password-hint" className="text-xs text-muted-foreground">
          At least {PASSWORD_MIN} characters.
        </p>
        <FieldError id="password-error" errors={errors.password} />
      </div>

      <SubmitButton pending={pending} pendingLabel="Creating account…" className="w-full">
        Create account
      </SubmitButton>
    </form>
  );
}

export function SignupFooter() {
  return (
    <p>
      Already have an account?{" "}
      <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
        Sign in
      </Link>
    </p>
  );
}
