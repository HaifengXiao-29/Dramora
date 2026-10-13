"use client";

import { useActionState, useEffect, useRef, useState } from "react";

import { Notice } from "@/components/auth/notice";
import { FieldError, FormMessage, SubmitButton, fieldA11y } from "@/components/forms/form-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requestPasswordReset, type ForgotPasswordState } from "@/lib/auth/password-actions";
import { useAppI18n } from "@/lib/i18n/app-client";

const initialState: ForgotPasswordState = { status: "idle" };

type ForgotPasswordFormProps = {
  defaultEmail?: string;
  /** Arrived from a reset link that couldn't be used (`?error=link_expired`). */
  linkExpired?: boolean;
};

type Attempt = { count: number; email?: string };

/**
 * Request form, then the account-neutral confirmation. "Send another link"
 * remounts the form (a fresh action state), prefilled with the address just
 * used and focused.
 */
export function ForgotPasswordForm({ defaultEmail, linkExpired = false }: ForgotPasswordFormProps) {
  const [attempt, setAttempt] = useState<Attempt>({ count: 0 });

  return (
    <ResetRequest
      key={attempt.count}
      defaultEmail={attempt.email ?? defaultEmail}
      // About the link that brought the user here: stale once a new one was sent.
      linkExpired={linkExpired && attempt.count === 0}
      focusOnMount={attempt.count > 0}
      onSendAnother={(email) => setAttempt((prev) => ({ count: prev.count + 1, email: email ?? prev.email }))}
    />
  );
}

type ResetRequestProps = {
  defaultEmail?: string;
  linkExpired: boolean;
  focusOnMount: boolean;
  onSendAnother: (email: string | undefined) => void;
};

function ResetRequest({ defaultEmail, linkExpired, focusOnMount, onSendAnother }: ResetRequestProps) {
  const [state, formAction, pending] = useActionState(requestPasswordReset, initialState);
  const errors = state.fieldErrors ?? {};
  const emailRef = useFocusOnMount<HTMLInputElement>(focusOnMount);
  const { account: m } = useAppI18n().m;

  // Replace the form with the confirmation, so it isn't resubmitted by accident.
  if (state.status === "success") {
    return <SentConfirmation state={state} onSendAnother={() => onSendAnother(state.values?.email)} />;
  }

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {linkExpired ? (
        <Notice variant="warning">{m.forgotPassword.linkExpired}</Notice>
      ) : null}
      <FormMessage state={state} />

      <div className="space-y-2">
        <Label htmlFor="email">{m.fields.email}</Label>
        <Input
          ref={emailRef}
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          defaultValue={state.values?.email ?? defaultEmail}
          {...fieldA11y("email", errors.email)}
        />
        <FieldError id="email-error" errors={errors.email} />
      </div>

      <SubmitButton pending={pending} pendingLabel={m.forgotPassword.submitting} className="w-full">
        {m.forgotPassword.submit}
      </SubmitButton>
    </form>
  );
}

function SentConfirmation({ state, onSendAnother }: { state: ForgotPasswordState; onSendAnother: () => void }) {
  // Focused when it appears: a newly inserted status message isn't reliably announced.
  const messageRef = useFocusOnMount<HTMLDivElement>(true);
  const { account: m } = useAppI18n().m;

  return (
    <div className="space-y-4">
      <div ref={messageRef} tabIndex={-1} className="outline-none">
        <FormMessage state={state} />
      </div>
      <Button type="button" variant="outline" className="w-full" onClick={onSendAnother}>
        {m.forgotPassword.sendAnother}
      </Button>
    </div>
  );
}

/** Focuses the element once, when it mounts (not on every re-render). */
function useFocusOnMount<T extends HTMLElement>(enabled: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (enabled) ref.current?.focus();
  }, [enabled]);
  return ref;
}
