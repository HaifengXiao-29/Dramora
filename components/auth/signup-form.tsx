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
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { PASSWORD_MIN } from "@/lib/validation/auth";

const initialState: AuthFormState = { status: "idle" };

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signup, initialState);
  const errors = state.fieldErrors ?? {};
  const { account: m } = useAppI18n().m;

  // After a successful signup that needs email confirmation, replace the form
  // with the confirmation message so it cannot be resubmitted by accident.
  if (state.status === "success") {
    return <FormMessage state={state} />;
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormMessage state={state} />

      <div className="space-y-2">
        <Label htmlFor="email">{m.fields.email}</Label>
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
        <Label htmlFor="password">{m.fields.password}</Label>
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
          {t(m.fields.passwordHint, { count: PASSWORD_MIN })}
        </p>
        <FieldError id="password-error" errors={errors.password} />
      </div>

      <SubmitButton pending={pending} pendingLabel={m.signup.submitting} className="w-full">
        {m.signup.submit}
      </SubmitButton>
    </form>
  );
}

export function SignupFooter() {
  const { account: m } = useAppI18n().m;
  return (
    <p>
      {rich(m.signup.footer, {
        link: (text) => (
          <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
            {text}
          </Link>
        ),
      })}
    </p>
  );
}
