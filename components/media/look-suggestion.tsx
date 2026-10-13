"use client";

import { ChevronDown, CircleAlert, Sparkles, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { joined } from "@/components/media/labels";
import { CharacterLookDialog } from "@/components/media/look-dialogs";
import {
  lookFailureCopy,
  suggestionButton,
  suggestionExpanded,
  suggestionFields,
  suggestionToApply,
  suggestionUsedStatus,
  type CardLook,
  type LookField,
  type SavedLook,
} from "@/components/media/look-labels";
import type { ProfileFields } from "@/components/media/profile-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import type { LookDraft } from "@/lib/visual-bible/types";

/**
 * A cast card's AI look (review item R-15, phase 1), rendered only on the
 * story page (CharacterReferences hands the card its drafts): the latest
 * suggestion, read-only, with "Use suggestion" per field and "Use all";
 * "Draft / Redraft with AI"; a note when the story makes the character a
 * minor (no look is drafted, no redraft offered); and the last redraft's
 * failure, honestly.
 *
 * Using a suggestion only fills the card's form (`onUse`): the form shows
 * "Unsaved changes", focus moves to the field, a polite status says it
 * isn't saved yet, and the card's own Save — the profile revision's
 * compare-and-swap — is the confirmation. Nothing here writes anything.
 */

export type CardLookAreaProps = {
  /** The card's unique id prefix (labels, hints, headings). */
  idPrefix: string;
  /** The character's name in the story's current bible. */
  name: string;
  look: CardLook;
  /** The saved profile, or null before the first save. */
  saved: SavedLook | null;
  /** The form's current text. */
  form: ProfileFields;
  /** The form can't take edits right now (it is being saved). */
  disabled: boolean;
  /** Puts these fields in the form (the card moves focus to the first). */
  onUse: (fields: Partial<ProfileFields>) => void;
};

export function CardLookArea({ idPrefix, name, look, saved, form, disabled, onUse }: CardLookAreaProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks;
  const failure = look.failure ? lookFailureCopy(look.failure, i18n) : null;

  return (
    <div className="space-y-3">
      {look.skipped && !look.draft ? (
        <p className="flex gap-2 text-sm text-muted-foreground">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{m.skipped}</span>
        </p>
      ) : null}

      {look.draft ? <LookSuggestion idPrefix={idPrefix} draft={look.draft} saved={saved} form={form} disabled={disabled} onUse={onUse} /> : null}

      {failure ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{failure.title}</AlertTitle>
          <AlertDescription>
            <p>{failure.description}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* No look is drafted for a character the story makes a minor: no redraft either. */}
      {look.skipped && !look.draft ? null : <CharacterLookDialog name={name} redraft={look.draft !== null} idPrefix={idPrefix} />}
    </div>
  );
}

function LookSuggestion({
  idPrefix,
  draft,
  saved,
  form,
  disabled,
  onUse,
}: {
  idPrefix: string;
  draft: LookDraft;
  saved: SavedLook | null;
  form: ProfileFields;
  disabled: boolean;
  onUse: (fields: Partial<ProfileFields>) => void;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks.suggestion;
  const labels = i18n.m.media.references.fields;
  // What the last "Use" put into the form. Its polite status shows only while
  // the form still holds that text unsaved: a save, "Load saved" or a newer
  // draft ends it.
  const [used, setUsed] = useState<{ runId: string; fields: LookField[] } | null>(null);
  const fields = suggestionFields(draft.look);
  const remaining = suggestionToApply(form, draft.look);
  const headingId = `${idPrefix}-suggestion-heading`;

  function use(fieldsToUse: Partial<ProfileFields>) {
    const used = (Object.keys(fieldsToUse) as LookField[]).sort((a, b) => fields.indexOf(a) - fields.indexOf(b));
    if (used.length === 0) return;
    onUse(fieldsToUse);
    setUsed({ runId: draft.runId, fields: used });
  }

  const unsaved =
    used !== null &&
    used.runId === draft.runId &&
    used.fields.some((field) => form[field] === draft.look[field] && (saved?.fields[field] ?? "") !== draft.look[field]);
  const status = unsaved ? suggestionUsedStatus(used.fields, i18n) : "";

  return (
    <section aria-labelledby={headingId} className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h4 id={headingId} className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles className="size-4 shrink-0 text-brand" aria-hidden="true" />
          {m.title}
        </h4>
        <p className="text-xs text-muted-foreground">
          {rich(m.drafted, { time: (date) => <time dateTime={draft.completedAt}>{date}</time> }, { date: formatDateTime(draft.completedAt, i18n.locale) })}
        </p>
      </div>
      {draft.fromCurrentStoryVersion ? null : (
        <p className="flex gap-2 text-xs text-muted-foreground">
          <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span>{m.earlier}</span>
        </p>
      )}

      {/* Open while it differs from the saved description and is newer; otherwise one click away. */}
      <details open={suggestionExpanded(draft, saved)} className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 lg:min-h-8 [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
          {m.details}
        </summary>
        <div className="space-y-3 pt-2">
          <p className="text-xs text-muted-foreground">{m.review}</p>
          <dl className="space-y-3">
            {fields.map((field) => {
              const value = draft.look[field];
              const button = suggestionButton(form[field], value, i18n);
              const blocked = disabled || button.inForm;
              return (
                <div key={field} className="space-y-1.5">
                  <dt className="text-xs font-medium text-muted-foreground">{labels[field].label}</dt>
                  <dd className="text-sm break-words whitespace-pre-line">{value}</dd>
                  <dd>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]"
                      disabled={blocked}
                      aria-disabled={blocked}
                      onClick={() => use({ [field]: value })}
                    >
                      {button.label}
                      <span className="sr-only">{joined("", t(i18n.m.media.shared.srFor, { label: labels[field].label }), i18n)}</span>
                    </Button>
                  </dd>
                </div>
              );
            })}
          </dl>
          {fields.length > 1 ? (
            <Button
              type="button"
              variant="secondary"
              className="h-11 px-4 lg:h-8 lg:px-2.5"
              disabled={disabled || Object.keys(remaining).length === 0}
              aria-disabled={disabled || Object.keys(remaining).length === 0}
              onClick={() => use(remaining)}
            >
              {m.useAll}
            </Button>
          ) : null}
        </div>
      </details>
      {/* Always in the accessibility tree (never display:none), so the first change is announced. */}
      <p role="status" aria-live="polite" className={status ? "text-xs text-muted-foreground" : "sr-only"}>
        {status}
      </p>
    </section>
  );
}
