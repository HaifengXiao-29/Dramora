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
import { login, type AuthFormState } from "@/lib/auth/actions";

const initialState: AuthFormState = { status: "idle" };

export function LoginForm({ next }: { next?: string }) {
  const [state, formAction, pending] = useActionState(login, initialState);
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {next ? <input type="hidden" name="next" value={next} /> : null}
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
          autoComplete="current-password"
          required
          {...fieldA11y("password", errors.password)}
        />
        <FieldError id="password-error" errors={errors.password} />
        <p className="text-right text-sm">
          <Link
            href="/forgot-password"
            className="rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            Forgot password?
          </Link>
        </p>
      </div>

      <SubmitButton pending={pending} pendingLabel="Signing in…" className="w-full">
        Sign in
      </SubmitButton>
    </form>
  );
}

export function LoginFooter() {
  return (
    <p>
      Don&apos;t have an account?{" "}
      <Link href="/signup" className="font-medium text-foreground underline-offset-4 hover:underline">
        Sign up
      </Link>
    </p>
  );
}
