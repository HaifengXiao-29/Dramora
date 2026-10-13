"use client";

import { useActionState, useState } from "react";

import {
  FieldError,
  FormMessage,
  SubmitButton,
  fieldA11y,
} from "@/components/forms/form-fields";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAppI18n } from "@/lib/i18n/app-client";
import { rich } from "@/lib/i18n/rich";
import type { ProjectFormState } from "@/lib/projects/actions";
import {
  PROJECT_GENRES,
  PROJECT_LIMITS,
  PROJECT_STATUSES,
} from "@/lib/projects/constants";

export type ProjectFormDefaults = {
  name: string;
  description: string;
  genre: string;
  status: string;
};

type ProjectFormProps = {
  action: (state: ProjectFormState, formData: FormData) => Promise<ProjectFormState>;
  defaults?: ProjectFormDefaults;
  /** Show the status field (edit mode). */
  showStatus?: boolean;
  submitLabel: string;
  pendingLabel: string;
  footer?: React.ReactNode;
};

const EMPTY: ProjectFormDefaults = { name: "", description: "", genre: "", status: "draft" };
const initialState: ProjectFormState = { status: "idle" };

/** "(optional)" after a field's label. */
const OPTIONAL = { optional: (text: string) => <span className="font-normal text-muted-foreground">{text}</span> };

export function ProjectForm({
  action,
  defaults = EMPTY,
  showStatus = false,
  submitLabel,
  pendingLabel,
  footer,
}: ProjectFormProps) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const { m } = useAppI18n();
  const copy = m.projects.form;
  // Selects are controlled so their values survive React's post-submit reset.
  const [genre, setGenre] = useState(defaults.genre);
  const [status, setStatus] = useState(defaults.status);
  const errors = state.fieldErrors ?? {};
  const values = state.values ?? defaults;

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <FormMessage state={state} />

      <div className="space-y-2">
        <Label htmlFor="project-name">{copy.name}</Label>
        <Input
          id="project-name"
          name="name"
          required
          maxLength={PROJECT_LIMITS.nameMax}
          placeholder={copy.namePlaceholder}
          defaultValue={values.name}
          {...fieldA11y("project-name", errors.name)}
        />
        <FieldError id="project-name-error" errors={errors.name} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="project-description">{rich(copy.description, OPTIONAL)}</Label>
        <Textarea
          id="project-description"
          name="description"
          rows={4}
          maxLength={PROJECT_LIMITS.descriptionMax}
          placeholder={copy.descriptionPlaceholder}
          defaultValue={values.description}
          {...fieldA11y("project-description", errors.description)}
        />
        <FieldError id="project-description-error" errors={errors.description} />
      </div>

      <div className={showStatus ? "grid gap-5 sm:grid-cols-2" : undefined}>
        <div className="space-y-2">
          <Label htmlFor="project-genre">{rich(copy.genre, OPTIONAL)}</Label>
          <input type="hidden" name="genre" value={genre} />
          <Select value={genre} onValueChange={setGenre}>
            <SelectTrigger
              id="project-genre"
              className="w-full"
              {...fieldA11y("project-genre", errors.genre)}
            >
              <SelectValue placeholder={copy.genrePlaceholder} />
            </SelectTrigger>
            <SelectContent>
              {PROJECT_GENRES.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {m.labels.genres[option.value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id="project-genre-error" errors={errors.genre} />
        </div>

        {showStatus ? (
          <div className="space-y-2">
            <Label htmlFor="project-status">{copy.status}</Label>
            <input type="hidden" name="status" value={status} />
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger
                id="project-status"
                className="w-full"
                {...fieldA11y("project-status", errors.status)}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROJECT_STATUSES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m.labels.projectStatuses[option.value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id="project-status-error" errors={errors.status} />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {footer}
        <SubmitButton pending={pending} pendingLabel={pendingLabel}>
          {submitLabel}
        </SubmitButton>
      </div>
    </form>
  );
}
