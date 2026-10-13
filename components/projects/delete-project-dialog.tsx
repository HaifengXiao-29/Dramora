"use client";

import { Trash2 } from "lucide-react";
import { useActionState } from "react";
import { toast } from "sonner";

import { FormMessage, SubmitButton } from "@/components/forms/form-fields";
import { deleteProjectDescription } from "@/components/projects/delete-copy";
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
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import type { ProjectFormState } from "@/lib/projects/actions";

type DeleteProjectDialogProps = {
  /** Server action with the project id already bound. On success it redirects. */
  action: () => Promise<ProjectFormState>;
  projectName: string;
  /** "icon" renders a compact trigger for project cards. */
  variant?: "button" | "icon";
};

const initialState: ProjectFormState = { status: "idle" };

export function DeleteProjectDialog({ action, projectName, variant = "button" }: DeleteProjectDialogProps) {
  const i18n = useAppI18n();
  const m = i18n.m.projects.deleteDialog;

  async function submit() {
    const result = await action();
    if (result.status === "error") toast.error(result.message ?? m.failed);
    return result;
  }

  const [state, formAction, pending] = useActionState(submit, initialState);

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        {variant === "icon" ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-destructive"
            aria-label={t(m.triggerLabel, { name: projectName })}
          >
            <Trash2 />
          </Button>
        ) : (
          <Button variant="destructive">
            <Trash2 aria-hidden="true" />
            {m.trigger}
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.title}</AlertDialogTitle>
          <AlertDialogDescription>{deleteProjectDescription(projectName, i18n)}</AlertDialogDescription>
        </AlertDialogHeader>
        <FormMessage state={state} />
        {/* A plain submit button (not AlertDialogAction) keeps the dialog
            mounted until the action finishes, so errors can be shown. */}
        <form action={formAction}>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{m.cancel}</AlertDialogCancel>
            <SubmitButton
              pending={pending}
              pendingLabel={m.pending}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              {m.submit}
            </SubmitButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
