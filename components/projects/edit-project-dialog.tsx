"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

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
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import type { ProjectFormState } from "@/lib/projects/actions";

type EditProjectDialogProps = {
  /** Server action with the project id already bound. */
  action: (state: ProjectFormState, formData: FormData) => Promise<ProjectFormState>;
  defaults: ProjectFormDefaults;
  /** "icon" renders a compact trigger for project cards. */
  variant?: "button" | "icon";
};

export function EditProjectDialog({ action, defaults, variant = "button" }: EditProjectDialogProps) {
  const [open, setOpen] = useState(false);
  const m = useAppI18n().m.projects.editDialog;

  // Close and confirm on success; keep the dialog open to show errors.
  async function submit(state: ProjectFormState, formData: FormData) {
    const result = await action(state, formData);
    if (result.status === "success") {
      setOpen(false);
      toast.success(result.message ?? m.updated);
    }
    return result;
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {variant === "icon" ? (
          <Button variant="ghost" size="icon-sm" aria-label={t(m.triggerLabel, { name: defaults.name })}>
            <Pencil />
          </Button>
        ) : (
          <Button variant="outline">
            <Pencil aria-hidden="true" />
            {m.trigger}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.title}</DialogTitle>
          <DialogDescription>{m.description}</DialogDescription>
        </DialogHeader>
        <ProjectForm
          action={submit}
          defaults={defaults}
          showStatus
          submitLabel={m.submit}
          pendingLabel={m.pending}
          footer={
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {m.cancel}
              </Button>
            </DialogClose>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
