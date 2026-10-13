"use client";

import { useActionState, useState } from "react";
import { toast } from "sonner";

import { SubmitButton } from "@/components/forms/form-fields";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { BillingActionState } from "@/lib/billing/actions";
import { useAppI18n } from "@/lib/i18n/app-client";

type ConfirmBillingActionProps = {
  /** A billing server action; it either redirects to Stripe or returns a message. */
  action: (state: BillingActionState, formData: FormData) => Promise<BillingActionState>;
  /** Hidden form fields, e.g. { plan: "pro" }. */
  fields?: Record<string, string>;
  triggerLabel: string;
  triggerVariant?: React.ComponentProps<typeof Button>["variant"];
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  /** Label of the button that closes the dialog without acting; "Cancel" (in the page's language) by default. */
  dismissLabel?: string;
  destructive?: boolean;
};

const initialState: BillingActionState = { status: "idle" };

/** A billing action that changes money or plans: always confirmed in a dialog first. */
export function ConfirmBillingAction({
  action,
  fields = {},
  triggerLabel,
  triggerVariant = "outline",
  title,
  description,
  confirmLabel,
  pendingLabel,
  dismissLabel,
  destructive = false,
}: ConfirmBillingActionProps) {
  const i18n = useAppI18n();
  const [open, setOpen] = useState(false);

  async function submit(previous: BillingActionState, formData: FormData) {
    // Some actions redirect to Stripe instead of returning.
    const result = await action(previous, formData);
    if (result.status === "error" && result.message) toast.error(result.message);
    if (result.status === "success") {
      if (result.message) toast.success(result.message);
      setOpen(false);
    }
    return result;
  }

  const [, formAction, pending] = useActionState(submit, initialState);

  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button variant={triggerVariant} className="w-full">
          {triggerLabel}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {/* A plain submit button keeps the dialog open until the action finishes. */}
        <form action={formAction}>
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{dismissLabel ?? i18n.m.billing.confirmDismiss}</AlertDialogCancel>
            <SubmitButton
              pending={pending}
              pendingLabel={pendingLabel}
              className={destructive ? "bg-destructive text-white hover:bg-destructive/90" : undefined}
            >
              {confirmLabel}
            </SubmitButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
