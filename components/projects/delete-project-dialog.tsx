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
  async function submit() {
    const result = await action();
    if (result.status === "error") toast.error(result.message ?? "Could not delete the project.");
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
            aria-label={`Delete ${projectName}`}
          >
            <Trash2 />
          </Button>
        ) : (
          <Button variant="destructive">
            <Trash2 aria-hidden="true" />
            Delete
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this project?</AlertDialogTitle>
          <AlertDialogDescription>{deleteProjectDescription(projectName)}</AlertDialogDescription>
        </AlertDialogHeader>
        <FormMessage state={state} />
        {/* A plain submit button (not AlertDialogAction) keeps the dialog
            mounted until the action finishes, so errors can be shown. */}
        <form action={formAction}>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <SubmitButton
              pending={pending}
              pendingLabel="Deleting…"
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Delete project
            </SubmitButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
