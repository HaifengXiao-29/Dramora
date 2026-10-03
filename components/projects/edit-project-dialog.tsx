"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";

import { ProjectForm, type ProjectFormDefaults } from "@/components/projects/project-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { ProjectFormState } from "@/lib/projects/actions";

type EditProjectDialogProps = {
  /** Server action with the project id already bound. */
  action: (state: ProjectFormState, formData: FormData) => Promise<ProjectFormState>;
  defaults: ProjectFormDefaults;
};

export function EditProjectDialog({ action, defaults }: EditProjectDialogProps) {
  const [open, setOpen] = useState(false);

  // Close the dialog once the update succeeds; keep it open to show errors.
  async function submit(state: ProjectFormState, formData: FormData) {
    const result = await action(state, formData);
    if (result.status === "success") setOpen(false);
    return result;
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Pencil aria-hidden="true" />
          Edit
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit project</DialogTitle>
          <DialogDescription>Update the details of this project.</DialogDescription>
        </DialogHeader>
        <ProjectForm
          action={submit}
          defaults={defaults}
          showStatus
          submitLabel="Save changes"
          pendingLabel="Saving…"
          footer={
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
