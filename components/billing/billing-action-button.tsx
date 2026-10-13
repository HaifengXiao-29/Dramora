"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useEffect } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { BillingActionState } from "@/lib/billing/actions";
import { useAppI18n } from "@/lib/i18n/app-client";

type BillingActionButtonProps = {
  /** A billing server action; it either redirects to Stripe or returns a message. */
  action: (state: BillingActionState, formData: FormData) => Promise<BillingActionState>;
  /** Hidden form fields, e.g. { plan: "pro" } or { intent: "cancel" }. */
  fields: Record<string, string>;
  children: React.ReactNode;
  /** Shown while the action runs; "Redirecting…" (in the page's language) by default. */
  pendingLabel?: string;
  variant?: React.ComponentProps<typeof Button>["variant"];
  className?: string;
};

const initialState: BillingActionState = { status: "idle" };

/** Submits a billing server action; shows a spinner and reports the outcome as a toast. */
export function BillingActionButton({
  action,
  fields,
  children,
  pendingLabel,
  variant = "default",
  className,
}: BillingActionButtonProps) {
  const i18n = useAppI18n();
  const [state, formAction, pending] = useActionState(action, initialState);

  useEffect(() => {
    if (state.status === "error" && state.message) toast.error(state.message);
    if (state.status === "success" && state.message) toast.success(state.message);
  }, [state]);

  return (
    <form action={formAction} className={className}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Button type="submit" variant={variant} className="w-full" disabled={pending} aria-disabled={pending}>
        {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
        {pending ? (pendingLabel ?? i18n.m.billing.redirecting) : children}
      </Button>
    </form>
  );
}
