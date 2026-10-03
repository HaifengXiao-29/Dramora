"use client";

import { CircleAlert, Pencil } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { SubmitButton } from "@/components/forms/form-fields";
import {
  BRIEF_FIELD_ORDER,
  briefFieldId,
  checkBrief,
  type BriefErrors,
  type BriefField,
  type BriefOption,
  type StoryBriefValues,
} from "@/components/stories/brief-values";
import { StoryBriefFields } from "@/components/stories/story-brief-fields";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { updateStoryBriefAction, type StoryFormState } from "@/lib/stories/actions";
import { cn } from "@/lib/utils";

type EditBriefDialogProps = {
  storyId: string;
  defaults: StoryBriefValues;
  projects: BriefOption[];
  analyses: BriefOption[];
  /** Extra classes for the trigger button. */
  className?: string;
};

const CONNECTION_ERROR = "We couldn't confirm your changes were saved — the connection may have dropped. Please try again.";
const initialState: StoryFormState = { status: "idle" };

/** Edits the user's brief (free). Generated content isn't touched; the brief guides the next generation. */
export function EditBriefDialog({ storyId, defaults, projects, analyses, className }: EditBriefDialogProps) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className={cn("h-11 px-4 lg:h-8 lg:px-2.5", className)}>
          <Pencil aria-hidden="true" />
          Edit brief
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit your brief</DialogTitle>
          <DialogDescription>
            Your brief guides the next generation. Saving it is free and doesn&apos;t change what&apos;s already been
            generated.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so every opening starts from the saved brief. */}
        <EditBriefForm
          storyId={storyId}
          defaults={defaults}
          projects={projects}
          analyses={analyses}
          onSaved={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function EditBriefForm({
  storyId,
  defaults,
  projects,
  analyses,
  onSaved,
}: Omit<EditBriefDialogProps, "className"> & { onSaved: () => void }) {
  const [values, setValues] = useState<StoryBriefValues>(defaults);
  const [localErrors, setLocalErrors] = useState<BriefErrors | null>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const idPrefix = `edit-brief-${storyId.slice(0, 8)}`;

  const [state, formAction, pending] = useActionState(
    async (previous: StoryFormState, formData: FormData): Promise<StoryFormState> => {
      let result: StoryFormState;
      try {
        result = await updateStoryBriefAction(previous, formData);
      } catch {
        return { status: "error", message: CONNECTION_ERROR };
      }
      if (result.status === "success") {
        onSaved();
        toast.success(result.message ?? "Brief saved.");
      }
      return result;
    },
    initialState,
  );

  // Move focus to the first problem the server reported.
  useEffect(() => {
    if (state.status !== "error") return;
    const field = BRIEF_FIELD_ORDER.find((name) => state.fieldErrors?.[name]?.length);
    if (field) document.getElementById(briefFieldId(idPrefix, field))?.focus();
    else messageRef.current?.focus();
  }, [state, idPrefix]);

  const shown = localErrors ? { status: "error" as const, fieldErrors: localErrors } : state;
  const errors: BriefErrors = pending ? {} : (shown.fieldErrors ?? {});
  const formMessage = !pending && !localErrors && state.status === "error" ? state.message : undefined;
  const episodesChanged = values.episodeCount !== defaults.episodeCount;

  function update(field: BriefField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    const found = checkBrief(values);
    const first = BRIEF_FIELD_ORDER.find((name) => found[name]);
    if (first) {
      event.preventDefault();
      setLocalErrors(found);
      document.getElementById(briefFieldId(idPrefix, first))?.focus();
      return;
    }
    setLocalErrors(null);
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-6" noValidate aria-busy={pending}>
      <input type="hidden" name="storyId" value={storyId} />

      {formMessage ? (
        <div ref={messageRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{formMessage}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      <StoryBriefFields
        idPrefix={idPrefix}
        values={values}
        onChange={update}
        errors={errors}
        disabled={pending}
        projects={projects}
        analyses={analyses}
      />

      {episodesChanged ? (
        <p className="text-xs text-muted-foreground" role="status">
          The new number of episodes applies the next time you generate or regenerate the episode outline.
        </p>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <DialogClose asChild>
          <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <SubmitButton pending={pending} pendingLabel="Saving…" className="h-11 px-4 lg:h-8 lg:px-2.5">
          Save brief
        </SubmitButton>
      </div>
    </form>
  );
}
